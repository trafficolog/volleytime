import {
  organizationService,
  setSupportStorage,
  type SupportObjectStorage,
} from '@volley-time/core'
import {
  auditLog,
  closeDb,
  db,
  organizationMembers,
  supportAttachments,
  users,
} from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

const codeOf = (body: unknown) => (body as { data?: { code?: string } }).data?.code
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7])

/** Хранилище в памяти (инъекция клиента): ключ объекта берётся из выданной PUT-ссылки. */
function memoryStorage() {
  const objects = new Map<string, Uint8Array>()
  const storage: SupportObjectStorage = {
    presignPut: (key, { contentType }) => ({
      url: `https://bucket.test/${key}?X-Amz-Signature=put`,
      headers: { 'Content-Type': contentType },
    }),
    presignGet: (key) => `https://bucket.test/${key}?X-Amz-Signature=get`,
    async head(key) {
      const o = objects.get(key)
      return o ? { size: o.length } : null
    },
    async readStart(key, bytes) {
      return objects.get(key)?.subarray(0, bytes) ?? null
    },
    async remove(key) {
      objects.delete(key)
    },
  }
  const put = (uploadUrl: string, bytes: Uint8Array) =>
    objects.set(new URL(uploadUrl).pathname.slice(1), bytes)
  return { storage, objects, put }
}

/**
 * Task 29.1.3 (P-24): API вложений и контекста. Загрузка — любой вошедший пользователь; привязка —
 * только своя загрузка; вложение внутренней заметки пользователю не уходит; Analyst не отвечает в
 * обращения и не видит их; без настроек хранилища — понятная 503.
 */
describe('support attachments API (29.1.3)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  let author: number, stranger: number, support: number, analyst: number
  let orgId: number
  const mem = memoryStorage()

  const uploadAs = async (user: number, bytes = PNG, contentType = 'image/png') => {
    const res = await request('POST', '/api/support/uploads', {
      user,
      body: { contentType, size: bytes.length },
    })
    expect(res.status, res.text).toBe(200)
    const body = res.body as { id: number; uploadUrl: string }
    mem.put(body.uploadUrl, bytes)
    return body.id
  }

  beforeAll(async () => {
    request = await createTestApi()
    await truncateAll()
    setSupportStorage(mem.storage)
    const rows = await db
      .insert(users)
      .values(
        ['author', 'stranger', 'support', 'analyst'].map((n) => ({
          name: n,
          email: `${n}@attach.test`,
        })),
      )
      .returning()
    ;[author, stranger, support, analyst] = rows.map((r) => r.id) as [
      number,
      number,
      number,
      number,
    ]
    await grantPlatformRole(support, 'support')
    await grantPlatformRole(analyst, 'analyst')
    orgId = (await organizationService.create({ userId: stranger }, { name: 'Attach Org' })).id
    await db
      .insert(organizationMembers)
      .values({ organizationId: orgId, userId: author, role: 'player', status: 'active' })
  }, 60_000)

  afterAll(async () => {
    setSupportStorage(undefined)
    await truncateAll()
    await db.delete(auditLog)
    await closeDb()
  })

  it('POST /api/support/uploads: signed PUT for an image, 422 for other types and sizes', async () => {
    const ok = await request('POST', '/api/support/uploads', {
      user: author,
      body: { contentType: 'image/heic', size: 2048 },
    })
    expect(ok.status, ok.text).toBe(200)
    expect(ok.body).toMatchObject({
      method: 'PUT',
      uploadUrl: expect.stringContaining('bucket.test'),
    })
    expect(ok.headers.get('cache-control')).toBe('no-store')
    const pdf = await request('POST', '/api/support/uploads', {
      user: author,
      body: { contentType: 'application/pdf', size: 10 },
    })
    expect(pdf.status).toBe(422)
    expect(codeOf(pdf.body)).toBe('support.attachment_type_unsupported')
    const big = await request('POST', '/api/support/uploads', {
      user: author,
      body: { contentType: 'image/png', size: 10 * 1024 * 1024 + 1 },
    })
    expect(big.status).toBe(422)
    expect(codeOf(big.body)).toBe('support.attachment_too_large')
  })

  it('attachments travel with the ticket; a foreign upload is 422 without changes', async () => {
    const own = await uploadAs(author)
    const foreign = await uploadAs(stranger)
    const bad = await request('POST', '/api/support/tickets', {
      user: author,
      body: { topic: 'x', body: 'y', channel: 'cabinet', attachments: [foreign] },
    })
    expect(bad.status).toBe(422)
    expect(codeOf(bad.body)).toBe('support.attachment_invalid')
    const res = await request('POST', '/api/support/tickets', {
      user: author,
      body: {
        topic: 'Скрин',
        body: 'Ошибка',
        channel: 'mini_app',
        organizationId: orgId,
        attachments: [own],
        context: { platform: 'telegram', screen: '/m/home', appVersion: 'v0.6.0' },
      },
    })
    expect(res.status, res.text).toBe(200)
    const t = res.body as {
      id: number
      context: { platform: string; role: string }
      messages: { attachments: { id: number; url: string }[] }[]
    }
    expect(t.context).toMatchObject({ platform: 'telegram', role: 'player' })
    expect(t.messages[0]!.attachments.map((a) => a.id)).toEqual([own])
    expect(res.text).not.toContain('objectKey')

    // Analyst не отвечает и не видит; Support прикладывает к внутренней заметке
    const note = await uploadAs(support)
    const byAnalyst = await request('POST', `/api/platform/support/tickets/${t.id}/messages`, {
      user: analyst,
      body: { kind: 'internal', body: 'x', attachments: [note] },
    })
    expect(byAnalyst.status).toBe(403)
    const internal = await request('POST', `/api/platform/support/tickets/${t.id}/messages`, {
      user: support,
      body: { kind: 'internal', body: 'Заметка', attachments: [note] },
    })
    expect(internal.status, internal.text).toBe(200)
    const staff = await request('GET', `/api/platform/support/tickets/${t.id}`, { user: support })
    expect(staff.text).toContain(`"id":${note}`)
    expect((staff.body as { context: unknown }).context).toMatchObject({ platform: 'telegram' })
    const mine = await request('GET', `/api/support/tickets/${t.id}`, { user: author })
    expect(mine.status).toBe(200)
    const ids = (mine.body as typeof t).messages.flatMap((m) => m.attachments.map((a) => a.id))
    expect(ids).toEqual([own])
    // группа стала владельца stranger: читает обращение, но без контекста автора
    const owner = await request('GET', `/api/support/tickets/${t.id}`, { user: stranger })
    expect(owner.status).toBe(200)
    expect((owner.body as { context: unknown }).context).toBeNull()
    expect(owner.text).not.toContain(`"id":${note}`)
  })

  it('GET /api/support/context returns only the caller options', async () => {
    const res = await request('GET', '/api/support/context', { user: author })
    expect(res.status, res.text).toBe(200)
    expect(res.body).toEqual({ events: [], subscriptions: [] })
  })

  it('without storage settings uploads answer 503 and tickets keep working', async () => {
    setSupportStorage(null)
    try {
      const res = await request('POST', '/api/support/uploads', {
        user: author,
        body: { contentType: 'image/png', size: 10 },
      })
      expect(res.status).toBe(503)
      expect(codeOf(res.body)).toBe('support.attachments_unavailable')
      const t = await request('POST', '/api/support/tickets', {
        user: author,
        body: { topic: 'Без вложений', body: 'Текст', channel: 'cabinet' },
      })
      expect(t.status, t.text).toBe(200)
    } finally {
      setSupportStorage(mem.storage)
    }
    expect((await db.select().from(supportAttachments)).length).toBeGreaterThan(0)
  })
})
