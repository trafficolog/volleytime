import { describe, expect, it } from 'vitest'

import {
  attendanceWindowOf,
  buildAttendancePayload,
  countsOf,
  initialSeats,
  rejectedBookingId,
  setAllSeats,
  setSeat,
  walkInCandidates,
  windowNote,
  type AttendanceRowLike,
  staticMarkOf,
} from './attendance'

const START = new Date('2026-11-20T17:00:00.000Z')
const HOUR = 3600_000
const at = (h: number) => new Date(START.getTime() + h * HOUR)

const row = (over: Partial<AttendanceRowLike> = {}): AttendanceRowLike => ({
  id: 1,
  status: 'confirmed',
  markable: true,
  seats: 1,
  attendance: { seats: null, source: null },
  user: { id: 10, name: 'Артём', telegramUsername: null },
  ...over,
})

describe('attendanceWindowOf', () => {
  it('is early before the start for everyone', () => {
    expect(attendanceWindowOf(START, at(-1), false)).toEqual({ state: 'early', opensAt: START })
    expect(attendanceWindowOf(START, at(-1), true).state).toBe('early')
  })

  it('is open from the start to +24 h, boundary included', () => {
    expect(attendanceWindowOf(START, START, false).state).toBe('open')
    expect(attendanceWindowOf(START, at(24), false)).toEqual({ state: 'open', closesAt: at(24) })
  })

  it('after +24 h: closed for a coach, manager-only for managers', () => {
    expect(attendanceWindowOf(START, at(24.01), false).state).toBe('closed')
    expect(attendanceWindowOf(START, at(24.01), true).state).toBe('manager_only')
  })
})

describe('windowNote', () => {
  const tz = 'Europe/Minsk'
  it('explains each state', () => {
    expect(windowNote(attendanceWindowOf(START, at(-1), false), tz)).toBe(
      'Отметка откроется с начала события — в 20:00',
    )
    expect(windowNote(attendanceWindowOf(START, at(1), false), tz)).toContain('Отметка открыта')
    expect(windowNote(attendanceWindowOf(START, at(30), true), tz)).toContain('только организатор')
    expect(windowNote(attendanceWindowOf(START, at(30), false), tz)).toContain(
      'Окно отметки закрыто',
    )
  })
})

describe('seats drafts', () => {
  it('starts from the saved per-seat marks', () => {
    expect(
      initialSeats(row({ seats: 2, attendance: { seats: ['late', 'no_show'], source: 'manual' } })),
    ).toEqual(['late', 'no_show'])
  })

  it('falls back to the booking status for records marked before per-seat marks', () => {
    expect(initialSeats(row({ seats: 2, status: 'attended' }))).toEqual(['attended', 'attended'])
    expect(initialSeats(row({ status: 'no_show' }))).toEqual(['no_show'])
  })

  it('is unmarked for a plain confirmed booking', () => {
    expect(initialSeats(row({ seats: 2 }))).toEqual([null, null])
  })

  it('whole-booking button sets every seat, a second press clears it', () => {
    expect(setAllSeats([null, 'late'], 'attended')).toEqual(['attended', 'attended'])
    expect(setAllSeats(['attended', 'attended'], 'attended')).toEqual([null, null])
  })

  it('single seat button toggles that seat only', () => {
    expect(setSeat(['attended', 'attended'], 1, 'no_show')).toEqual(['attended', 'no_show'])
    expect(setSeat(['attended', 'no_show'], 1, 'no_show')).toEqual(['attended', null])
  })
})

describe('countsOf', () => {
  it('counts bookings: came (attended or late on any seat), absent, unmarked, partly marked as unmarked', () => {
    expect(
      countsOf([['attended'], ['late', 'no_show'], ['no_show'], [null], ['attended', null]]),
    ).toEqual({ came: 2, absent: 1, unmarked: 2, total: 5 })
  })
})

describe('buildAttendancePayload', () => {
  const rows = [
    row({ id: 1 }),
    row({ id: 2, seats: 2 }),
    row({ id: 3, status: 'attended', attendance: { seats: ['attended'], source: 'manual' } }),
  ]

  it('sends only changed fully marked bookings; equal seats as one status, mixed as per-seat', () => {
    const result = buildAttendancePayload(
      rows,
      { 1: ['late'], 2: ['attended', 'no_show'], 3: ['attended'] },
      [],
    )
    expect(result).toEqual({
      ok: true,
      body: {
        marks: [
          { bookingId: 1, status: 'late' },
          { bookingId: 2, seats: ['attended', 'no_show'] },
        ],
      },
    })
  })

  it('reports partly marked bookings and sends nothing', () => {
    const result = buildAttendancePayload(rows, { 1: ['late'], 2: ['attended', null] }, [])
    expect(result).toEqual({ ok: false, incomplete: [2] })
  })

  it('a booking cleared back to unmarked is not sent', () => {
    expect(buildAttendancePayload(rows, { 1: [null], 2: [null, null] }, [])).toEqual({
      ok: true,
      body: { marks: [] },
    })
  })

  it('adds walk-ins; seats only above one', () => {
    const result = buildAttendancePayload([], {}, [
      { userId: 5, status: 'late', seats: 1 },
      { userId: 6, status: 'attended', seats: 2 },
    ])
    expect(result).toEqual({
      ok: true,
      body: {
        walkIns: [
          { userId: 5, status: 'late' },
          { userId: 6, status: 'attended', seats: 2 },
        ],
      },
    })
  })
})

describe('walkInCandidates', () => {
  const members = [
    { user: { id: 1, name: 'Записан', telegramUsername: null } },
    { user: { id: 2, name: 'Ждёт оплаты', telegramUsername: null } },
    { user: { id: 3, name: 'Отменил', telegramUsername: null } },
    { user: { id: 4, name: 'В очереди', telegramUsername: null } },
    { user: { id: 5, name: 'Свободный', telegramUsername: null } },
    { user: { id: 6, name: 'Уже добавлен', telegramUsername: null } },
  ]
  const bookings = [
    { status: 'confirmed', user: { id: 1 } },
    { status: 'pending_payment', user: { id: 2 } },
    { status: 'cancelled', user: { id: 3 } },
    { status: 'waitlisted', user: { id: 4 } },
  ]

  it('offers members without an active booking: cancelled and waitlisted included', () => {
    expect(walkInCandidates(members, bookings, [6]).map((m) => m.user.id)).toEqual([3, 4, 5])
  })
})

describe('rejectedBookingId', () => {
  it('reads the booking the server named in a 422', () => {
    expect(rejectedBookingId({ data: { data: { code: 'x', bookingId: 7 } } })).toBe(7)
  })
  it('is undefined for other errors', () => {
    expect(rejectedBookingId({ data: { data: { code: 'x' } } })).toBeUndefined()
    expect(rejectedBookingId({ data: { data: { bookingId: 'a' } } })).toBeUndefined()
    expect(rejectedBookingId(null)).toBeUndefined()
  })
})

describe('staticMarkOf', () => {
  it('names one mark, lists mixed seats, says «Не отмечен» for nothing', () => {
    expect(staticMarkOf(['late'])).toEqual({ mark: 'late', text: 'Опоздал' })
    expect(staticMarkOf(['attended', 'attended'])).toEqual({ mark: 'attended', text: 'Пришёл' })
    expect(staticMarkOf([null, null])).toEqual({ mark: null, text: 'Не отмечен' })
    expect(staticMarkOf(['attended', 'no_show'])).toEqual({
      mark: null,
      text: '1: Пришёл · 2: Не пришёл',
    })
  })
})
