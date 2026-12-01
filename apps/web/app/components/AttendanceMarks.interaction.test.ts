// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AttendanceMarks from './AttendanceMarks.vue'

const START = '2026-11-20T17:00:00.000Z'
const HOUR = 3600_000
const at = (h: number) => new Date(new Date(START).getTime() + h * HOUR)

const user = (id: number, name: string) => ({ id, name, telegramUsername: null, image: null })
const row = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  status: 'confirmed',
  markable: true,
  seats: 1,
  attendance: { seats: null, source: null, markedAt: null },
  user: user(id * 10, name),
  ...over,
})

let failure: { code: string; bookingId?: number } | null = null
const apiFetch = vi.fn(async (url: string, options?: { method?: string; body?: unknown }) => {
  if (options?.method === 'PATCH') {
    if (failure) throw Object.assign(new Error('boom'), { data: { data: { ...failure } } })
    return { saved: 1, bookings: [] }
  }
  if (url.endsWith('/members'))
    return {
      members: [
        { user: user(10, 'Артём') },
        { user: user(20, 'Никита') },
        { user: user(90, 'Лера') },
        { user: user(91, 'Игорь') },
      ],
    }
  throw new Error(`Unexpected ${url}`)
})
vi.stubGlobal('$fetch', apiFetch)
vi.stubGlobal('apiErrorMessage', (_e: unknown, fallback: string) => fallback)
vi.stubGlobal('apiErrorCode', (e: { data?: { data?: { code?: string } } }) => e?.data?.data?.code)

function mountMarks(
  over: Record<string, unknown> = {},
  rows: ReturnType<typeof row>[] = [row(1, 'Артём'), row(2, 'Никита')],
) {
  return mount(AttendanceMarks, {
    props: {
      orgId: 7,
      eventId: 71,
      startsAt: START,
      eventStatus: 'published',
      rows,
      manager: true,
      tz: 'Europe/Minsk',
      ...over,
    },
    global: {
      stubs: {
        VtIcon: { props: ['name'], template: '<i :data-icon="name" />' },
        VtAvatar: { template: '<span />' },
        VtChip: { template: '<span><slot /></span>' },
      },
    },
    attachTo: document.body,
  })
}
const btn = (w: ReturnType<typeof mountMarks>, label: string) =>
  w.get(`button[aria-label="${label}"]`)
const save = (w: ReturnType<typeof mountMarks>) =>
  w.findAll('button').find((b) => b.text().startsWith('Сохранить'))!
const patches = () => apiFetch.mock.calls.filter(([, o]) => o?.method === 'PATCH')
const textBtn = (w: ReturnType<typeof mountMarks>, text: string) =>
  w.findAll('button').find((b) => b.text().includes(text))!

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at(1))
  failure = null
  apiFetch.mockClear()
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('AttendanceMarks', () => {
  it('shows three buttons per booking and counters; marks save in one PATCH', async () => {
    const w = mountMarks()
    expect(w.text()).toContain('Отметка открыта до')
    expect(w.findAll('.attendance__row')[0]!.findAll('button')).toHaveLength(3)
    await btn(w, 'Опоздал: Артём').trigger('click')
    await btn(w, 'Не пришёл: Никита').trigger('click')
    expect(btn(w, 'Опоздал: Артём').attributes('aria-pressed')).toBe('true')
    const counters = w.findAll('.attendance__counts .vt-mono').map((e) => e.text())
    expect(counters).toEqual(['1', '1', '0'])
    expect(save(w).text()).toContain('1 / 2')
    await save(w).trigger('click')
    await flushPromises()
    expect(patches()).toHaveLength(1)
    expect(patches()[0]![0]).toBe('/api/organizations/7/events/71/attendance')
    expect(patches()[0]![1]!.body).toEqual({
      marks: [
        { bookingId: 1, status: 'late' },
        { bookingId: 2, status: 'no_show' },
      ],
    })
    expect(w.text()).toContain('Посещаемость сохранена')
    expect(w.emitted('saved')).toHaveLength(1)
  })

  it('restores saved marks, keeps re-marking possible and sends only the change', async () => {
    const w = mountMarks({}, [
      row(1, 'Артём', {
        status: 'attended',
        attendance: { seats: ['late'], source: 'manual', markedAt: START },
      }),
      row(2, 'Никита', {
        status: 'no_show',
        attendance: { seats: null, source: 'auto', markedAt: START },
      }),
    ])
    expect(btn(w, 'Опоздал: Артём').attributes('aria-pressed')).toBe('true')
    expect(btn(w, 'Не пришёл: Никита').attributes('aria-pressed')).toBe('true')
    expect(w.text()).toContain('отмечено автоматически')
    expect(save(w).attributes('disabled')).toBeDefined()
    await btn(w, 'Пришёл: Никита').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(patches()[0]![1]!.body).toEqual({ marks: [{ bookingId: 2, status: 'attended' }] })
  })

  it('pressing the lit button clears the mark', async () => {
    const w = mountMarks()
    await btn(w, 'Пришёл: Артём').trigger('click')
    await btn(w, 'Пришёл: Артём').trigger('click')
    expect(btn(w, 'Пришёл: Артём').attributes('aria-pressed')).toBe('false')
    expect(save(w).attributes('disabled')).toBeDefined()
  })

  it('is closed before the start: explains when it opens and blocks everything', () => {
    vi.setSystemTime(at(-2))
    const w = mountMarks()
    expect(w.text()).toContain('Отметка откроется с начала события — в 20:00')
    expect(btn(w, 'Пришёл: Артём').attributes('disabled')).toBeDefined()
    expect(save(w).attributes('disabled')).toBeDefined()
    expect(w.text()).not.toContain('Пришёл без записи')
  })

  it('after +24 h a coach is closed out, a manager can still mark', () => {
    vi.setSystemTime(at(30))
    const coach = mountMarks({ manager: false })
    expect(coach.text()).toContain('Окно отметки закрыто')
    expect(coach.find('button[aria-label="Пришёл: Артём"]').exists()).toBe(false)
    expect(coach.find('.attendance__static').exists()).toBe(true)
    const manager = mountMarks({ manager: true })
    expect(manager.text()).toContain('только организатор')
    expect(btn(manager, 'Пришёл: Артём').attributes('disabled')).toBeUndefined()
  })

  it.each(['cancelled', 'draft'])('does not mark a %s event', (eventStatus) => {
    const w = mountMarks({ eventStatus })
    expect(w.text()).toContain('посещаемость не отмечается')
    expect(btn(w, 'Пришёл: Артём').attributes('disabled')).toBeDefined()
  })

  it('marks a multi-seat booking per seat and sends per-seat marks', async () => {
    const w = mountMarks({}, [row(1, 'Маша', { seats: 2 })])
    await textBtn(w, 'Отметить по местам').trigger('click')
    await btn(w, 'Место 1, Пришёл: Маша').trigger('click')
    await btn(w, 'Место 2, Не пришёл: Маша').trigger('click')
    expect(w.text()).toContain('Места отмечены по-разному')
    await save(w).trigger('click')
    await flushPromises()
    expect(patches()[0]![1]!.body).toEqual({
      marks: [{ bookingId: 1, seats: ['attended', 'no_show'] }],
    })
  })

  it('refuses a partly marked booking: asks to mark every seat, sends nothing', async () => {
    const w = mountMarks({}, [row(1, 'Маша', { seats: 2 })])
    await textBtn(w, 'Отметить по местам').trigger('click')
    await btn(w, 'Место 1, Пришёл: Маша').trigger('click')
    expect(w.text()).toContain('Отметьте все места')
    expect(save(w).attributes('disabled')).toBeDefined()
    expect(patches()).toHaveLength(0)
  })

  it('adds a player without a booking from active members only and saves it as a walk-in', async () => {
    const w = mountMarks()
    await textBtn(w, 'Пришёл без записи').trigger('click')
    await flushPromises()
    const names = w.findAll('.attendance__walkin li').map((li) => li.text())
    // записанные Артём и Никита в списке не предлагаются
    expect(names).toEqual(['Лера', 'Игорь'])
    await w.get('.attendance__walkin input').setValue('ле')
    expect(w.findAll('.attendance__walkin li').map((li) => li.text())).toEqual(['Лера'])
    await w.get('.attendance__walkin li button').trigger('click')
    expect(w.text()).toContain('без записи · запись появится после сохранения')
    await btn(w, 'Опоздал: Лера').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(patches()[0]![1]!.body).toEqual({ walkIns: [{ userId: 90, status: 'late' }] })
  })

  it('walk-in can be removed before saving', async () => {
    const w = mountMarks()
    await textBtn(w, 'Пришёл без записи').trigger('click')
    await flushPromises()
    await w.get('.attendance__walkin li button').trigger('click')
    await btn(w, 'Убрать: Лера').trigger('click')
    expect(w.find('.attendance__row--walkin').exists()).toBe(false)
    expect(save(w).attributes('disabled')).toBeDefined()
  })

  it('maps server refusals to clear messages and keeps the draft', async () => {
    const w = mountMarks()
    await btn(w, 'Пришёл: Артём').trigger('click')
    failure = { code: 'booking.attendance_window_closed' }
    await save(w).trigger('click')
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('Окно отметки закрыто')
    expect(btn(w, 'Пришёл: Артём').attributes('aria-pressed')).toBe('true')
    failure = { code: 'booking.attendance_too_early' }
    await save(w).trigger('click')
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('откроется с начала события')
  })

  it('does not mark a booking that is not markable (manager view) and says why', () => {
    const w = mountMarks({}, [
      row(1, 'Артём'),
      row(2, 'Никита', { status: 'pending_payment', markable: false }),
    ])
    expect(w.find('button[aria-label="Пришёл: Никита"]').exists()).toBe(false)
    expect(w.text()).toContain('Пока нельзя отметить: Никита')
    // причина — нейтральная подсказка, без слов об оплате
    expect(w.get('.attendance__unmarkable').text()).toContain('запись ещё не подтверждена')
    expect(w.get('.attendance__unmarkable').text()).not.toMatch(/оплат/i)
  })

  it('trusts `markable`, not the status: a coach sees an unpaid booking as confirmed', async () => {
    const w = mountMarks({ manager: false }, [
      row(1, 'Артём'),
      row(2, 'Никита', { status: 'confirmed', markable: false }),
    ])
    expect(w.find('button[aria-label="Пришёл: Никита"]').exists()).toBe(false)
    const note = w.get('.attendance__unmarkable')
    expect(note.text()).toContain('Никита')
    expect(note.text()).toContain('Пока нельзя отметить')
    // тренеру ничего об оплате
    expect(w.text()).not.toMatch(/оплат/i)
    await btn(w, 'Пришёл: Артём').trigger('click')
    await save(w).trigger('click')
    await flushPromises()
    expect(patches()[0]![1]!.body).toEqual({ marks: [{ bookingId: 1, status: 'attended' }] })
  })

  it('does not count unmarkable bookings in the counters', () => {
    const w = mountMarks({}, [row(1, 'Артём'), row(2, 'Никита', { markable: false })])
    expect(w.findAll('.attendance__counts .vt-mono').map((e) => e.text())).toEqual(['0', '0', '1'])
  })

  it('highlights the booking the server rejected (422 with bookingId) and keeps the draft', async () => {
    const w = mountMarks()
    await btn(w, 'Пришёл: Артём').trigger('click')
    await btn(w, 'Пришёл: Никита').trigger('click')
    failure = { code: 'booking.event_not_bookable', bookingId: 2 }
    await save(w).trigger('click')
    await flushPromises()
    const rows = w.findAll('.attendance__row')
    expect(rows[0]!.classes()).not.toContain('attendance__row--rejected')
    expect(rows[1]!.classes()).toContain('attendance__row--rejected')
    expect(rows[1]!.text()).toContain('Эту запись сейчас нельзя отметить')
    expect(btn(w, 'Пришёл: Артём').attributes('aria-pressed')).toBe('true')
    // сообщение сверху без слов об оплате
    expect(w.get('p[role="alert"]').text()).not.toMatch(/оплат/i)
  })

  it('explains in the walk-in panel that a waitlisted player turns into an attendance', async () => {
    const w = mountMarks()
    await textBtn(w, 'Пришёл без записи').trigger('click')
    await flushPromises()
    expect(w.get('.attendance__walkin').text()).toContain(
      'Если игрок в листе ожидания, его запись станет посещением',
    )
  })

  it('keeps every mark button at least 44x44 (per-seat ones included)', () => {
    const src = readFileSync(join(__dirname, 'AttendanceMarks.vue'), 'utf8')
    expect(src).not.toMatch(/min-(width|height):\s*36px/)
  })

  it('closed window for a coach: static marks with a hint, no save button, no disabled buttons', () => {
    vi.setSystemTime(at(30))
    const w = mountMarks({ manager: false }, [
      row(1, 'Артём', {
        status: 'attended',
        attendance: { seats: ['late'], source: 'manual', markedAt: START },
      }),
      row(2, 'Никита'),
    ])
    expect(w.text()).toContain('Окно отметки закрыто')
    expect(save(w)).toBeUndefined()
    expect(w.findAll('.attendance__btn')).toHaveLength(0)
    const rows = w.findAll('.attendance__row')
    expect(rows[0]!.get('.attendance__static').text()).toContain('Опоздал')
    expect(rows[1]!.get('.attendance__static').text()).toContain('Не отмечен')
  })

  it('other states keep the buttons and the save button (early, manager after +24 h)', () => {
    vi.setSystemTime(at(-2))
    const early = mountMarks()
    expect(early.findAll('.attendance__btn').length).toBeGreaterThan(0)
    expect(save(early)).toBeDefined()
    vi.setSystemTime(at(30))
    const manager = mountMarks({ manager: true })
    expect(manager.find('.attendance__static').exists()).toBe(false)
    expect(save(manager)).toBeDefined()
  })

  it('after a stale-roster 422 offers «Обновить состав»: asks the parent to reload, clears the error', async () => {
    const w = mountMarks()
    await btn(w, 'Пришёл: Артём').trigger('click')
    failure = { code: 'booking.event_not_bookable', bookingId: 2 }
    await save(w).trigger('click')
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('Обновите состав')
    await textBtn(w, 'Обновить состав').trigger('click')
    expect(w.emitted('refresh')).toHaveLength(1)
    expect(w.find('[role="alert"]').exists()).toBe(false)
  })

  it('does not offer the refresh for errors a reload cannot fix', async () => {
    const w = mountMarks()
    await btn(w, 'Пришёл: Артём').trigger('click')
    failure = { code: 'booking.attendance_window_closed' }
    await save(w).trigger('click')
    await flushPromises()
    expect(w.findAll('button').some((b) => b.text().includes('Обновить состав'))).toBe(false)
  })

  it('sticky save panel reaches the dock: the backing runs down to the floating tab bar', () => {
    const src = readFileSync(join(__dirname, 'AttendanceMarks.vue'), 'utf8')
    const block = /\.attendance__save \{([^}]*)\}/.exec(src)![1]!
    // низ панели = верх дока: высота дока + его отступ 14px + safe-area, без зазора 28px
    expect(block).toMatch(
      /bottom:\s*calc\(var\(--player-dock-height, 58px\) \+ 14px \+ var\(--vt-safe-bottom/,
    )
    expect(block).not.toMatch(/\+ 28px/)
    expect(block).toMatch(/border-top:/)
    expect(block).toMatch(/background:\s*var\(--vt-paper\)/)
  })
})

describe('AttendanceMarks: «Состав сегодня» (30.2.3, M-26)', () => {
  const levels = [
    { code: 'v2', title: 'В2', description: '', sortOrder: 2 },
    { code: 'v3', title: 'В3', description: '', sortOrder: 3 },
  ]
  const money = {
    pendingPaymentIds: [] as number[],
    paidSeats: 0,
    paymentClaim: null as unknown,
    method: 'cash',
  }
  const claim = { method: 'transfer', claimedAt: START, amount: 1500, currency: 'BYN' }
  const rows = () => [
    row(1, 'Артём', {
      ...money,
      level: 'v3',
      position: 'setter',
      pendingPaymentIds: [5],
      paymentClaim: claim,
      status: 'pending_payment',
      markable: false,
    }),
    row(2, 'Никита', { ...money, level: 'v2', position: 'libero', paidSeats: 1 }),
    row(3, 'Лера', { ...money, level: null, position: 'libero', pendingPaymentIds: [6] }),
  ]
  const counterLabels = (w: ReturnType<typeof mountMarks>) =>
    w.findAll('.attendance__counts .vt-cap').map((e) => e.text())

  it('without money: three counters, no payment line, no amounts', () => {
    const w = mountMarks({ levels }, rows())
    expect(counterLabels(w)).toEqual(['пришли', 'не пришли', 'не отмечены'])
    expect(w.find('[data-testid="pay-line"]').exists()).toBe(false)
    expect(w.text()).not.toMatch(/BYN|к оплате|оплачено|не оплачено/)
  })

  it('with money: fourth counter «к оплате» counts unpaid and claimed bookings', () => {
    const w = mountMarks({ levels, money: true }, rows())
    expect(counterLabels(w)).toEqual(['пришли', 'не пришли', 'не отмечены', 'к оплате'])
    expect(w.findAll('.attendance__counts .vt-mono')[3]!.text()).toBe('2')
  })

  it('with money: claim line shows «говорит, что перевёл», amount and «Подтвердить»; unpaid shows «Принять»', async () => {
    const w = mountMarks({ levels, money: true }, rows())
    // сначала отмечаемые строки (Лера — не оплачено), затем ждущие подтверждения (Артём — заявление)
    const lines = w.findAll('[data-testid="pay-line"]')
    expect(lines).toHaveLength(2)
    expect(lines[0]!.text()).toContain('не оплачено')
    expect(lines[0]!.get('button').text()).toBe('Принять')
    expect(lines[1]!.text()).toContain('говорит, что перевёл')
    expect(lines[1]!.text()).toContain('15,00')
    expect(lines[1]!.text()).toContain('BYN')
    await lines[1]!.get('button').trigger('click')
    expect(w.emitted('pay')![0]![0]).toMatchObject({ id: 1 })
  })

  it('shows the level in the row subline and «оплачено» only with money', () => {
    const w = mountMarks({ levels, money: true }, rows())
    // Артём ждёт подтверждения оплаты и не отмечается: его строка отдельно, с «Подтвердить»
    const paid = w.findAll('.attendance__row')[0]!
    expect(paid.text()).toContain('Никита')
    expect(paid.text()).toContain('В2')
    expect(paid.text()).toContain('оплачено')
    const waiting = w.get('.attendance__waiting-row')
    expect(waiting.text()).toContain('Артём')
    expect(waiting.text()).toContain('В3')
    const plain = mountMarks({ levels }, rows())
    expect(plain.findAll('.attendance__row')[0]!.text()).toContain('В2')
    expect(plain.findAll('.attendance__row')[0]!.text()).not.toContain('оплачено')
  })

  it('shows position chips with counts for the roster', () => {
    const w = mountMarks({ levels }, rows())
    const chips = w.findAll('[data-testid="position-chip"]').map((c) => c.text())
    expect(chips).toEqual(['связ. 1', 'либеро 2'])
  })

  it('shows the legend of the three marks above the rows, not in the read-only view', () => {
    const w = mountMarks({ levels }, rows())
    expect(w.get('.attendance__legend').text()).toBe('пришёл опоздал не пришёл')
    vi.setSystemTime(at(30))
    const closed = mountMarks({ levels, manager: false }, rows())
    expect(closed.find('.attendance__legend').exists()).toBe(false)
  })

  it('with money the payment lines stay after the marking window closed: money is independent of it', () => {
    vi.setSystemTime(at(30))
    const w = mountMarks({ levels, money: true, manager: false }, rows())
    expect(w.findAll('[data-testid="pay-line"]')).toHaveLength(2)
  })
})
