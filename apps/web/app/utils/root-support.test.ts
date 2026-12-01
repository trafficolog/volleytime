import type { PlatformSupportTicketRow } from '@volley-time/shared'
import { describe, expect, it } from 'vitest'

import {
  channelLabel,
  dueInfo,
  durationText,
  filterQueue,
  messageTime,
  pastTickets,
  queueCounters,
  roleLabel,
  sortQueue,
  STATUS_OPTIONS,
  ticketFailureMessage,
  ticketHref,
  waitText,
} from './root-support'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()

let seq = 0
function row(over: Partial<PlatformSupportTicketRow> = {}): PlatformSupportTicketRow {
  seq += 1
  return {
    id: seq,
    number: `S-${String(1000 + seq)}`,
    topic: `Тема ${seq}`,
    channel: 'mini_app',
    status: 'new',
    authorRole: 'player',
    organization: null,
    createdAt: iso(60),
    updatedAt: iso(60),
    solvedAt: null,
    author: { id: 5, name: 'Маша', email: null, telegramUsername: null },
    assignee: null,
    firstResponseDueAt: new Date(NOW + 120 * 60_000).toISOString(),
    firstRespondedAt: null,
    dueState: 'ok',
    autocloseWarnedAt: null,
    lastMessageAt: iso(60),
    undelivered: null,
    ...over,
  }
}

const ME = 7

describe('filterQueue', () => {
  const overdueUnassigned = row({ dueState: 'overdue' })
  const overdueOther = row({
    dueState: 'overdue',
    status: 'in_progress',
    assignee: { id: 9, name: 'Анна' },
  })
  const mineNear = row({
    dueState: 'near',
    status: 'in_progress',
    assignee: { id: ME, name: 'Я' },
  })
  const freshUnassigned = row()
  const solved = row({
    status: 'solved',
    dueState: 'met',
    assignee: { id: ME, name: 'Я' },
    firstRespondedAt: iso(10),
  })
  const answered = row({ status: 'answered', dueState: 'met', firstRespondedAt: iso(5) })
  const all = [overdueUnassigned, overdueOther, mineNear, freshUnassigned, solved, answered]
  const base = { tab: 'active', role: 'all', undelivered: false, meId: ME } as const

  it('active: everything but solved', () => {
    expect(filterQueue(all, base)).not.toContain(solved)
    expect(filterQueue(all, base)).toHaveLength(5)
  })

  it('new: only status new', () => {
    expect(filterQueue(all, { ...base, tab: 'new' })).toEqual([overdueUnassigned, freshUnassigned])
  })

  it('all: includes solved', () => {
    expect(filterQueue(all, { ...base, tab: 'all' })).toHaveLength(6)
  })

  it('mine: own tickets, and an overdue ticket without an assignee cannot be hidden', () => {
    const res = filterQueue(all, { ...base, tab: 'mine' })
    expect(res).toContain(mineNear)
    expect(res).toContain(overdueUnassigned)
    expect(res).not.toContain(overdueOther)
    expect(res).not.toContain(freshUnassigned)
    expect(res).not.toContain(solved)
  })

  it('mine keeps the overdue unassigned ticket even when the role is not loaded', () => {
    const res = filterQueue(all, { ...base, tab: 'mine', meId: null })
    expect(res).toEqual([overdueUnassigned])
  })

  it('mine still respects the role filter chosen by the user', () => {
    const coach = row({ dueState: 'overdue', authorRole: 'coach' })
    expect(
      filterQueue([overdueUnassigned, coach], { ...base, tab: 'mine', role: 'coach' }),
    ).toEqual([coach])
  })

  it('role filter: organizers are owners and organizers; visitors only under all roles', () => {
    const items = [
      row({ authorRole: 'player' }),
      row({ authorRole: 'coach' }),
      row({ authorRole: 'owner' }),
      row({ authorRole: 'organizer' }),
      row({ authorRole: 'visitor' }),
    ]
    const roles = (role: 'all' | 'player' | 'coach' | 'organizer') =>
      filterQueue(items, { ...base, role }).map((r) => r.authorRole)
    expect(roles('all')).toHaveLength(5)
    expect(roles('player')).toEqual(['player'])
    expect(roles('coach')).toEqual(['coach'])
    expect(roles('organizer')).toEqual(['owner', 'organizer'])
  })

  it('undelivered: only tickets marked as not delivered', () => {
    const lost = row({ undelivered: { at: iso(30), reason: 'no_channel' } })
    expect(filterQueue([lost, freshUnassigned], { ...base, undelivered: true })).toEqual([lost])
  })
})

describe('sortQueue', () => {
  it('puts overdue, then near the deadline on top; solved go last', () => {
    const ok = row({ dueState: 'ok', firstResponseDueAt: iso(-30) })
    const okLater = row({ dueState: 'ok', firstResponseDueAt: iso(-300) })
    const near = row({ dueState: 'near', firstResponseDueAt: iso(-50) })
    const overdue = row({ dueState: 'overdue', firstResponseDueAt: iso(20) })
    const overdueOlder = row({ dueState: 'overdue', firstResponseDueAt: iso(90) })
    const met = row({ status: 'answered', dueState: 'met', firstResponseDueAt: iso(200) })
    const solved = row({ status: 'solved', dueState: 'ok', firstResponseDueAt: iso(-1) })
    expect(sortQueue([solved, okLater, met, ok, near, overdue, overdueOlder])).toEqual([
      overdueOlder,
      overdue,
      near,
      ok,
      okLater,
      met,
      solved,
    ])
  })

  it('does not mutate its input', () => {
    const a = row({ dueState: 'ok' })
    const b = row({ dueState: 'overdue' })
    const input = [a, b]
    sortQueue(input)
    expect(input).toEqual([a, b])
  })
})

describe('queueCounters', () => {
  it('counts new, in progress, waiting; near and overdue are those of the tickets in progress', () => {
    const items = [
      row({ status: 'new' }),
      row({ status: 'new', dueState: 'overdue' }),
      row({ status: 'in_progress', dueState: 'near' }),
      row({ status: 'in_progress', dueState: 'overdue' }),
      row({ status: 'in_progress' }),
      row({ status: 'answered', dueState: 'met', firstRespondedAt: iso(3) }),
      row({ status: 'solved', dueState: 'met', firstRespondedAt: iso(3) }),
    ]
    const c = queueCounters(items, NOW)
    expect(c.new).toBe(2)
    expect(c.inProgress).toBe(3)
    expect(c.waiting).toBe(1)
    expect(c.near).toBe(1)
    expect(c.overdue).toBe(1)
  })

  it('median first response over the last 7 days, in minutes', () => {
    const responded = (createdMinAgo: number, respondedMinAgo: number) =>
      row({
        status: 'answered',
        dueState: 'met',
        createdAt: iso(createdMinAgo),
        firstRespondedAt: iso(respondedMinAgo),
      })
    const day = 24 * 60
    const items = [
      responded(200, 100), // 100 мин
      responded(300, 200), // 100 мин
      responded(1000, 880), // 120 мин
      responded(8 * day, 8 * day - 600), // ответ 8 дней назад: не входит
    ]
    expect(queueCounters(items, NOW).medianFirstResponseMinutes).toBe(100)
  })

  it('median of an even count is the mean of the middle pair; none is null', () => {
    const r = (a: number, b: number) =>
      row({ status: 'answered', createdAt: iso(a), firstRespondedAt: iso(b) })
    expect(queueCounters([r(100, 80), r(100, 40)], NOW).medianFirstResponseMinutes).toBe(40)
    expect(queueCounters([row()], NOW).medianFirstResponseMinutes).toBeNull()
  })
})

describe('text helpers', () => {
  it('waitText: minutes, hours, days', () => {
    expect(waitText(iso(25), NOW)).toBe('25 мин')
    expect(waitText(iso(0), NOW)).toBe('1 мин')
    expect(waitText(iso(60), NOW)).toBe('1 ч')
    expect(waitText(iso(5 * 60 + 40), NOW)).toBe('5 ч')
    expect(waitText(iso(26 * 60), NOW)).toBe('1 д')
  })

  it('durationText: hours with minutes', () => {
    expect(durationText(100)).toBe('1 ч 40 мин')
    expect(durationText(45)).toBe('45 мин')
    expect(durationText(120)).toBe('2 ч')
    expect(durationText(24 * 60 * 2)).toBe('2 д')
  })

  it('dueInfo names every due state with a tone', () => {
    expect(dueInfo('ok')).toMatchObject({ label: 'в срок', tone: 'ok' })
    expect(dueInfo('near')).toMatchObject({ label: 'осталось 1 ч', tone: 'warn' })
    expect(dueInfo('overdue')).toMatchObject({ label: 'просрочено', tone: 'danger' })
    expect(dueInfo('met')).toMatchObject({ tone: 'muted' })
    expect(dueInfo('missed')).toMatchObject({ tone: 'muted' })
  })

  it('roleLabel and channelLabel cover every value', () => {
    expect(roleLabel('player')).toBe('игрок')
    expect(roleLabel('coach')).toBe('тренер')
    expect(roleLabel('owner')).toBe('организатор')
    expect(roleLabel('organizer')).toBe('организатор')
    expect(roleLabel('visitor')).toBe('посетитель')
    expect(channelLabel('mini_app')).toBe('Mini App')
    expect(channelLabel('cabinet')).toBe('Кабинет')
    expect(channelLabel('bot')).toBe('Бот')
    expect(channelLabel('help_site')).toBe('help.volleytime.by')
  })
})

describe('карточка обращения (29.3.3, R-13)', () => {
  it('ticketHref points to the card in Root Admin', () => {
    expect(ticketHref(42)).toBe('/root/support/42')
  })

  it('STATUS_OPTIONS lists every status with the reference labels', () => {
    expect(STATUS_OPTIONS.map((o) => o.value)).toEqual(['new', 'in_progress', 'answered', 'solved'])
    expect(STATUS_OPTIONS.find((o) => o.value === 'answered')?.label).toBe('ждём пользователя')
  })

  it('messageTime shows Minsk time regardless of the runner time zone', () => {
    expect(messageTime('2026-12-01T21:14:00.000Z')).toBe('2 дек., 00:14')
    expect(messageTime('2026-12-01T09:05:00.000Z')).toBe('1 дек., 12:05')
  })

  describe('pastTickets', () => {
    const current = row({ author: { id: 50, name: 'А', email: null, telegramUsername: null } })
    const sameOld = row({
      author: { id: 50, name: 'А', email: null, telegramUsername: null },
      createdAt: iso(5000),
    })
    const sameNew = row({
      author: { id: 50, name: 'А', email: null, telegramUsername: null },
      createdAt: iso(3000),
    })
    const other = row({ author: { id: 51, name: 'Б', email: null, telegramUsername: null } })

    it('keeps the same author, drops the ticket itself, newest first', () => {
      expect(pastTickets([sameOld, other, current, sameNew], current).map((t) => t.id)).toEqual([
        sameNew.id,
        sameOld.id,
      ])
    })

    it('limits the list', () => {
      const many = Array.from({ length: 8 }, (_, i) =>
        row({
          author: { id: 50, name: 'А', email: null, telegramUsername: null },
          createdAt: iso(100 + i),
        }),
      )
      expect(pastTickets(many, current, 5)).toHaveLength(5)
    })

    it('a visitor without login has no history to match', () => {
      const guest = row({
        author: { id: null, name: 'Лена', email: 'l@x.test', telegramUsername: null },
      })
      const guest2 = row({
        author: { id: null, name: 'Лена', email: 'l@x.test', telegramUsername: null },
      })
      expect(pastTickets([guest, guest2], guest)).toEqual([])
    })
  })

  it('ticketFailureMessage maps API codes to a clear Russian text', () => {
    expect(ticketFailureMessage('support.ticket_solved')).toContain('решено')
    expect(ticketFailureMessage('support.assignee_invalid')).toContain('исполнител')
    expect(ticketFailureMessage('support.ticket_not_found')).toContain('не найдено')
    expect(ticketFailureMessage('validation_failed')).toContain('текст')
    expect(ticketFailureMessage('whatever')).toContain('Не удалось')
    expect(ticketFailureMessage(null)).toContain('Не удалось')
  })
})
