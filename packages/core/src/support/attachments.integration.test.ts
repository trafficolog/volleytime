import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import {
  bookings,
  closeDb,
  db,
  eq,
  events,
  organizationMembers,
  subscriptionPlans,
  subscriptions,
  supportAttachments,
  supportTicketLinks,
  supportTickets,
  users,
} from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { organizationService } from '../organizations'

import {
  cleanupSupportUploads,
  supportAttachmentService,
  supportContextService,
} from './attachments'
import { hashSupportToken } from './delivery'
import { platformSupportService, supportLinkService, supportService } from './service'
import { createS3SupportStorage, setSupportStorage } from './storage'

// момент запуска: события строятся от него, календарные дни не важны
const NOW = new Date()
const DAY = 86_400_000
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const HTML = new TextEncoder().encode('<html><script>alert(1)</script>')
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string; name?: string }) => e.code ?? e.name,
  )

/**
 * Локальная заглушка S3 (без внешней сети): хранит объекты в памяти, понимает PUT, HEAD,
 * GET с Range и DELETE по подписанной ссылке. Отказывает без подписи и по истёкшей ссылке.
 */
function startS3Stub() {
  const objects = new Map<string, Buffer>()
  const seen: { method: string; path: string; query: URLSearchParams }[] = []
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stub')
    seen.push({ method: req.method ?? '', path: url.pathname, query: url.searchParams })
    if (!url.searchParams.get('X-Amz-Signature')) {
      res.writeHead(403).end()
      return
    }
    const key = decodeURIComponent(url.pathname)
    if (req.method === 'PUT') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        objects.set(key, Buffer.concat(chunks))
        res.writeHead(200).end()
      })
      return
    }
    const body = objects.get(key)
    if (req.method === 'DELETE') {
      objects.delete(key)
      res.writeHead(204).end()
      return
    }
    if (!body) {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-length': body.length }).end()
      return
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
    if (range) {
      const part = body.subarray(Number(range[1]), Number(range[2]) + 1)
      res.writeHead(206, { 'content-length': part.length }).end(part)
      return
    }
    res.writeHead(200, { 'content-length': body.length }).end(body)
  })
  return {
    objects,
    seen,
    listen: () =>
      new Promise<string>((resolve) =>
        server.listen(0, '127.0.0.1', () =>
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
        ),
      ),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/**
 * Вложения и контекст обращения (29.1.3, P-24): подписанная загрузка, проверка размера и сигнатуры
 * до привязки, IDOR и роли, внутренние заметки, ссылка из письма, очистка непривязанных, контекст.
 */
describe('support attachments (integration)', () => {
  const s3 = startS3Stub()
  let seq = 0
  let player: number, other: number, owner: number, support: number
  let orgId: number

  const newUser = async (label: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `sa-${label}-${++seq}@t.by`, name: label })
      .returning()
    return u!.id
  }
  /** Выдать ссылку и положить объект, как это сделает клиент. */
  const upload = async (
    userId: number,
    bytes: Uint8Array,
    contentType = 'image/png',
    size = bytes.length,
  ) => {
    const ticket = await supportAttachmentService.requestUpload(
      { userId },
      { contentType, size },
      { now: new Date() },
    )
    const res = await fetch(ticket.uploadUrl, {
      method: 'PUT',
      headers: ticket.headers,
      body: Buffer.from(bytes),
    })
    expect(res.status).toBe(200)
    return ticket.id
  }
  const create = (userId: number, extra: Record<string, unknown> = {}) =>
    supportService.create(
      { userId },
      { topic: 'Скриншот ошибки', body: 'Смотрите', channel: 'mini_app', ...extra },
    )

  let storage: ReturnType<typeof createS3SupportStorage>

  beforeAll(async () => {
    storage = createS3SupportStorage({
      endpoint: await s3.listen(),
      region: 'ru-1',
      bucket: 'vt-support',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
    })
    setSupportStorage(storage)
  })

  afterAll(async () => {
    setSupportStorage(undefined)
    await s3.close()
    await truncateAll()
    await closeDb()
  })

  beforeEach(async () => {
    await truncateAll()
    s3.objects.clear()
    player = await newUser('player')
    other = await newUser('other')
    owner = await newUser('owner')
    support = await newUser('support')
    await grantPlatformRole(support, 'support')
    orgId = (await organizationService.create({ userId: owner }, { name: 'SA Org' })).id
    await db
      .insert(organizationMembers)
      .values({ organizationId: orgId, userId: player, role: 'player', status: 'active' })
  })

  it('issues a short signed PUT with type and size in the signature, private key', async () => {
    const t = await supportAttachmentService.requestUpload(
      { userId: player },
      { contentType: 'image/png', size: 1234 },
      { now: NOW },
    )
    const u = new URL(t.uploadUrl)
    expect(u.pathname).toMatch(/^\/vt-support\/support\/[0-9a-f-]{36}$/)
    expect(u.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host')
    expect(Number(u.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(600)
    expect(t.headers).toEqual({ 'Content-Type': 'image/png' })
    expect(t.method).toBe('PUT')
    expect(new Date(t.expiresAt).getTime()).toBeGreaterThan(NOW.getTime())
  })

  it('rejects another type or an oversize file before upload', async () => {
    const ctx = { userId: player }
    for (const contentType of ['application/pdf', 'image/gif', 'text/html', 'image/svg+xml'])
      expect(
        await codeOf(supportAttachmentService.requestUpload(ctx, { contentType, size: 10 })),
      ).toBe('support.attachment_type_unsupported')
    expect(
      await codeOf(
        supportAttachmentService.requestUpload(ctx, {
          contentType: 'image/jpeg',
          size: 10 * 1024 * 1024 + 1,
        }),
      ),
    ).toBe('support.attachment_too_large')
    expect(
      await codeOf(
        supportAttachmentService.requestUpload(ctx, {
          contentType: 'image/jpeg',
          size: 10 * 1024 * 1024,
        }),
      ),
    ).toBe('ok')
    expect(
      await codeOf(
        supportAttachmentService.requestUpload(ctx, { contentType: 'image/png', size: 0 }),
      ),
    ).toBe('ZodError')
    expect(await db.select().from(supportAttachments)).toHaveLength(1)
  })

  it('limits unattached uploads per user and attachments per message', async () => {
    const ids: number[] = []
    for (let i = 0; i < 10; i++)
      ids.push(
        (
          await supportAttachmentService.requestUpload(
            { userId: player },
            { contentType: 'image/png', size: 10 },
          )
        ).id,
      )
    expect(
      await codeOf(
        supportAttachmentService.requestUpload(
          { userId: player },
          { contentType: 'image/png', size: 10 },
        ),
      ),
    ).toBe('support.attachments_limit')
    // у другого пользователя свой лимит
    expect(
      await codeOf(
        supportAttachmentService.requestUpload(
          { userId: other },
          { contentType: 'image/png', size: 10 },
        ),
      ),
    ).toBe('ok')
    expect(await codeOf(create(player, { attachments: ids.slice(0, 4) }))).toBe(
      'support.attachments_limit',
    )
    expect(await db.select().from(supportTickets)).toHaveLength(0)
  })

  it('attaches verified images; the author sees them with short attachment links', async () => {
    const a = await upload(player, PNG)
    const b = await upload(player, JPEG, 'image/jpeg')
    const t = await create(player, { attachments: [a, b] })
    const att = t.messages[0]!.attachments
    expect(att.map((x) => [x.id, x.contentType, x.size])).toEqual([
      [a, 'image/png', PNG.length],
      [b, 'image/jpeg', JPEG.length],
    ])
    const link = new URL(att[0]!.url!)
    expect(link.searchParams.get('response-content-disposition')).toMatch(/^attachment;/)
    expect(link.searchParams.get('response-content-type')).toBe('image/png')
    expect(Number(link.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(900)
    const got = await fetch(link)
    expect(Buffer.from(await got.arrayBuffer())).toEqual(Buffer.from(PNG))
    // уже привязанное вложение второй раз не привязывается
    expect(
      await codeOf(
        supportService.postMessage({ userId: player }, t.id, { body: 'ещё', attachments: [a] }),
      ),
    ).toBe('support.attachment_invalid')
    const reply = await supportService.postMessage({ userId: player }, t.id, {
      body: 'ещё скрин',
      attachments: [await upload(player, PNG)],
    })
    expect(reply.messages.at(-1)!.attachments).toHaveLength(1)
  })

  it('a repeated message with the same clientKey returns it without a second check', async () => {
    const t = await create(player, {})
    const a = await upload(player, PNG)
    const send = () =>
      supportService.postMessage({ userId: player }, t.id, {
        body: 'скрин',
        clientKey: 'k-1',
        attachments: [a],
      })
    await send()
    const again = await send()
    expect(again.messages.filter((m) => m.body === 'скрин')).toHaveLength(1)
    expect(again.messages.at(-1)!.attachments.map((x) => x.id)).toEqual([a])
  })

  it('checks content, not the declared type: a spoofed file is rejected and removed', async () => {
    const html = await upload(player, HTML, 'image/png')
    expect(await codeOf(create(player, { attachments: [html] }))).toBe(
      'support.attachment_type_mismatch',
    )
    const swapped = await upload(player, PNG, 'image/jpeg')
    expect(await codeOf(create(player, { attachments: [swapped] }))).toBe(
      'support.attachment_type_mismatch',
    )
    expect(await db.select().from(supportTickets)).toHaveLength(0)
    expect(await db.select().from(supportAttachments)).toHaveLength(0)
    expect(s3.objects.size).toBe(0)
  })

  it('refuses an object that was not uploaded or has another size', async () => {
    const missing = (
      await supportAttachmentService.requestUpload(
        { userId: player },
        { contentType: 'image/png', size: PNG.length },
      )
    ).id
    expect(await codeOf(create(player, { attachments: [missing] }))).toBe(
      'support.attachment_not_uploaded',
    )
    const short = await upload(player, PNG, 'image/png', PNG.length + 5)
    expect(await codeOf(create(player, { attachments: [short] }))).toBe(
      'support.attachment_not_uploaded',
    )
    expect(await db.select().from(supportTickets)).toHaveLength(0)
  })

  it('refuses a foreign or unknown upload with the same error (IDOR)', async () => {
    const foreign = await upload(other, PNG)
    expect(await codeOf(create(player, { attachments: [foreign] }))).toBe(
      'support.attachment_invalid',
    )
    expect(await codeOf(create(player, { attachments: [2_147_483_000] }))).toBe(
      'support.attachment_invalid',
    )
    const t = await create(other, {})
    // чужое вложение не прикрепить и в чужое обращение не написать
    expect(
      await codeOf(
        supportService.postMessage({ userId: player }, t.id, {
          body: 'x',
          attachments: [await upload(player, PNG)],
        }),
      ),
    ).toBe('support.ticket_not_found')
    const [row] = await db
      .select()
      .from(supportAttachments)
      .where(eq(supportAttachments.id, foreign))
    expect(row!.messageId).toBeNull()
  })

  it('hides attachments of internal notes from the user, the group owner and the email link', async () => {
    const t = await create(player, {
      organizationId: orgId,
      attachments: [await upload(player, PNG)],
    })
    const internal = await upload(support, JPEG, 'image/jpeg')
    const answer = await upload(support, PNG)
    // вложение сотрудника не прикрепит пользователь
    expect(
      await codeOf(
        supportService.postMessage({ userId: player }, t.id, {
          body: 'x',
          attachments: [internal],
        }),
      ),
    ).toBe('support.attachment_invalid')
    await platformSupportService.reply({ userId: support }, t.id, {
      kind: 'internal',
      body: 'Внутреннее',
      attachments: [internal],
    })
    await platformSupportService.reply({ userId: support }, t.id, {
      kind: 'support',
      body: 'Ответ',
      attachments: [answer],
    })
    const staff = await platformSupportService.get({ userId: support }, t.id)
    expect(staff.messages.flatMap((m) => m.attachments.map((a) => a.id)).sort()).toEqual(
      [t.messages[0]!.attachments[0]!.id, internal, answer].sort(),
    )
    const visible = [t.messages[0]!.attachments[0]!.id, answer].sort()
    const mine = await supportService.get({ userId: player }, t.id)
    expect(mine.messages.flatMap((m) => m.attachments.map((a) => a.id)).sort()).toEqual(visible)
    const byOwner = await supportService.get({ userId: owner }, t.id)
    expect(byOwner.messages.flatMap((m) => m.attachments.map((a) => a.id)).sort()).toEqual(visible)
    // ключи объектов бакета наружу не уходят: только подписанные ссылки
    expect(JSON.stringify(mine)).not.toContain('objectKey')
    const token = 'A'.repeat(43)
    await db.insert(supportTicketLinks).values({
      ticketId: t.id,
      tokenHash: hashSupportToken(token),
      expiresAt: new Date(Date.now() + DAY),
    })
    const byLink = await supportLinkService.open(token)
    expect(byLink.messages.flatMap((m) => m.attachments.map((a) => a.id)).sort()).toEqual(visible)
    expect(byLink.messages.every((m) => m.kind !== 'internal')).toBe(true)
  })

  it('removes unattached uploads after an hour, idempotently; attached ones stay', async () => {
    const old = await upload(player, PNG)
    const kept = await upload(player, PNG)
    const t = await create(player, { attachments: [kept] })
    const ghost = (
      await supportAttachmentService.requestUpload(
        { userId: player },
        { contentType: 'image/png', size: 5 },
      )
    ).id
    const fresh = await upload(player, JPEG, 'image/jpeg')
    const hourAgo = new Date(Date.now() - 2 * 3600_000)
    await db
      .update(supportAttachments)
      .set({ createdAt: hourAgo })
      .where(eq(supportAttachments.id, old))
    await db
      .update(supportAttachments)
      .set({ createdAt: hourAgo })
      .where(eq(supportAttachments.id, ghost))
    expect(await cleanupSupportUploads(new Date())).toEqual({ removed: 2 })
    expect(await cleanupSupportUploads(new Date())).toEqual({ removed: 0 })
    const left = (await db.select({ id: supportAttachments.id }).from(supportAttachments)).map(
      (r) => r.id,
    )
    expect(left.sort()).toEqual([kept, fresh].sort())
    expect(s3.objects.size).toBe(2)
    expect(
      (await supportService.get({ userId: player }, t.id)).messages[0]!.attachments,
    ).toHaveLength(1)
  })

  it('without storage settings: uploads unavailable, tickets still work, no links', async () => {
    const a = await upload(player, PNG)
    const t = await create(player, { attachments: [a] })
    setSupportStorage(null)
    try {
      expect(
        await codeOf(
          supportAttachmentService.requestUpload(
            { userId: player },
            { contentType: 'image/png', size: 10 },
          ),
        ),
      ).toBe('support.attachments_unavailable')
      expect(await codeOf(create(player, {}))).toBe('ok')
      const view = await supportService.get({ userId: player }, t.id)
      expect(view.messages[0]!.attachments[0]).toMatchObject({ id: a, url: null })
      expect(await cleanupSupportUploads(new Date())).toEqual({ removed: 0 })
    } finally {
      setSupportStorage(storage)
    }
  })

  describe('context', () => {
    let booked: number, old: number, foreign: number, managed: number
    let sub: number, foreignSub: number

    beforeEach(async () => {
      const otherOrg = (await organizationService.create({ userId: other }, { name: 'Other' })).id
      const ev = async (org: number, by: number, title: string, startsAt: Date) => {
        const [e] = await db
          .insert(events)
          .values({
            organizationId: org,
            createdByUserId: by,
            title,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 2 * 3600_000),
            capacity: 12,
            price: 1500,
          })
          .returning()
        return e!.id
      }
      booked = await ev(orgId, owner, 'Игра в среду', new Date(NOW.getTime() - 3 * DAY))
      old = await ev(orgId, owner, 'Старая игра', new Date(NOW.getTime() - 40 * DAY))
      foreign = await ev(otherOrg, other, 'Чужая игра', new Date(NOW.getTime() - DAY))
      managed = await ev(orgId, owner, 'Без записи', new Date(NOW.getTime() + 2 * DAY))
      for (const eventId of [booked, old])
        await db.insert(bookings).values({
          eventId,
          userId: player,
          organizationId: orgId,
          status: 'confirmed',
          method: 'cash',
        })
      await db.insert(bookings).values({
        eventId: foreign,
        userId: other,
        organizationId: otherOrg,
        status: 'confirmed',
        method: 'cash',
      })
      const [plan] = await db
        .insert(subscriptionPlans)
        .values({ organizationId: orgId, name: '8 игр', totalSessions: 8, price: 9900 })
        .returning()
      const [s] = await db
        .insert(subscriptions)
        .values({
          organizationId: orgId,
          userId: player,
          planId: plan!.id,
          totalSessions: 8,
          status: 'active',
          purchasedAt: new Date(NOW.getTime() - 60 * DAY),
        })
        .returning()
      sub = s!.id
      const [fs] = await db
        .insert(subscriptions)
        .values({ organizationId: orgId, userId: other, planId: plan!.id, totalSessions: 8 })
        .returning()
      foreignSub = fs!.id
    })

    it('offers own events and subscriptions of the last 30 days only', async () => {
      const opts = await supportContextService.options({ userId: player }, { now: NOW })
      expect(opts.events.map((e) => e.id)).toEqual([booked])
      expect(opts.subscriptions.map((s) => s.id)).toEqual([sub])
      expect(JSON.stringify(opts)).not.toMatch(/1500|9900|price/)
      // владелец группы видит события своей группы, на которые не записан
      const ownerOpts = await supportContextService.options({ userId: owner }, { now: NOW })
      expect(ownerOpts.events.map((e) => e.id).sort()).toEqual([booked, managed].sort())
      expect(ownerOpts.subscriptions).toEqual([])
    })

    it('stores a server-checked snapshot without payment details; others cannot see it', async () => {
      const t = await create(player, {
        organizationId: orgId,
        context: {
          eventId: booked,
          subscriptionId: sub,
          screen: '/m/events/12?token=secret#x',
          appVersion: 'v0.6.0',
          platform: 'telegram',
        },
      })
      expect(t.context).toMatchObject({
        role: 'player',
        organization: { id: orgId, name: 'SA Org' },
        event: { id: booked, title: 'Игра в среду' },
        subscription: { id: sub, planName: '8 игр', status: 'active' },
        screen: '/m/events/12',
        appVersion: 'v0.6.0',
        platform: 'telegram',
      })
      expect(JSON.stringify(t.context)).not.toMatch(/1500|9900|price|secret|email/)
      const [row] = await db.select().from(supportTickets).where(eq(supportTickets.id, t.id))
      expect(row!.context).toEqual(t.context)
      expect((await platformSupportService.get({ userId: support }, t.id)).context).toEqual(
        t.context,
      )
      // владелец группы читает обращение, но не контекст автора
      expect((await supportService.get({ userId: owner }, t.id)).context).toBeNull()
    })

    it('refuses an event or subscription that is not among the user options', async () => {
      for (const context of [
        { eventId: foreign },
        { eventId: old },
        { eventId: managed },
        { subscriptionId: foreignSub },
        { eventId: 2_147_483_000 },
      ])
        expect(await codeOf(create(player, { context })), JSON.stringify(context)).toBe(
          'support.context_invalid',
        )
      expect(await codeOf(create(player, { context: { platform: 'android' } }))).toBe('ZodError')
      expect(await db.select().from(supportTickets)).toHaveLength(0)
      // без контекста — снимок только с ролью и группой
      const t = await create(player, {})
      expect(t.context).toMatchObject({ role: 'player', organization: null, event: null })
    })
  })
})
