import { describe, expect, it } from 'vitest'

import type { ActiveClaimView } from './payment-claim'
import {
  levelChipOf,
  organizerToday,
  paymentConfirmLabel,
  paymentLineOf,
  positionCounts,
  toPayCount,
  type MoneyRowFields,
} from './roster-today'

const claim: ActiveClaimView = {
  method: 'transfer',
  claimedAt: '2026-11-20T17:00:00Z',
  amount: 1500,
  currency: 'BYN',
}
// строка тренера без флага: денежных полей нет вовсе
const coachRow: MoneyRowFields = {}

describe('paymentLineOf (30.2.3)', () => {
  it('has no payment line for a coach row without the money fields', () => {
    expect(paymentLineOf(coachRow)).toBeNull()
  })
  it('is unpaid with a pending payment and no claim', () => {
    expect(paymentLineOf({ pendingPaymentIds: [4], paidSeats: 0, paymentClaim: null })).toEqual({
      kind: 'unpaid',
    })
  })
  it('is claimed with a claim: method and amount come from the claim', () => {
    expect(paymentLineOf({ pendingPaymentIds: [4], paidSeats: 0, paymentClaim: claim })).toEqual({
      kind: 'claimed',
      method: 'transfer',
      amount: 1500,
      currency: 'BYN',
    })
  })
  it('is paid when nothing is pending and a seat is paid', () => {
    expect(paymentLineOf({ pendingPaymentIds: [], paidSeats: 1, paymentClaim: null })).toEqual({
      kind: 'paid',
    })
  })
  it('has no line when there is nothing to pay (subscription, free)', () => {
    expect(paymentLineOf({ pendingPaymentIds: [], paidSeats: 0, paymentClaim: null })).toBeNull()
  })
})

describe('toPayCount', () => {
  it('counts bookings that are unpaid or claimed, never coach rows', () => {
    const rows = [
      { pendingPaymentIds: [1], paidSeats: 0, paymentClaim: claim },
      { pendingPaymentIds: [2], paidSeats: 0, paymentClaim: null },
      { pendingPaymentIds: [], paidSeats: 1, paymentClaim: null },
      coachRow,
    ]
    expect(toPayCount(rows)).toBe(2)
    expect(toPayCount([coachRow, coachRow])).toBe(0)
  })
})

describe('paymentConfirmLabel', () => {
  it('names the way the money arrives: transfer vs cash', () => {
    expect(
      paymentConfirmLabel({ kind: 'claimed', method: 'transfer', amount: 1, currency: 'BYN' }),
    ).toBe('Перевод пришёл')
    expect(
      paymentConfirmLabel({ kind: 'claimed', method: 'cash', amount: 1, currency: 'BYN' }),
    ).toBe('Получил наличными')
    expect(paymentConfirmLabel({ kind: 'unpaid' }, 'transfer')).toBe('Перевод пришёл')
    expect(paymentConfirmLabel({ kind: 'unpaid' }, 'cash')).toBe('Получил наличными')
    expect(paymentConfirmLabel({ kind: 'unpaid' }, undefined)).toBe('Получил наличными')
  })
})

describe('positionCounts', () => {
  it('counts players by position in the scale order and skips unset ones', () => {
    const rows = [
      { position: 'libero' },
      { position: 'setter' },
      { position: 'libero' },
      { position: null },
      {},
    ]
    expect(positionCounts(rows)).toEqual([
      { code: 'setter', label: 'связ.', count: 1 },
      { code: 'libero', label: 'либеро', count: 2 },
    ])
  })
})

describe('levelChipOf', () => {
  const levels = [
    { code: 'v3', title: 'В3', description: '', sortOrder: 3 },
    { code: 'v4_plus', title: 'В4+', description: '', sortOrder: 5 },
  ]
  it('takes the title from the directory; null for none or unknown', () => {
    expect(levelChipOf('v4_plus', levels)).toBe('В4+')
    expect(levelChipOf(null, levels)).toBeNull()
    expect(levelChipOf('v1', levels)).toBeNull()
    expect(levelChipOf(undefined, levels)).toBeNull()
  })
})

describe('organizerToday', () => {
  const tz = 'Europe/Minsk'
  const ev = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    title: 'Основа',
    status: 'published',
    startsAt: '2026-11-20T17:00:00.000Z', // 20:00 Минск
    endsAt: '2026-11-20T19:00:00.000Z',
    capacity: 12,
    taken: 9,
    ...over,
  })
  const now = new Date('2026-11-20T10:00:00.000Z') // 13:00 Минск

  it('picks the first live event of the group today and labels it', () => {
    const r = organizerToday([ev(1)], now, tz)
    expect(r?.event.id).toBe(1)
    expect(r?.label).toBe('Сегодня · Основа в 20:00')
  })
  it('keeps an event that has started but not ended (marking time)', () => {
    const during = new Date('2026-11-20T18:00:00.000Z')
    expect(organizerToday([ev(1)], during, tz)?.event.id).toBe(1)
  })
  it('skips drafts, cancelled and finished events and other days', () => {
    const after = new Date('2026-11-20T19:30:00.000Z')
    expect(organizerToday([ev(1, { status: 'draft' })], now, tz)).toBeNull()
    expect(organizerToday([ev(1, { status: 'cancelled' })], now, tz)).toBeNull()
    expect(organizerToday([ev(1)], after, tz)).toBeNull()
    expect(
      organizerToday(
        [ev(1, { startsAt: '2026-11-21T17:00:00.000Z', endsAt: '2026-11-21T19:00:00.000Z' })],
        now,
        tz,
      ),
    ).toBeNull()
  })
  it('uses the group time zone for "today", not UTC', () => {
    // 21:30 UTC 20 ноября = 00:30 Минск 21 ноября: событие 22:00 UTC уже «завтра»
    const lateUtc = new Date('2026-11-20T21:30:00.000Z')
    expect(
      organizerToday(
        [ev(1, { startsAt: '2026-11-20T22:00:00.000Z', endsAt: '2026-11-20T23:30:00.000Z' })],
        lateUtc,
        tz,
      )?.event.id,
    ).toBe(1)
  })
  it('chooses the earliest of several', () => {
    const r = organizerToday(
      [
        ev(2, { startsAt: '2026-11-20T18:00:00.000Z' }),
        ev(1, { startsAt: '2026-11-20T15:00:00.000Z' }),
      ],
      now,
      tz,
    )
    expect(r?.event.id).toBe(1)
  })
})
