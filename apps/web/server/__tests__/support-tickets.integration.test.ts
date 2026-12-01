import {
  organizationService,
  processDueJobs,
  setNotifierTransport,
  setSupportEmailSender,
} from '@volley-time/core'
import {
  asc,
  auditLog,
  closeDb,
  db,
  eq,
  organizationMembers,
  scheduledJobs,
  supportTicketMessages,
  supportTickets,
  users,
} from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestApi, listApiRoutes } from './harness'

const codeOf = (body: unknown) => (body as { data?: { code?: string } }).data?.code
const MISSING = 2_147_483_000

/**
 * Task 29.1.1 (P-22): API обращений пользователя. Каждый маршрут `/api/support/**` описан здесь:
 * аноним — 401, чужое обращение — 404 без изменений (IDOR), внутренние заметки не уходят
 * пользователю. Роли команды платформы для `/api/platform/support/**` — в platform-roles.
 */
const USER_ROUTES = [
  'GET /api/support/tickets',
  'POST /api/support/tickets',
  'GET /api/support/tickets/:id',
  'POST /api/support/tickets/:id/messages',
  'POST /api/support/tickets/:id/solve',
  // 29.1.3 (P-24): загрузка вложения и варианты «К чему относится»; роли и IDOR — support-attachments
  'POST /api/support/uploads',
  'GET /api/support/context',
]

/** 29.1.2 (P-23): переписка по ссылке из письма — без сессии, по одноразовому токену. */
const LINK_ROUTES = ['GET /api/support/t/:token']

describe('support tickets API (29.1.1)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  let author: number, stranger: number, owner: number, organizer: number
  let support: number, analyst: number
  let orgId: number
  let ticketId: number

  const snapshot = async () =>
    JSON.stringify(
      await Promise.all([
        db.select().from(supportTickets).orderBy(asc(supportTickets.id)),
        db.select().from(supportTicketMessages).orderBy(asc(supportTicketMessages.id)),
        db.select().from(auditLog).orderBy(asc(auditLog.id)),
      ]),
    )

  beforeAll(async () => {
    request = await createTestApi()
    await truncateAll()
    const rows = await db
      .insert(users)
      .values(
        ['author', 'stranger', 'owner', 'organizer', 'support', 'analyst'].map((n) => ({
          name: n,
          email: `${n}@support.test`,
          telegramUsername: `${n}_tg`,
        })),
      )
      .returning()
    ;[author, stranger, owner, organizer, support, analyst] = rows.map((r) => r.id) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    await grantPlatformRole(support, 'support')
    await grantPlatformRole(analyst, 'analyst')
    orgId = (await organizationService.create({ userId: owner }, { name: 'Support Org' })).id
    await db.insert(organizationMembers).values([
      { organizationId: orgId, userId: author, role: 'player', status: 'active' },
      { organizationId: orgId, userId: organizer, role: 'organizer', status: 'active' },
    ])
    const res = await request('POST', '/api/support/tickets', {
      user: author,
      body: {
        topic: 'Не проходит оплата',
        body: 'Помогите',
        channel: 'mini_app',
        organizationId: orgId,
      },
    })
    expect(res.status, res.text).toBe(200)
    ticketId = (res.body as { id: number }).id
    const note = await request('POST', `/api/platform/support/tickets/${ticketId}/messages`, {
      user: support,
      body: { kind: 'internal', body: 'СЕКРЕТНАЯ ЗАМЕТКА' },
    })
    expect(note.status, note.text).toBe(200)
  }, 60_000)

  afterAll(async () => {
    await truncateAll()
    await db.delete(auditLog)
    await closeDb()
  })

  it('every route under /api/support is covered here', async () => {
    const actual = (await listApiRoutes())
      .filter(({ route }) => route.startsWith('/api/support/') || route === '/api/support')
      .map(({ method, route }) => `${method.toUpperCase()} ${route}`)
      .sort()
    expect([...USER_ROUTES, ...LINK_ROUTES].sort()).toEqual(actual)
  })

  it.each(USER_ROUTES)('%s: anonymous gets 401', async (key) => {
    const [method, route] = key.split(' ') as [string, string]
    const res = await request(method, route.replace(':id', String(ticketId)), {
      body: method === 'GET' ? undefined : {},
    })
    expect(res.status).toBe(401)
  })

  it.each(USER_ROUTES.filter((k) => k.includes(':id')))(
    '%s: stranger and group organizer get 404 on a foreign ticket, nothing changes',
    async (key) => {
      const [method, route] = key.split(' ') as [string, string]
      const before = await snapshot()
      for (const user of [stranger, organizer]) {
        const res = await request(method, route.replace(':id', String(ticketId)), {
          user,
          body: method === 'GET' ? undefined : { body: 'чужое' },
        })
        expect(res.status, `${key} as ${user}`).toBe(404)
        expect(codeOf(res.body)).toBe('support.ticket_not_found')
      }
      const missing = await request(method, route.replace(':id', String(MISSING)), {
        user: author,
        body: method === 'GET' ? undefined : { body: 'нет' },
      })
      expect(missing.status).toBe(404)
      expect(await snapshot()).toBe(before)
    },
  )

  it('the author sees the ticket without internal notes, in the list and the detail', async () => {
    const list = await request('GET', '/api/support/tickets?mine=1', { user: author })
    expect(list.status).toBe(200)
    expect((list.body as { items: { id: number }[] }).items.map((i) => i.id)).toEqual([ticketId])
    const detail = await request('GET', `/api/support/tickets/${ticketId}`, { user: author })
    expect(detail.status).toBe(200)
    expect(detail.text).not.toContain('СЕКРЕТНАЯ ЗАМЕТКА')
    expect(detail.text).not.toContain('internal')
    expect(detail.body).toMatchObject({ number: expect.stringMatching(/^S-\d{4,}$/) })
    expect(list.text).not.toContain('СЕКРЕТНАЯ ЗАМЕТКА')
    const staff = await request('GET', `/api/platform/support/tickets/${ticketId}`, {
      user: support,
    })
    expect(staff.text).toContain('СЕКРЕТНАЯ ЗАМЕТКА')
  })

  it('group tickets: owner reads them, organizer gets 403, stranger lists nothing', async () => {
    const own = await request('GET', `/api/support/tickets?org=${orgId}`, { user: owner })
    expect(own.status).toBe(200)
    expect(own.text).not.toContain('СЕКРЕТНАЯ ЗАМЕТКА')
    expect((own.body as { items: unknown[] }).items).toHaveLength(1)
    const org = await request('GET', `/api/support/tickets?org=${orgId}`, { user: organizer })
    expect(org.status).toBe(403)
    expect(codeOf(org.body)).toBe('support.organization_unavailable')
    const none = await request('GET', '/api/support/tickets', { user: stranger })
    expect((none.body as { items: unknown[] }).items).toEqual([])
  })

  it('creating in a foreign group is refused; invalid body is 422', async () => {
    const res = await request('POST', '/api/support/tickets', {
      user: stranger,
      body: { topic: 'x', body: 'y', channel: 'cabinet', organizationId: orgId },
    })
    expect(res.status).toBe(403)
    const bad = await request('POST', '/api/support/tickets', {
      user: stranger,
      body: { topic: '', body: 'y', channel: 'fax' },
    })
    expect(bad.status).toBe(422)
  })

  it('Analyst cannot open the support queue nor search it by contact (R-15)', async () => {
    for (const q of ['', '?q=author%40support.test', '?q=author_tg']) {
      const res = await request('GET', `/api/platform/support/tickets${q}`, { user: analyst })
      expect(res.status).toBe(403)
      expect(codeOf(res.body)).toBe('forbidden.platform_role')
      expect(res.text).not.toContain('author@support.test')
    }
    // Support ищет по номеру и теме; поиск по контактам не находит обращение
    const byEmail = await request('GET', '/api/platform/support/tickets?q=author%40support.test', {
      user: support,
    })
    expect((byEmail.body as { items: unknown[] }).items).toEqual([])
    const byTopic = await request('GET', '/api/platform/support/tickets?q=оплата', {
      user: support,
    })
    expect((byTopic.body as { items: { id: number }[] }).items.map((i) => i.id)).toEqual([ticketId])
  })

  it('solve and the closed ticket: support reply to a solved ticket is 409', async () => {
    const solved = await request('POST', `/api/support/tickets/${ticketId}/solve`, {
      user: author,
    })
    expect(solved.status).toBe(200)
    expect(solved.body).toMatchObject({ status: 'solved', canReopen: true })
    const reply = await request('POST', `/api/platform/support/tickets/${ticketId}/messages`, {
      user: support,
      body: { kind: 'support', body: 'Поздний ответ' },
    })
    expect(reply.status).toBe(409)
    expect(codeOf(reply.body)).toBe('support.ticket_solved')
  })

  it('queue exposes «не доставлено» and filters by it (29.1.2)', async () => {
    const res = await request('GET', '/api/platform/support/tickets?status=all&undelivered=1', {
      user: support,
    })
    expect(res.status, res.text).toBe(200)
    expect((res.body as { items: unknown[] }).items).toEqual([])
    const all = await request('GET', '/api/platform/support/tickets?status=all', { user: support })
    expect((all.body as { items: { undelivered: unknown }[] }).items[0]!.undelivered).toBeNull()
  })

  it('GET /api/support/t/:token opens the ticket once without a session; bad tokens are 404', async () => {
    const emails: { text: string }[] = []
    setNotifierTransport({
      async send() {
        throw new Error('bot down')
      },
    })
    setSupportEmailSender(async (m) => {
      emails.push(m)
    })
    const webUrl = process.env.NUXT_PUBLIC_WEB_URL
    process.env.NUXT_PUBLIC_WEB_URL = 'https://vt.test'
    try {
      await db.delete(scheduledJobs)
      await db.update(users).set({ telegramUserId: null }).where(eq(users.id, stranger))
      const created = await request('POST', '/api/support/tickets', {
        user: stranger,
        body: { topic: 'Письмо', body: 'Без Telegram', channel: 'cabinet' },
      })
      expect(created.status, created.text).toBe(200)
      const id = (created.body as { id: number }).id
      await processDueJobs({ paceMs: 0 })
      const token = /\/support\/t\/([A-Za-z0-9_-]{43})/.exec(emails.at(-1)!.text)![1]!
      const before = await snapshot()
      for (const bad of [
        'A'.repeat(43),
        'x',
        `${token.slice(0, 42)}${token.endsWith('A') ? 'B' : 'A'}`,
      ]) {
        const res = await request('GET', `/api/support/t/${bad}`)
        expect(res.status, bad).toBe(404)
        expect(codeOf(res.body)).toBe('support.link_invalid')
      }
      expect(await snapshot()).toBe(before)
      const ok = await request('GET', `/api/support/t/${token}`)
      expect(ok.status, ok.text).toBe(200)
      expect(ok.body).toMatchObject({ id, mine: false, canReopen: false })
      const again = await request('GET', `/api/support/t/${token}`)
      expect(again.status).toBe(404)
      expect(codeOf(again.body)).toBe('support.link_invalid')
    } finally {
      if (webUrl === undefined) delete process.env.NUXT_PUBLIC_WEB_URL
      else process.env.NUXT_PUBLIC_WEB_URL = webUrl
      setSupportEmailSender(null)
      await db.delete(scheduledJobs)
    }
  })
})
