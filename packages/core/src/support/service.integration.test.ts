import {
  auditLog,
  closeDb,
  db,
  eq,
  organizationMembers,
  supportTicketMessages,
  supportTickets,
  users,
} from '@volley-time/db'
import { grantPlatformRole, truncateAll } from '@volley-time/db/test-utils'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { organizationService } from '../organizations'

import { platformSupportService, runSupportAutoClose, supportService } from './service'

// Europe/Minsk — UTC+3; 2026-11-30 — понедельник
const at = (local: string) => new Date(`${local}+03:00`)
const DAY = 86_400_000
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string; name?: string }) => e.code ?? e.name,
  )

/**
 * Обращения в поддержку (29.1.1, P-22): номер S-NNNN, статусы и срок первого ответа в рабочих
 * часах, видимость (автор, владелец группы), внутренние заметки не уходят пользователю,
 * повторная отправка, конкурентный ответ, автозакрытие и журнал.
 */
describe('support tickets (integration)', () => {
  let seq = 0
  let player: number, other: number, owner: number, organizer: number
  let support: number, admin: number, finance: number
  let orgId: number

  const newUser = async (label: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `sup-${label}-${++seq}@t.by`, name: label, telegramUsername: `${label}_tg` })
      .returning()
    return u!.id
  }
  const create = (
    userId: number,
    extra: Record<string, unknown> = {},
    now = at('2026-11-30T10:00:00'),
  ) =>
    supportService.create(
      { userId },
      { topic: 'Не проходит оплата', body: 'Помогите', channel: 'mini_app', ...extra },
      { now },
    )
  const ticketAudit = (id: number) =>
    db
      .select({ action: auditLog.action, actor: auditLog.userId, newValue: auditLog.newValue })
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
      .orderBy(auditLog.id)

  beforeEach(async () => {
    await truncateAll()
    await db.delete(auditLog)
    player = await newUser('player')
    other = await newUser('other')
    owner = await newUser('owner')
    organizer = await newUser('organizer')
    support = await newUser('support')
    admin = await newUser('admin')
    finance = await newUser('finance')
    await grantPlatformRole(support, 'support')
    await grantPlatformRole(admin, 'admin')
    await grantPlatformRole(finance, 'finance')
    orgId = (await organizationService.create({ userId: owner }, { name: 'Sup Org' })).id
    await db.insert(organizationMembers).values([
      { organizationId: orgId, userId: organizer, role: 'organizer', status: 'active' },
      { organizationId: orgId, userId: player, role: 'player', status: 'active' },
    ])
    await db.delete(auditLog)
  })

  afterAll(async () => {
    await truncateAll()
    await db.delete(auditLog)
    await closeDb()
  })

  it('creates S-NNNN tickets with a stored 4-business-hour due time and an audit entry', async () => {
    const a = await create(player, {}, at('2026-11-30T18:30:00'))
    const b = await create(other)
    expect(a.number).toMatch(/^S-\d{4,}$/)
    expect(Number(b.number.slice(2))).toBe(Number(a.number.slice(2)) + 1)
    expect(a).toMatchObject({ status: 'new', authorRole: 'player', organization: null, mine: true })
    expect(a.messages).toEqual([expect.objectContaining({ kind: 'user', body: 'Помогите' })])
    const [row] = await db.select().from(supportTickets).where(eq(supportTickets.id, a.id))
    // 18:30 пн → 1,5 ч до 20:00, ещё 2,5 ч со вторника 9:00
    expect(row!.firstResponseDueAt.toISOString()).toBe(at('2026-12-01T11:30:00').toISOString())
    expect((await ticketAudit(a.id)).map((r) => r.action)).toEqual(['support_ticket.created'])
  })

  it('SLA over the weekend: Friday evening ticket is due on Saturday', async () => {
    const t = await create(player, {}, at('2026-12-04T19:00:00'))
    const [row] = await db.select().from(supportTickets).where(eq(supportTickets.id, t.id))
    expect(row!.firstResponseDueAt.toISOString()).toBe(at('2026-12-05T13:00:00').toISOString())
  })

  it('role of the author comes from the membership; a foreign group is refused', async () => {
    expect((await create(owner, { organizationId: orgId })).authorRole).toBe('owner')
    expect((await create(organizer, { organizationId: orgId })).authorRole).toBe('organizer')
    expect(await codeOf(create(other, { organizationId: orgId }))).toBe(
      'support.organization_unavailable',
    )
  })

  it('repeated submit with the same client key returns the same ticket', async () => {
    const a = await create(player, { clientKey: 'k-1' })
    const b = await create(player, { clientKey: 'k-1' })
    expect(b.id).toBe(a.id)
    expect(await db.select().from(supportTickets)).toHaveLength(1)
    expect(await db.select().from(supportTicketMessages)).toHaveLength(1)
    // тот же ключ у другого автора — другое обращение
    expect((await create(other, { clientKey: 'k-1' })).id).not.toBe(a.id)
  })

  it('IDOR: a stranger and a group organizer do not see or touch a foreign ticket', async () => {
    const t = await create(player, { organizationId: orgId })
    for (const u of [other, organizer]) {
      expect(await codeOf(supportService.get({ userId: u }, t.id))).toBe('support.ticket_not_found')
      expect(await codeOf(supportService.postMessage({ userId: u }, t.id, { body: 'чужое' }))).toBe(
        'support.ticket_not_found',
      )
      expect(await codeOf(supportService.solve({ userId: u }, t.id))).toBe(
        'support.ticket_not_found',
      )
    }
    expect((await supportService.list({ userId: other }, { mine: '1' })).items).toEqual([])
    expect(await codeOf(supportService.list({ userId: organizer }, { org: String(orgId) }))).toBe(
      'support.organization_unavailable',
    )
    expect(await codeOf(supportService.get({ userId: player }, 2_147_483_000))).toBe(
      'support.ticket_not_found',
    )
  })

  it('group owner sees the group tickets (read only), the author sees only own', async () => {
    const t = await create(player, { organizationId: orgId })
    await create(player)
    const orgList = await supportService.list({ userId: owner }, { org: String(orgId) })
    expect(orgList.items.map((i) => i.id)).toEqual([t.id])
    expect(orgList.items[0]!.mine).toBe(false)
    expect((await supportService.get({ userId: owner }, t.id)).id).toBe(t.id)
    expect(await codeOf(supportService.postMessage({ userId: owner }, t.id, { body: 'x' }))).toBe(
      'support.ticket_not_found',
    )
    expect((await supportService.list({ userId: player }, { mine: '1' })).items).toHaveLength(2)
  })

  it('internal notes never reach the user API; support reply moves to answered', async () => {
    const t = await create(player)
    await platformSupportService.reply({ userId: support }, t.id, {
      kind: 'internal',
      body: 'Проверить платёж в банке',
    })
    let mine = await supportService.get({ userId: player }, t.id)
    expect(mine.status).toBe('new')
    expect(mine.messages.map((m) => m.kind)).toEqual(['user'])
    expect(JSON.stringify(await supportService.list({ userId: player }, {}))).not.toContain(
      'Проверить платёж',
    )
    await platformSupportService.reply(
      { userId: support },
      t.id,
      { kind: 'support', body: 'Оплата прошла' },
      { now: at('2026-11-30T11:00:00') },
    )
    mine = await supportService.get({ userId: player }, t.id)
    expect(mine.status).toBe('answered')
    expect(mine.messages.map((m) => m.kind)).toEqual(['user', 'support'])
    expect(JSON.stringify(mine)).not.toContain('Проверить платёж')
    // имя сотрудника пользователю не показывается
    expect(mine.messages[1]!.author).toBeNull()
    const staff = await platformSupportService.get({ userId: support }, t.id)
    expect(staff.messages.map((m) => m.kind)).toEqual(['user', 'internal', 'support'])
    expect(staff.dueState).toBe('met')
    expect(staff.assignee?.id).toBe(support)
  })

  it('concurrent replies of two staff members: both kept, status and assignee once', async () => {
    const t = await create(player)
    await Promise.all([
      platformSupportService.reply({ userId: support }, t.id, { kind: 'support', body: 'Ответ 1' }),
      platformSupportService.reply({ userId: admin }, t.id, { kind: 'support', body: 'Ответ 2' }),
    ])
    const staff = await platformSupportService.get({ userId: admin }, t.id)
    expect(staff.messages.filter((m) => m.kind === 'support')).toHaveLength(2)
    expect(staff.status).toBe('answered')
    const actions = (await ticketAudit(t.id)).map((r) => r.action)
    expect(actions.filter((a) => a === 'support_ticket.status_changed')).toHaveLength(1)
    expect(actions.filter((a) => a === 'support_ticket.assigned')).toHaveLength(1)
  })

  it('user reply returns answered to in_progress; solved reopens within 7 days only', async () => {
    const t = await create(player)
    await platformSupportService.reply({ userId: support }, t.id, { kind: 'support', body: 'ok' })
    await supportService.postMessage({ userId: player }, t.id, { body: 'Не помогло' })
    expect((await supportService.get({ userId: player }, t.id)).status).toBe('in_progress')
    const solvedAt = at('2026-12-01T10:00:00')
    const solved = await supportService.solve({ userId: player }, t.id, { now: solvedAt })
    expect(solved.status).toBe('solved')
    // повторное «решено» — без новой записи журнала
    await supportService.solve({ userId: player }, t.id, { now: solvedAt })
    const reopened = await supportService.postMessage(
      { userId: player },
      t.id,
      { body: 'Снова' },
      { now: new Date(solvedAt.getTime() + 6 * DAY) },
    )
    expect(reopened.status).toBe('in_progress')
    await supportService.solve({ userId: player }, t.id, { now: solvedAt })
    expect(
      await codeOf(
        supportService.postMessage(
          { userId: player },
          t.id,
          { body: 'Поздно' },
          { now: new Date(solvedAt.getTime() + 8 * DAY) },
        ),
      ),
    ).toBe('support.ticket_closed')
    const statuses = (await ticketAudit(t.id))
      .filter((r) => r.action === 'support_ticket.status_changed')
      .map((r) => (r.newValue as { to: string }).to)
    expect(statuses).toEqual(['answered', 'in_progress', 'solved', 'in_progress', 'solved'])
  })

  it('repeated user message with the same client key is stored once', async () => {
    const t = await create(player)
    await supportService.postMessage({ userId: player }, t.id, { body: 'Ещё', clientKey: 'm-1' })
    await supportService.postMessage({ userId: player }, t.id, { body: 'Ещё', clientKey: 'm-1' })
    expect((await supportService.get({ userId: player }, t.id)).messages).toHaveLength(2)
  })

  it('staff: queue with due flags, status / assignee / topic changes are audited', async () => {
    const t = await create(player, {}, at('2026-11-30T18:30:00'))
    const near = await platformSupportService.queue(
      { userId: support },
      {},
      { now: at('2026-12-01T10:45:00') },
    )
    expect(near.items.find((i) => i.id === t.id)?.dueState).toBe('near')
    const overdue = await platformSupportService.queue(
      { userId: support },
      { q: t.number },
      { now: at('2026-12-01T12:00:00') },
    )
    expect(overdue.items.map((i) => [i.id, i.dueState])).toEqual([[t.id, 'overdue']])
    // ночью счётчик стоит: в 23:00 до срока те же 2,5 рабочих часа
    const night = await platformSupportService.queue(
      { userId: support },
      {},
      { now: at('2026-11-30T23:00:00') },
    )
    expect(night.items[0]!.dueState).toBe('ok')
    await platformSupportService.update({ userId: admin }, t.id, { assigneeUserId: support })
    await platformSupportService.update({ userId: admin }, t.id, { topic: 'Оплата картой' })
    await platformSupportService.update({ userId: support }, t.id, { status: 'solved' })
    expect(
      (await platformSupportService.queue({ userId: support }, { assignee: 'me', status: 'all' }))
        .items,
    ).toHaveLength(1)
    expect(
      await codeOf(
        platformSupportService.update({ userId: admin }, t.id, { assigneeUserId: finance }),
      ),
    ).toBe('support.assignee_invalid')
    const log = await ticketAudit(t.id)
    expect(log.map((r) => r.action)).toEqual([
      'support_ticket.created',
      'support_ticket.assigned',
      'support_ticket.status_changed',
      'support_ticket.topic_changed',
      'support_ticket.status_changed',
    ])
    expect(log[1]!.newValue).toMatchObject({ from: null, to: support })
  })

  it('assignees (29.3.6): active support-policy staff only, id and name only; Support and Admin hand over', async () => {
    const analyst = await newUser('analyst')
    await grantPlatformRole(analyst, 'analyst')
    const blocked = await newUser('blocked')
    await grantPlatformRole(blocked, 'support')
    await db.update(users).set({ isActive: false }).where(eq(users.id, blocked))
    for (const u of [support, admin]) {
      const res = await platformSupportService.assignees({ userId: u })
      expect(res.items.map((i) => i.id).sort()).toEqual([support, admin].sort())
      for (const item of res.items) expect(Object.keys(item).sort()).toEqual(['id', 'name'])
    }
    for (const u of [finance, analyst, player]) {
      expect(await codeOf(platformSupportService.assignees({ userId: u }))).toMatch(/^forbidden\./)
    }
    const t = await create(player)
    await platformSupportService.update({ userId: support }, t.id, { assigneeUserId: admin })
    await platformSupportService.update({ userId: admin }, t.id, { assigneeUserId: support })
    expect(
      await codeOf(
        platformSupportService.update({ userId: support }, t.id, { assigneeUserId: analyst }),
      ),
    ).toBe('support.assignee_invalid')
    expect(
      await codeOf(
        platformSupportService.update({ userId: support }, t.id, { assigneeUserId: blocked }),
      ),
    ).toBe('support.assignee_invalid')
  })

  it('staff roles: finance and plain users are refused by the service too', async () => {
    const t = await create(player)
    for (const u of [finance, player]) {
      expect(await codeOf(platformSupportService.queue({ userId: u }, {}))).toMatch(/^forbidden\./)
      expect(
        await codeOf(
          platformSupportService.reply({ userId: u }, t.id, { kind: 'support', body: 'x' }),
        ),
      ).toMatch(/^forbidden\./)
    }
  })

  it('auto-close is idempotent: one warning after 2 days, solved after 3 days', async () => {
    const t = await create(player)
    const answeredAt = at('2026-11-30T11:00:00')
    await platformSupportService.reply(
      { userId: support },
      t.id,
      { kind: 'support', body: 'Готово' },
      { now: answeredAt },
    )
    const t0 = answeredAt.getTime()
    expect(await runSupportAutoClose(new Date(t0 + DAY))).toEqual({ warned: [], solved: [] })
    expect(await runSupportAutoClose(new Date(t0 + 2 * DAY))).toEqual({
      warned: [t.id],
      solved: [],
    })
    expect(await runSupportAutoClose(new Date(t0 + 2 * DAY + 60_000))).toEqual({
      warned: [],
      solved: [],
    })
    const [r1, r2] = await Promise.all([
      runSupportAutoClose(new Date(t0 + 3 * DAY)),
      runSupportAutoClose(new Date(t0 + 3 * DAY)),
    ])
    expect([...r1!.solved, ...r2!.solved]).toEqual([t.id])
    expect([...r1!.warned, ...r2!.warned]).toEqual([])
    const mine = await supportService.get({ userId: player }, t.id)
    expect(mine.status).toBe('solved')
    expect(mine.messages.at(-1)!.kind).toBe('system')
    const closes = (await ticketAudit(t.id)).filter(
      (r) => (r.newValue as { to?: string } | null)?.to === 'solved',
    )
    expect(closes).toHaveLength(1)
    expect(closes[0]!.actor).toBeNull()
  })

  it('a user reply after the warning cancels the auto-close', async () => {
    const t = await create(player)
    const t0 = at('2026-11-30T11:00:00').getTime()
    await platformSupportService.reply(
      { userId: support },
      t.id,
      { kind: 'support', body: 'Готово' },
      { now: new Date(t0) },
    )
    await runSupportAutoClose(new Date(t0 + 2 * DAY))
    await supportService.postMessage({ userId: player }, t.id, { body: 'Подождите' })
    expect(await runSupportAutoClose(new Date(t0 + 4 * DAY))).toEqual({ warned: [], solved: [] })
    expect((await supportService.get({ userId: player }, t.id)).status).toBe('in_progress')
  })
})
