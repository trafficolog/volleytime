import { describe, expect, it } from 'vitest'

import { LEDGER_SOURCE_LABELS } from './labels'
import {
  claimedAtLabel,
  CLAIM_METHOD_LABELS,
  claimSubtitle,
  paymentPurpose,
  shortPlayerName,
} from './payment-claim'

describe('payment claim helpers (30.2.2)', () => {
  it('short player name: first name and the initial of the last name', () => {
    expect(shortPlayerName('Артём Кузнецов')).toBe('Артём К.')
    expect(shortPlayerName('  Анна  ')).toBe('Анна')
    expect(shortPlayerName(null)).toBe('')
  })

  it('payment purpose: event title, day in the group time zone, short name', () => {
    // 28 мая 22:30 UTC — в Минске уже 29 мая 01:30
    expect(
      paymentPurpose(
        { title: 'Основа', startsAt: '2026-05-28T16:00:00Z' },
        'Europe/Minsk',
        'Артём Кузнецов',
      ),
    ).toBe('Основа 28 мая · Артём К.')
    expect(
      paymentPurpose({ title: 'Основа', startsAt: '2026-05-28T22:30:00Z' }, 'Europe/Minsk', null),
    ).toBe('Основа 29 мая')
  })

  it('claimed-at label: today or the date, in the group time zone', () => {
    const now = new Date('2026-05-28T17:00:00Z')
    expect(claimedAtLabel('2026-05-28T16:24:00Z', 'Europe/Minsk', now)).toBe('сегодня в 19:24')
    expect(claimedAtLabel('2026-05-26T16:24:00Z', 'Europe/Minsk', now)).toMatch(
      /^вт, 26 мая в 19:24$/,
    )
  })

  it('labels: claim methods and cashbox sources are in Russian', () => {
    expect(CLAIM_METHOD_LABELS.transfer).toBe('Перевёл на карту')
    expect(CLAIM_METHOD_LABELS.cash).toBe('Отдам наличными на игре')
    expect(LEDGER_SOURCE_LABELS).toEqual({
      confirmation: 'Подтверждение',
      at_venue: 'На зале',
      manual: 'Вручную',
      system: 'Система',
      refund: 'Возврат',
    })
  })

  it('claim subtitle for the organizer: who said what', () => {
    expect(claimSubtitle('transfer')).toBe('говорит, что перевёл')
    expect(claimSubtitle('cash')).toBe('отдаст наличными на игре')
  })
})
