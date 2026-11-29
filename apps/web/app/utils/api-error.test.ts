import { describe, expect, it } from 'vitest'

import { apiErrorMessage } from './api-error'

const apiError = (code: string, statusCode = 409) => ({
  statusCode,
  data: { statusMessage: 'English server text', data: { code } },
})

describe('apiErrorMessage: события и серии (20.5.5)', () => {
  it.each([
    ['event.series_date_locked', 'серию'],
    ['series.from_in_past', 'Прошедшие даты'],
    ['event_balance.insufficient', 'баланса событий'],
    ['series.invalid_rule', 'правило повтора'],
    ['series.too_many_dates', '366'],
    ['series.idempotency_conflict', 'ещё раз'],
    ['event.booking_opens_after_close', 'закрывается'],
    ['event.booking_opens_in_past', 'будущем'],
    ['event.booking_already_open', 'уже открыта'],
  ])('%s has a clear Russian message', (code, part) => {
    const message = apiErrorMessage(apiError(code), 'fallback')
    expect(message).toContain(part)
    expect(message).not.toBe('fallback')
  })
})

describe('apiErrorMessage: отмена записи (19.2.2, 20.4.8)', () => {
  it('explains that the group policy forbids self-cancellation', () => {
    const message = apiErrorMessage(apiError('booking.cancellation_not_allowed', 422), 'fallback')
    expect(message).toContain('организатор')
    expect(message).not.toBe('fallback')
  })
})

describe('apiErrorMessage: автозапись на серию (30.3.2)', () => {
  it.each([
    ['series.auto_booking_disabled', 'выключил автозапись'],
    ['series.auto_booking_not_subscribed', 'не подписаны'],
    ['series.auto_booking_closed', 'уже закрыта'],
  ])('%s has a clear Russian message', (code, part) => {
    expect(apiErrorMessage(apiError(code), 'fallback')).toContain(part)
  })
})
