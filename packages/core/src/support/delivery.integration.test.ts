import { createHash } from 'node:crypto'

import {
  auditLog,
  closeDb,
  db,
  eq,
  organizationMembers,
  scheduledJobs,
  supportTicketLinks,
  supportTicketMessages,
  supportTickets,
  users,
} from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DeliveryError } from '../notifier/delivery-error'
import { setNotifierTransport } from '../notifier/service'
import type { NotifyPayload } from '../notifier/types'
import { organizationService } from '../organizations'
import { MAX_ATTEMPTS, processDueJobs } from '../scheduler/journal'

import { setSupportEmailSender } from './delivery'
import {
  platformSupportService,
  runSupportAutoClose,
  supportLinkService,
  supportService,
} from './service'

const at = (local: string) => new Date(`${local}+03:00`)
const DAY = 86_400_000
const T0 = at('2026-11-30T10:00:00')
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string; name?: string }) => e.code ?? e.name,
  )

/**
 * Task 29.1.2 (P-23): доставка обращений и ответов поддержки через журнал `scheduled_jobs`.
 * Telegram — мок транспорта, email — мок отправителя; время — явный `now` каждого прохода.
 */
describe('support delivery (29.1.2, PostgreSQL)', { timeout: 60_000 }, () => {
  let seq = 0
  let sent: NotifyPayload[]
  let emails: { to: string; subject: string; text: string }[]
  let mode: 'ok' | 'blocked' | 'transient'
  let author: number, owner: number, support: number, admin: number, finance: number
  let orgId: number
  let clock = T0.getTime()
  const webUrl = process.env.NUXT_PUBLIC_WEB_URL

  const tg = () => BigInt(8_000_000 + ++seq)
  const newUser = async (label: string, extra: Partial<typeof users.$inferInsert> = {}) => {
    const [u] = await db
      .insert(users)
      .values({ email: `dl-${label}-${++seq}@t.by`, name: label, telegramUserId: tg(), ...extra })
      .returning()
    return u!.id
  }
  const tgOf = async (id: number) =>
    String((await db.select().from(users).where(eq(users.id, id)))[0]!.telegramUserId)
  const to = async (id: number) => {
    const t = await tgOf(id)
    return sent.filter((p) => p.telegramId === t)
  }
  const deliver = async (ms = 0) => {
    clock += ms
    return processDueJobs({ now: new Date(clock), paceMs: 0, budgetMs: 30_000 })
  }
  const create = (userId: number, extra: Record<string, unknown> = {}) =>
    supportService.create(
      { userId },
      { topic: 'Не проходит оплата', body: 'Помогите', channel: 'mini_app', ...extra },
      { now: new Date(clock) },
    )
  const reply = (id: number, body = 'Проверили, всё в порядке', staff = support) =>
    platformSupportService.reply(
      { userId: staff },
      id,
      { kind: 'support', body },
      { now: new Date(clock) },
    )
  const ticketRow = async (id: number) =>
    (await db.select().from(supportTickets).where(eq(supportTickets.id, id)))[0]!
  const allText = () => sent.map((p) => p.text + JSON.stringify(p.keyboard ?? [])).join('\n')

  beforeEach(async () => {
    await truncateAll()
    await db.delete(auditLog)
    await db.delete(scheduledJobs)
    clock = T0.getTime()
    sent = []
    emails = []
    mode = 'ok'
    process.env.NUXT_PUBLIC_WEB_URL = 'https://vt.test'
    setNotifierTransport({
      async send(p) {
        if (mode === 'blocked') throw new DeliveryError('blocked')
        if (mode === 'transient') throw new DeliveryError('transient')
        sent.push(p)
      },
    })
    setSupportEmailSender(async (m) => {
      emails.push(m)
    })
    author = await newUser('author')
    owner = await newUser('owner')
    support = await newUser('support')
    admin = await newUser('admin')
    finance = await newUser('finance')
    await grantPlatformRole(support, 'support')
    await grantPlatformRole(admin, 'admin')
    await grantPlatformRole(finance, 'finance')
    orgId = (await organizationService.create({ userId: owner }, { name: 'Dl Org' })).id
    await db
      .insert(organizationMembers)
      .values({ organizationId: orgId, userId: author, role: 'player', status: 'active' })
  })

  afterAll(async () => {
    setSupportEmailSender(null)
    if (webUrl === undefined) delete process.env.NUXT_PUBLIC_WEB_URL
    else process.env.NUXT_PUBLIC_WEB_URL = webUrl
    await truncateAll()
    await db.delete(auditLog)
    await db.delete(scheduledJobs)
    await closeDb()
  })

  it('new ticket: author gets «Обращение принято», the support team is told; repeat pass is a no-op', async () => {
    const noTg = await newUser('support-no-tg', { telegramUserId: null })
    await grantPlatformRole(noTg, 'support')
    const t = await create(author, { organizationId: orgId })
    // до прохода планировщика ничего не отправлено
    expect(sent).toEqual([])
    await deliver()
    const mine = await to(author)
    expect(mine).toHaveLength(1)
    expect(mine[0]!.text).toContain('Обращение принято')
    expect(mine[0]!.text).toContain(t.number)
    expect(JSON.stringify(mine[0]!.keyboard)).toContain(`https://vt.test/m/support/${t.id}`)
    expect(await to(support)).toHaveLength(1)
    expect((await to(support))[0]!.text).toContain(t.number)
    expect(await to(admin)).toHaveLength(1)
    // финансы — не команда поддержки; владелец группы обращения — не получатель
    expect(await to(finance)).toEqual([])
    expect(await to(owner)).toEqual([])
    const before = sent.length
    await deliver(60_000)
    await deliver(60_000)
    expect(sent).toHaveLength(before)
  })

  it('support reply: reply text with «Ответить» and «Вопрос решён», no staff name, no internal note', async () => {
    const t = await create(author)
    await platformSupportService.reply(
      { userId: support },
      t.id,
      { kind: 'internal', body: 'СЕКРЕТНАЯ ЗАМЕТКА' },
      { now: new Date(clock) },
    )
    await reply(t.id, 'Платёж прошёл, обновите экран')
    await deliver()
    const msgs = await to(author)
    const answer = msgs.find((p) => p.text.includes('Ответ поддержки'))!
    expect(answer.text).toContain('Платёж прошёл, обновите экран')
    expect(answer.keyboard).toEqual([
      [{ text: 'Ответить', webAppUrl: `https://vt.test/m/support/${t.id}` }],
      [{ text: 'Вопрос решён', callbackData: `ss:${t.id}` }],
    ])
    expect(allText()).not.toContain('СЕКРЕТНАЯ ЗАМЕТКА')
    // имя сотрудника (`support`) пользователю не уходит
    expect(msgs.map((p) => p.text).join('\n')).not.toMatch(/\bsupport\b/)
    const [m] = await db
      .select()
      .from(supportTicketMessages)
      .where(eq(supportTicketMessages.body, 'Платёж прошёл, обновите экран'))
    expect(m!.deliveryStatus).toBe('sent')
    const [note] = await db
      .select()
      .from(supportTicketMessages)
      .where(eq(supportTicketMessages.body, 'СЕКРЕТНАЯ ЗАМЕТКА'))
    expect(note!.deliveryStatus).toBeNull()
  })

  it('user reply is sent to the assignee only; unassigned — to the whole team', async () => {
    const t = await create(author)
    await deliver()
    sent = []
    await supportService.postMessage(
      { userId: author },
      t.id,
      { body: 'Ещё вопрос' },
      { now: new Date(clock) },
    )
    await deliver()
    expect(await to(support)).toHaveLength(1)
    expect(await to(admin)).toHaveLength(1)
    await reply(t.id) // отвечающий становится исполнителем
    await deliver()
    sent = []
    await supportService.postMessage(
      { userId: author },
      t.id,
      { body: 'И ещё' },
      { now: new Date(clock) },
    )
    await deliver()
    expect(await to(support)).toHaveLength(1)
    expect((await to(support))[0]!.text).toContain('Ответ пользователя')
    expect(await to(admin)).toEqual([])
  })

  it('blocked bot with an email: letter with a one-time link, ticket stays delivered', async () => {
    const t = await create(author)
    mode = 'blocked'
    await deliver()
    expect(emails).toHaveLength(1)
    expect(emails[0]!.to).toMatch(/^dl-author-/)
    const link = /https:\/\/vt\.test\/support\/t\/([A-Za-z0-9_-]{43})/.exec(emails[0]!.text)
    expect(link).not.toBeNull()
    expect((await ticketRow(t.id)).undeliveredAt).toBeNull()
    const [u] = await db.select().from(users).where(eq(users.id, author))
    expect(u!.botBlockedAt).not.toBeNull()
    // в БД только хэш токена
    const links = await db.select().from(supportTicketLinks)
    expect(links).toHaveLength(1)
    expect(links[0]!.tokenHash).toBe(createHash('sha256').update(link![1]!).digest('hex'))
    // срок — 30 дней от момента отправки (часы прохода идут вперёд на время самого прохода)
    expect(links[0]!.expiresAt.getTime() - clock - 30 * DAY).toBeLessThan(60_000)
    expect(links[0]!.expiresAt.getTime() - clock - 30 * DAY).toBeGreaterThanOrEqual(0)
    await reply(t.id)
    await deliver()
    const [m] = await db
      .select()
      .from(supportTicketMessages)
      .where(eq(supportTicketMessages.kind, 'support'))
    expect(m!.deliveryStatus).toBe('emailed')
  })

  it('blocked bot without an email — «не доставлено» in R-12; a later delivery clears it', async () => {
    const noMail = await newUser('nomail', { email: null })
    const t = await create(noMail)
    mode = 'blocked'
    await deliver()
    await reply(t.id)
    await deliver()
    const row = await ticketRow(t.id)
    expect(row.undeliveredReason).toBe('bot_blocked')
    expect(row.undeliveredAt).not.toBeNull()
    const [m] = await db
      .select()
      .from(supportTicketMessages)
      .where(eq(supportTicketMessages.kind, 'support'))
    expect(m!).toMatchObject({ deliveryStatus: 'undelivered', deliveryError: 'bot_blocked' })
    const queue = await platformSupportService.queue({ userId: support }, { undelivered: '1' })
    expect(queue.items.map((i) => i.id)).toEqual([t.id])
    expect(queue.items[0]!.undelivered).toMatchObject({ reason: 'bot_blocked' })
    const other = await create(author)
    expect(
      (await platformSupportService.queue({ userId: support }, {})).items.find(
        (i) => i.id === other.id,
      )!.undelivered,
    ).toBeNull()
    mode = 'ok'
    await reply(t.id, 'Второй ответ')
    await deliver()
    expect((await ticketRow(t.id)).undeliveredAt).toBeNull()
  })

  it('no Telegram and no email — «не доставлено» with no_channel; no Telegram with email — letter', async () => {
    const none = await newUser('none', { telegramUserId: null, email: null })
    const a = await create(none)
    const mailOnly = await newUser('mailonly', { telegramUserId: null })
    const b = await create(mailOnly)
    await deliver()
    expect((await ticketRow(a.id)).undeliveredReason).toBe('no_channel')
    expect((await ticketRow(b.id)).undeliveredAt).toBeNull()
    expect(emails.map((e) => e.to)).toEqual([expect.stringMatching(/^dl-mailonly-/)])
  })

  it('transient Telegram failure is retried with backoff; exhausted attempts mark «не доставлено»', async () => {
    const t = await create(author)
    await db.delete(scheduledJobs) // только ответы поддержки
    await reply(t.id)
    mode = 'transient'
    const first = await deliver()
    expect(first.retried).toBe(1)
    mode = 'ok'
    await deliver(60_000)
    expect((await to(author)).map((p) => p.text).join()).toContain('Ответ поддержки')
    // второй ответ так и не уходит
    await reply(t.id, 'Ещё ответ')
    mode = 'transient'
    for (let i = 0; i < MAX_ATTEMPTS; i++) await deliver(3600_000)
    const failed = await db.select().from(scheduledJobs).where(eq(scheduledJobs.status, 'failed'))
    expect(failed).toHaveLength(1)
    expect((await ticketRow(t.id)).undeliveredReason).toBe('failed')
  })

  it('a staff member disabled after the ticket was created is skipped', async () => {
    await create(author)
    await db.update(users).set({ isActive: false }).where(eq(users.id, support))
    await deliver()
    expect(await to(support)).toEqual([])
    expect(await to(admin)).toHaveLength(1)
  })

  it('status changes: one notification for concurrent identical changes; own solve is silent', async () => {
    const t = await create(author)
    await deliver()
    sent = []
    await Promise.all([
      platformSupportService.update(
        { userId: support },
        t.id,
        { status: 'solved' },
        { now: new Date(clock) },
      ),
      platformSupportService.update(
        { userId: admin },
        t.id,
        { status: 'solved' },
        { now: new Date(clock) },
      ),
    ])
    await deliver()
    const closed = (await to(author)).filter((p) => p.text.includes('закрыто'))
    expect(closed).toHaveLength(1)
    const u = await create(author)
    await deliver()
    sent = []
    await platformSupportService.update(
      { userId: support },
      u.id,
      { status: 'in_progress' },
      { now: new Date(clock) },
    )
    await supportService.solve({ userId: author }, u.id, { now: new Date(clock) })
    await deliver()
    const texts = (await to(author)).map((p) => p.text)
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('В работе')
  })

  it('auto-close: «Закроем через сутки» once, then «закрыто» once; repeated passes add nothing', async () => {
    const t = await create(author)
    await reply(t.id)
    await deliver()
    sent = []
    const warnAt = new Date(clock + 2 * DAY + 60_000)
    await runSupportAutoClose(warnAt)
    await runSupportAutoClose(new Date(warnAt.getTime() + 60_000))
    clock = warnAt.getTime() + 120_000
    await deliver()
    const warn = await to(author)
    expect(warn).toHaveLength(1)
    expect(warn[0]!.text).toContain('Закроем через сутки')
    expect(JSON.stringify(warn[0]!.keyboard)).toContain(`ss:${t.id}`)
    const closeAt = new Date(clock + DAY + 60_000)
    await runSupportAutoClose(closeAt)
    await runSupportAutoClose(new Date(closeAt.getTime() + 60_000))
    clock = closeAt.getTime() + 120_000
    await deliver()
    await deliver(60_000)
    const all = await to(author)
    expect(all).toHaveLength(2)
    expect(all[1]!.text).toContain('закрыто')
  })

  it('«Вопрос решён» from the bot: only the author by Telegram id; repeat is safe', async () => {
    const t = await create(author)
    const stranger = await newUser('stranger')
    expect(await supportService.solveFromBot(await tgOf(stranger), t.id)).toBe('not_found')
    expect((await ticketRow(t.id)).status).toBe('new')
    expect(await supportService.solveFromBot('999999999999', t.id)).toBe('not_found')
    expect(await supportService.solveFromBot(await tgOf(author), 2_147_483_000)).toBe('not_found')
    expect(await supportService.solveFromBot(await tgOf(author), t.id)).toBe('solved')
    expect(await supportService.solveFromBot(await tgOf(author), t.id)).toBe('solved')
    expect((await ticketRow(t.id)).status).toBe('solved')
  })

  describe('round 1: critical only for the support reply, email safety, inactive author', () => {
    const night = at('2026-12-01T03:00:00') // 03:00 по Минску
    const QUIET = { quietHoursStart: 22 * 60, quietHoursEnd: 7 * 60 }

    it('a ticket at 03:00 waits for the staff quiet hours to end; then it is delivered', async () => {
      await db.update(users).set(QUIET).where(eq(users.id, support))
      clock = night.getTime()
      await create(author)
      await deliver()
      expect(await to(support)).toEqual([])
      // не отключено навсегда: после 07:00 уходит
      await deliver(5 * 3600_000)
      expect(await to(support)).toHaveLength(1)
      // админ без тихих часов получил сразу
      expect(await to(admin)).toHaveLength(1)
    })

    it('«Обращение принято» and status changes respect the author quiet hours; the support reply does not', async () => {
      await db.update(users).set(QUIET).where(eq(users.id, author))
      clock = night.getTime()
      const t = await create(author)
      await deliver()
      expect((await to(author)).map((p) => p.text).join('\n')).not.toContain('Обращение принято')
      await reply(t.id, 'Ночной ответ')
      await deliver()
      const texts = (await to(author)).map((p) => p.text).join('\n')
      expect(texts).toContain('Ночной ответ')
      expect(texts).not.toContain('Обращение принято')
      await deliver(5 * 3600_000)
      expect((await to(author)).map((p) => p.text).join('\n')).toContain('Обращение принято')
    })

    describe('production console driver', () => {
      const saved = { node: process.env.NODE_ENV, driver: process.env.EMAIL_DRIVER }
      const restore = () => {
        if (saved.node === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = saved.node
        if (saved.driver === undefined) delete process.env.EMAIL_DRIVER
        else process.env.EMAIL_DRIVER = saved.driver
      }
      afterEach(restore)

      it.each([['console'], [' console '], ['   '], [undefined]])(
        'EMAIL_DRIVER=%j in production: no letter, no live link, «не доставлено»',
        async (driver) => {
          ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
          if (driver === undefined) delete process.env.EMAIL_DRIVER
          else process.env.EMAIL_DRIVER = driver
          const t = await create(author)
          mode = 'blocked'
          await deliver()
          expect(emails).toEqual([])
          expect(await db.select().from(supportTicketLinks)).toEqual([])
          expect((await ticketRow(t.id)).undeliveredReason).toBe('bot_blocked')
          const jobs = await db
            .select()
            .from(scheduledJobs)
            .where(eq(scheduledJobs.kind, 'support_ticket_received'))
          expect(jobs[0]!.lastError).toBe('email_unavailable_in_production')
        },
      )

      it('a non-console driver in production still sends', async () => {
        ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
        process.env.EMAIL_DRIVER = 'smtp'
        await create(author)
        mode = 'blocked'
        await deliver()
        expect(emails).toHaveLength(1)
      })
    })

    it('a link is revoked when the letter fails to send; the retry issues a fresh one', async () => {
      let fail = true
      setSupportEmailSender(async (m) => {
        if (fail) throw new Error('smtp down')
        emails.push(m)
      })
      await create(author)
      mode = 'blocked'
      const first = await deliver()
      expect(first.retried).toBe(1)
      const links = await db.select().from(supportTicketLinks)
      expect(links).toHaveLength(1)
      expect(links[0]!.revokedAt).not.toBeNull()
      fail = false
      await deliver(60_000)
      expect(emails).toHaveLength(1)
      const all = await db.select().from(supportTicketLinks)
      expect(all.filter((l) => l.revokedAt === null)).toHaveLength(1)
    })

    it('an author disabled after the ticket was created gets nothing, by bot or by email', async () => {
      const t = await create(author)
      await db.update(users).set({ isActive: false }).where(eq(users.id, author))
      await reply(t.id)
      mode = 'blocked'
      await deliver()
      expect(await to(author)).toEqual([])
      expect(emails).toEqual([])
      expect(await db.select().from(supportTicketLinks)).toEqual([])
      // отключённый автор — не «не доставлено» из-за канала
      expect((await ticketRow(t.id)).undeliveredAt).toBeNull()
    })
  })

  describe('email link', () => {
    const issue = async (userId: number) => {
      const t = await create(userId)
      await platformSupportService.reply(
        { userId: support },
        t.id,
        { kind: 'internal', body: 'СЕКРЕТНАЯ ЗАМЕТКА' },
        { now: new Date(clock) },
      )
      await reply(t.id)
      mode = 'blocked'
      await deliver()
      mode = 'ok'
      const tokens = emails.map((e) => /\/support\/t\/([A-Za-z0-9_-]{43})/.exec(e.text)![1]!)
      return { t, tokens }
    }

    it('opens only its ticket, once, without internal notes or staff names', async () => {
      const { t, tokens } = await issue(author)
      const last = tokens.at(-1)!
      const view = await supportLinkService.open(last, { now: new Date(clock) })
      expect(view.id).toBe(t.id)
      expect(view.messages.map((m) => m.kind)).toEqual(['user', 'support'])
      expect(JSON.stringify(view)).not.toContain('СЕКРЕТНАЯ ЗАМЕТКА')
      expect(view.messages.find((m) => m.kind === 'support')!.author).toBeNull()
      expect(await codeOf(supportLinkService.open(last, { now: new Date(clock) }))).toBe(
        'support.link_invalid',
      )
    })

    it('a newer link revokes the older one; expired, unknown and malformed tokens are 404', async () => {
      const { tokens } = await issue(author)
      expect(tokens.length).toBeGreaterThanOrEqual(2)
      expect(await codeOf(supportLinkService.open(tokens[0]!, { now: new Date(clock) }))).toBe(
        'support.link_invalid',
      )
      const last = tokens.at(-1)!
      expect(
        await codeOf(supportLinkService.open(last, { now: new Date(clock + 30 * DAY + 1000) })),
      ).toBe('support.link_invalid')
      for (const bad of ['A'.repeat(43), 'short', `${last.slice(0, 42)}!`, ''])
        expect(await codeOf(supportLinkService.open(bad, { now: new Date(clock) }))).toBe(
          'support.link_invalid',
        )
      // неудачные попытки не гасят действующую ссылку
      expect((await supportLinkService.open(last, { now: new Date(clock) })).messages).toBeDefined()
    })

    it('a link of one ticket never opens another', async () => {
      const a = await issue(author)
      const other = await newUser('other')
      emails = []
      const b = await issue(other)
      const viewA = await supportLinkService.open(a.tokens.at(-1)!, { now: new Date(clock) })
      const viewB = await supportLinkService.open(b.tokens.at(-1)!, { now: new Date(clock) })
      expect(viewA.id).toBe(a.t.id)
      expect(viewB.id).toBe(b.t.id)
    })
  })
})
