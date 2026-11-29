import { describe, expect, it } from 'vitest'

import {
  autoBookingMethodOptions,
  autoBookingPayload,
  autoBookingReasonText,
  autoBookingRow,
  methodLabel,
  parseAutoBookingLimit,
  type AutoBookingDate,
} from './series-auto-booking'

const TZ = 'Europe/Minsk'
const NOW = new Date('2027-05-26T09:00:00Z')

function date(over: Partial<AutoBookingDate> = {}): AutoBookingDate {
  return {
    eventId: 1,
    seriesDate: '2027-05-28',
    startsAt: '2027-05-28T17:00:00Z',
    bookingOpensAt: null,
    eventStatus: 'published',
    state: 'pending',
    bookingId: null,
    bookingStatus: null,
    reason: null,
    limitReached: false,
    manual: false,
    ...over,
  }
}

describe('autoBookingRow: честные статусы дат', () => {
  it('записан автоматически — «Пропустить» до закрытия записи', () => {
    const row = autoBookingRow(
      date({ state: 'booked', bookingId: 7, bookingStatus: 'confirmed' }),
      TZ,
      NOW,
    )
    expect(row.chip).toEqual({ tone: 'grass', text: 'записаны автоматически', dot: true })
    expect(row.action).toBe('skip')
    expect(row.note).toBeNull()
    expect(row.title).toMatch(/28/)
  })

  it('автозапись с ожидающей оплатой: статус записи не теряется', () => {
    const row = autoBookingRow(
      date({ state: 'booked', bookingId: 7, bookingStatus: 'pending_payment' }),
      TZ,
      NOW,
    )
    expect(row.chip.text).toBe('записаны автоматически')
    expect(row.note).toBe('Ждём оплату — подтвердит организатор.')
  })

  it('запись вручную показывается как ручная; «Пропустить» отменит её по обычным правилам', () => {
    const row = autoBookingRow(
      date({ state: 'booked', manual: true, bookingId: 9, bookingStatus: 'confirmed' }),
      TZ,
      NOW,
    )
    expect(row.chip).toEqual({ tone: 'grass', text: 'записаны вручную', dot: true })
    expect(row.action).toBe('skip')
    expect(row.note).toBe('Вы записались сами: пропуск отменит запись по обычным правилам группы.')
  })

  it('ручная запись в листе ожидания не выдаётся за автозапись', () => {
    const row = autoBookingRow(
      date({ state: 'booked', manual: true, bookingId: 9, bookingStatus: 'waitlisted' }),
      TZ,
      NOW,
    )
    expect(row.chip.text).toBe('в листе ожидания')
    expect(row.chip.tone).toBe('amber')
  })

  it('пропущено — нейтральный чип и «Вернуть»', () => {
    const row = autoBookingRow(date({ state: 'skipped' }), TZ, NOW)
    expect(row.chip).toEqual({ tone: 'state', text: 'пропускаете', dot: false })
    expect(row.action).toBe('return')
    expect(row.muted).toBe(true)
  })

  it('не удалось: причина понятным текстом и «Вернуть» для повторной попытки', () => {
    const row = autoBookingRow(
      date({ state: 'failed', reason: 'subscription.not_enough_sessions' }),
      TZ,
      NOW,
    )
    expect(row.chip).toEqual({ tone: 'rose', text: 'не удалось записать', dot: true })
    expect(row.note).toBe('В абонементе не осталось занятий.')
    expect(row.action).toBe('return')
  })

  it('дата ещё не открыта: «ожидает открытия» с временем открытия и «Пропустить»', () => {
    const row = autoBookingRow(date({ bookingOpensAt: '2027-05-27T07:00:00Z' }), TZ, NOW)
    expect(row.chip).toEqual({ tone: 'default', text: 'ожидает открытия', dot: false })
    expect(row.note).toMatch(/^Запись откроется /)
    expect(row.action).toBe('skip')
  })

  it('запись открыта, итога ещё нет: «ждёт записи»', () => {
    const row = autoBookingRow(date({ bookingOpensAt: '2027-05-25T07:00:00Z' }), TZ, NOW)
    expect(row.chip.text).toBe('ждёт записи')
    expect(row.action).toBe('skip')
  })

  it('лимит исчерпан: обычная запись, кнопки «Пропустить» нет', () => {
    const row = autoBookingRow(date({ limitReached: true }), TZ, NOW)
    expect(row.chip.text).toBe('лимит автозаписей исчерпан')
    expect(row.note).toBe('Запишитесь как все — по общей очереди.')
    expect(row.action).toBeNull()
  })

  it('закрытая запись — без кнопок, статус остаётся', () => {
    const booked = autoBookingRow(
      date({ state: 'booked', eventStatus: 'closed', bookingId: 7, bookingStatus: 'confirmed' }),
      TZ,
      NOW,
    )
    expect(booked.chip.text).toBe('записаны автоматически')
    expect(booked.action).toBeNull()
    const skipped = autoBookingRow(date({ state: 'skipped', eventStatus: 'closed' }), TZ, NOW)
    expect(skipped.action).toBeNull()
    const pending = autoBookingRow(date({ eventStatus: 'closed' }), TZ, NOW)
    expect(pending.chip.text).toBe('запись закрыта')
    expect(pending.action).toBeNull()
  })

  it('дата уже началась — без кнопок', () => {
    const row = autoBookingRow(
      date({ state: 'booked', bookingId: 7, bookingStatus: 'confirmed' }),
      TZ,
      new Date('2027-05-28T18:00:00Z'),
    )
    expect(row.action).toBeNull()
  })

  it('автозапись выключена организатором: ожидающие даты без обещаний', () => {
    const row = autoBookingRow(date(), TZ, NOW, { enabled: false })
    expect(row.chip.text).toBe('автозапись выключена')
    expect(row.action).toBeNull()
    const booked = autoBookingRow(
      date({ state: 'booked', bookingId: 7, bookingStatus: 'confirmed' }),
      TZ,
      NOW,
      { enabled: false },
    )
    expect(booked.chip.text).toBe('записаны автоматически')
    expect(booked.action).toBe('skip')
  })
})

describe('autoBookingReasonText', () => {
  it.each([
    ['series.auto_booking_full', 'Мест не хватило: в лист ожидания автозапись не ставит.'],
    ['series.auto_booking_cancelled', 'Вы отменили запись. «Вернуть» запишет заново.'],
    ['series.auto_booking_manual', 'Вы записывались сами — автозапись на эту дату не выполнялась.'],
    ['subscription.no_active', 'Нет активного абонемента с остатком.'],
    ['booking.event_not_bookable', 'Запись на дату была закрыта.'],
    ['member.blocked', 'Организатор ограничил ваш доступ в группу.'],
  ])('%s', (code, text) => expect(autoBookingReasonText(code)).toBe(text))

  it('неизвестный и пустой код — общий текст, код не показывается', () => {
    expect(autoBookingReasonText('weird.code')).toBe('Не удалось записать. Попробуйте «Вернуть».')
    expect(autoBookingReasonText(null)).toBe('Не удалось записать. Попробуйте «Вернуть».')
  })
})

describe('autoBookingMethodOptions и payload', () => {
  const sub = (over: Record<string, unknown> = {}) => ({
    id: 5,
    totalSessions: 8,
    usedSessions: 3,
    ...over,
  })

  it('платное событие: наличные и перевод, абонемент — только при включённых абонементах', () => {
    const base = { priceMode: 'fixed' as const, price: 1500, subscriptions: [sub()] }
    expect(
      autoBookingMethodOptions({ ...base, subscriptionsEnabled: false }).map((o) => o.id),
    ).toEqual(['cash', 'transfer'])
    const withSub = autoBookingMethodOptions({ ...base, subscriptionsEnabled: true })
    expect(withSub.map((o) => o.id)).toEqual(['subscription:5', 'cash', 'transfer'])
    expect(withSub[0]).toMatchObject({
      label: 'С абонемента',
      hint: 'осталось 5 из 8; по одному занятию за каждую дату',
    })
  })

  it('бесплатное событие: способ один — free', () => {
    expect(
      autoBookingMethodOptions({
        priceMode: 'fixed',
        price: 0,
        subscriptionsEnabled: true,
        subscriptions: [sub()],
      }).map((o) => o.id),
    ).toEqual(['free'])
  })

  it('split: абонемент недоступен, как у ручной записи', () => {
    expect(
      autoBookingMethodOptions({
        priceMode: 'split',
        price: 0,
        subscriptionsEnabled: true,
        subscriptions: [sub()],
      }).map((o) => o.id),
    ).toEqual(['cash', 'transfer'])
  })

  it('абонемент без занятий не предлагается', () => {
    expect(
      autoBookingMethodOptions({
        priceMode: 'fixed',
        price: 1500,
        subscriptionsEnabled: true,
        subscriptions: [sub({ usedSessions: 8 })],
      }).map((o) => o.id),
    ).toEqual(['cash', 'transfer'])
  })

  it('payload по контракту PUT …/auto-booking', () => {
    expect(autoBookingPayload('cash')).toEqual({ method: 'cash' })
    expect(autoBookingPayload('free')).toEqual({ method: 'free' })
    expect(autoBookingPayload('subscription:5')).toEqual({
      method: 'subscription',
      subscriptionId: 5,
    })
    expect(() => autoBookingPayload('')).toThrow()
    expect(() => autoBookingPayload('subscription:x')).toThrow()
  })

  it('подпись текущего способа', () => {
    expect(methodLabel('cash')).toBe('Наличными организатору')
    expect(methodLabel('transfer')).toBe('Переводом')
    expect(methodLabel('free')).toBe('Бесплатное событие')
    expect(methodLabel('subscription')).toBe('С абонемента')
  })
})

describe('parseAutoBookingLimit (кабинет)', () => {
  it.each([
    ['8', 8],
    [' 10 ', 10],
    ['1', 1],
    ['500', 500],
  ])('%s → %s', (text, value) =>
    expect(parseAutoBookingLimit(text)).toEqual({ ok: true, limit: value }),
  )

  it.each(['', '0', '501', '-3', '2.5', 'abc', '1e2'])('«%s» — ошибка', (text) =>
    expect(parseAutoBookingLimit(text)).toEqual({
      ok: false,
      error: 'Укажите целое число от 1 до 500',
    }),
  )
})
