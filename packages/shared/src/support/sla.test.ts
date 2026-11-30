import { describe, expect, it } from 'vitest'

import {
  SUPPORT_FIRST_RESPONSE_HOURS,
  addSupportHours,
  formatSupportTicketNumber,
  supportBusinessMinutesBetween,
  supportDueState,
} from './sla'

// Europe/Minsk — UTC+3 без перехода на летнее время; 2026-11-30 — понедельник
const at = (local: string) => new Date(`${local}+03:00`)
const iso = (d: Date) => d.toISOString()

describe('support SLA in business hours (29.1.1, решение владельца 2026-11-30)', () => {
  it('first response is 4 business hours', () => {
    expect(SUPPORT_FIRST_RESPONSE_HOURS).toBe(4)
  })

  it('inside working hours adds wall-clock hours', () => {
    expect(iso(addSupportHours(at('2026-11-30T10:00:00'), 4))).toBe(iso(at('2026-11-30T14:00:00')))
  })

  it('evening ticket carries the rest to the next morning (night does not count)', () => {
    expect(iso(addSupportHours(at('2026-11-30T18:30:00'), 4))).toBe(iso(at('2026-12-01T11:30:00')))
  })

  it('night ticket starts counting at 9:00', () => {
    expect(iso(addSupportHours(at('2026-12-01T23:00:00'), 4))).toBe(iso(at('2026-12-02T13:00:00')))
    expect(iso(addSupportHours(at('2026-12-02T03:15:00'), 4))).toBe(iso(at('2026-12-02T13:00:00')))
  })

  it('exactly at closing time moves to the next working day', () => {
    expect(iso(addSupportHours(at('2026-11-30T20:00:00'), 4))).toBe(iso(at('2026-12-01T13:00:00')))
  })

  it('Friday evening continues on Saturday 10:00–18:00', () => {
    expect(iso(addSupportHours(at('2026-12-04T19:00:00'), 4))).toBe(iso(at('2026-12-05T13:00:00')))
  })

  it('weekend hours are 10–18, Sunday evening rolls to Monday 9:00', () => {
    expect(iso(addSupportHours(at('2026-12-05T08:00:00'), 4))).toBe(iso(at('2026-12-05T14:00:00')))
    expect(iso(addSupportHours(at('2026-12-06T17:00:00'), 4))).toBe(iso(at('2026-12-07T12:00:00')))
    expect(iso(addSupportHours(at('2026-12-06T21:00:00'), 4))).toBe(iso(at('2026-12-07T13:00:00')))
  })

  it('counts business minutes between two moments, zero outside hours', () => {
    expect(
      supportBusinessMinutesBetween(at('2026-11-30T19:30:00'), at('2026-12-01T09:30:00')),
    ).toBe(60)
    expect(
      supportBusinessMinutesBetween(at('2026-11-30T21:00:00'), at('2026-12-01T08:00:00')),
    ).toBe(0)
    expect(
      supportBusinessMinutesBetween(at('2026-12-01T10:00:00'), at('2026-11-30T10:00:00')),
    ).toBe(0)
  })

  it('due state: ok, near (≤ 1 business hour), overdue, met, missed', () => {
    const due = at('2026-12-01T11:30:00')
    const open = { dueAt: due, respondedAt: null }
    expect(supportDueState(open, at('2026-11-30T18:00:00'))).toBe('ok')
    expect(supportDueState(open, at('2026-12-01T10:31:00'))).toBe('near')
    // ночь перед сроком: до срока 2,5 рабочих часа — не «близко»
    expect(supportDueState(open, at('2026-12-01T02:00:00'))).toBe('ok')
    expect(supportDueState(open, at('2026-12-01T11:30:00'))).toBe('overdue')
    expect(
      supportDueState({ dueAt: due, respondedAt: at('2026-12-01T11:00:00') }, at('2026-12-02')),
    ).toBe('met')
    expect(
      supportDueState({ dueAt: due, respondedAt: at('2026-12-01T12:00:00') }, at('2026-12-02')),
    ).toBe('missed')
  })

  it('ticket number is S-NNNN and grows past four digits', () => {
    expect(formatSupportTicketNumber(7)).toBe('S-0007')
    expect(formatSupportTicketNumber(12345)).toBe('S-12345')
  })
})
