import { describe, expect, it } from 'vitest'

import {
  coachMoneyHint,
  coachTabItems,
  coachToday,
  isPlayModeRequest,
  modeBarLabel,
  modeHome,
  modeOptions,
  resolveMode,
  shortName,
  workingMode,
  type CoachEvent,
  type MyMembership,
} from './member-mode'

const membership = (over: Partial<MyMembership> = {}): MyMembership => ({
  organizationId: 7,
  organizationName: 'VolleyTime Минск',
  role: 'owner',
  roles: ['owner', 'player'],
  canAcceptPayment: false,
  modes: ['play', 'manage'],
  lastMode: null,
  ...over,
})
const coach = membership({
  role: 'coach',
  roles: ['coach', 'player'],
  modes: ['play', 'coach'],
})
const player = membership({ role: 'player', roles: ['player'], modes: ['play'] })

/** Task 30.1.3 (M-25): режимы «Играю · Управляю · Веду» и экраны тренера. */
describe('member mode (30.1.3)', () => {
  it('opens the working mode on the first entry, then the remembered one', () => {
    expect(workingMode(['play', 'manage'])).toBe('manage')
    expect(workingMode(['play', 'coach'])).toBe('coach')
    expect(workingMode(['play'])).toBe('play')
    expect(resolveMode(membership(), {})).toBe('manage')
    expect(resolveMode(coach, {})).toBe('coach')
    expect(resolveMode(player, {})).toBe('play')
    expect(resolveMode(membership({ lastMode: 'play' }), {})).toBe('play')
    // выбор в этой сессии важнее сохранённого
    expect(resolveMode(membership({ lastMode: 'play' }), { session: 'manage' })).toBe('manage')
    expect(resolveMode(null, {})).toBe('play')
  })

  it('a bot link to an event opens play mode even if the last mode differs', () => {
    expect(resolveMode(membership({ lastMode: 'manage' }), { requested: 'play' })).toBe('play')
    expect(resolveMode(coach, { session: 'coach', requested: 'play' })).toBe('play')
  })

  it('falls back to the working mode when the stored one is not in this group', () => {
    // смена группы: «Веду» из другой группы в группе организатора не действует
    expect(resolveMode(membership(), { session: 'coach' })).toBe('manage')
    expect(resolveMode(coach, { requested: 'manage', session: 'manage' })).toBe('coach')
    expect(resolveMode(player, { session: 'manage' })).toBe('play')
  })

  it('shows the switch only to roles with more than one mode', () => {
    expect(modeOptions(player)).toEqual([])
    expect(modeOptions(membership())).toEqual([
      { value: 'play', label: 'Играю' },
      { value: 'manage', label: 'Управляю' },
    ])
    expect(modeOptions(coach)).toEqual([
      { value: 'play', label: 'Играю' },
      { value: 'coach', label: 'Веду' },
    ])
    expect(modeBarLabel(membership())).toBe('VolleyTime Минск · владелец')
    expect(modeBarLabel(membership({ role: 'organizer' }))).toBe('VolleyTime Минск · организатор')
    expect(modeBarLabel(coach)).toBe('VolleyTime Минск · тренер')
  })

  it('routes modes to their home and keeps the group', () => {
    expect(modeHome('/m/orgs/7', 'play')).toBe('/m/orgs/7')
    expect(modeHome('/m/orgs/7', 'manage')).toBe('/m/orgs/7')
    expect(modeHome('/m/orgs/7', 'coach')).toBe('/m/orgs/7/coach')
    expect(coachTabItems('/m/orgs/7', '/m/orgs/7/events/5/roster').map((t) => t.label)).toEqual([
      'Сегодня',
      'Состав',
      'Расписание',
    ])
    expect(coachTabItems('/m/orgs/7', null)[1]).toMatchObject({ to: '/m/orgs/7/coach/roster' })
  })

  it('marks only requests of the group in play mode', () => {
    const modes = { '7': 'play', '8': 'manage' } as const
    expect(isPlayModeRequest('/api/organizations/7', modes)).toBe(true)
    expect(isPlayModeRequest('/api/organizations/7/events?filter=upcoming', modes)).toBe(true)
    expect(isPlayModeRequest('/api/organizations/8/events', modes)).toBe(false)
    expect(isPlayModeRequest('/api/organizations/77/events', modes)).toBe(false)
    expect(isPlayModeRequest('/api/me/memberships', modes)).toBe(false)
  })

  it('money hint depends on the coach payment flag and has no sums', () => {
    expect(coachMoneyHint(false, 'Иван П.')).toBe(
      'Оплату и кассу ведёт организатор Иван П. Вам видны состав и посещаемость.',
    )
    expect(coachMoneyHint(true, 'Иван П.')).toBe(
      'Иван П. разрешил вам принимать оплату на зале. Каждая подтверждённая оплата попадёт в кассу группы с вашим именем.',
    )
    expect(coachMoneyHint(false, null)).toBe(
      'Оплату и кассу ведёт организатор. Вам видны состав и посещаемость.',
    )
    expect(coachMoneyHint(true, null)).toMatch(/^Организатор разрешил вам принимать оплату/)
    expect(shortName('Иван Петров')).toBe('Иван П.')
    expect(shortName('Иван')).toBe('Иван')
    expect(shortName('  ')).toBeNull()
  })

  it('builds the coach day: nearest training, start in minutes and the week', () => {
    const now = new Date('2026-05-28T16:44:00Z') // 19:44 в Минске
    const ev = (id: number, startsAt: string, endsAt: string): CoachEvent => ({
      id,
      organizationId: 7,
      title: `E${id}`,
      startsAt,
      endsAt,
      status: 'published',
      capacity: 14,
      taken: 12,
      locationText: null,
      venue: { name: 'Школа №24', address: null },
    })
    const day = coachToday(
      [
        ev(1, '2026-05-28T17:00:00Z', '2026-05-28T19:00:00Z'),
        ev(2, '2026-05-30T16:30:00Z', '2026-05-30T19:00:00Z'),
        ev(3, '2026-06-03T17:00:00Z', '2026-06-03T19:00:00Z'),
        ev(4, '2026-06-20T17:00:00Z', '2026-06-20T19:00:00Z'),
      ],
      now,
      'Europe/Minsk',
    )
    expect(day.next?.id).toBe(1)
    expect(day.todayCount).toBe(1)
    expect(day.startLabel).toBe('Вы тренер · начало через 16 мин')
    expect(day.week.map((e) => e.id)).toEqual([2, 3])
    const running = coachToday(
      [ev(1, '2026-05-28T16:00:00Z', '2026-05-28T18:00:00Z')],
      now,
      'Europe/Minsk',
    )
    expect(running.startLabel).toBe('Вы тренер · идёт сейчас')
    const later = coachToday(
      [ev(2, '2026-05-30T16:30:00Z', '2026-05-30T19:00:00Z')],
      now,
      'Europe/Minsk',
    )
    expect(later.todayCount).toBe(0)
    expect(later.startLabel).toMatch(/^Вы тренер · сб, 30 мая/)
    expect(coachToday([], now, 'Europe/Minsk').next).toBeNull()
  })
})
