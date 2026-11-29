/**
 * Автозапись на серию (M-30, 30.3.2): представление дат и способов оплаты для Mini App.
 * Только показ: итоги дат считает сервер (`GET …/series/{id}/auto-booking`), кнопки — по их состоянию.
 */
import { formatDay, formatEventDate, formatTime } from '@volley-time/shared'

export type AutoBookingDateState = 'pending' | 'booked' | 'skipped' | 'failed'

/** Дата серии из ответа API (даты — строки ISO после JSON). */
export interface AutoBookingDate {
  eventId: number
  seriesDate: string
  startsAt: string
  bookingOpensAt: string | null
  eventStatus: string
  state: AutoBookingDateState
  bookingId: number | null
  bookingStatus: string | null
  reason: string | null
  limitReached: boolean
  manual: boolean
}

export interface MyAutoBooking {
  seriesId: number
  enabled: boolean
  limit: number | null
  subscription: {
    method: 'subscription' | 'cash' | 'transfer' | 'free'
    subscriptionId: number | null
    createdAt: string
  } | null
  dates: AutoBookingDate[]
}

export interface AutoBookingChip {
  tone: 'default' | 'grass' | 'amber' | 'rose' | 'state'
  text: string
  dot: boolean
}

export interface AutoBookingRow {
  eventId: number
  title: string
  time: string
  chip: AutoBookingChip
  note: string | null
  /** «Пропустить» / «Вернуть»; `null` — запись закрыта или кнопка не нужна. */
  action: 'skip' | 'return' | null
  muted: boolean
}

const GENERIC_REASON = 'Не удалось записать. Попробуйте «Вернуть».'
const REASONS: Record<string, string> = {
  'series.auto_booking_full': 'Мест не хватило: в лист ожидания автозапись не ставит.',
  'series.auto_booking_cancelled': 'Вы отменили запись. «Вернуть» запишет заново.',
  'series.auto_booking_manual': 'Вы записывались сами — автозапись на эту дату не выполнялась.',
  'subscription.no_active': 'Нет активного абонемента с остатком.',
  'subscription.not_enough_sessions': 'В абонементе не осталось занятий.',
  'subscription.not_found': 'Абонемент не найден — выберите способ оплаты заново.',
  'booking.event_not_bookable': 'Запись на дату была закрыта.',
  'booking.not_open_yet': 'Запись на дату ещё не была открыта.',
  'booking.method_not_allowed': 'Этот способ оплаты недоступен для события.',
  'booking.invite_required': 'Запись только по приглашению организатора.',
  'booking.already_booked': 'Вы уже были записаны на эту дату.',
  'member.blocked': 'Организатор ограничил ваш доступ в группу.',
  'forbidden.not_member': 'Вы больше не участник группы.',
  'forbidden.pending_approval': 'Заявка на вступление ещё не одобрена.',
}

/** Причина `failed` понятным текстом; неизвестный код не показываем. */
export function autoBookingReasonText(code: string | null | undefined): string {
  return (code && REASONS[code]) || GENERIC_REASON
}

/**
 * Строка даты: статус честный — по итогу сервера. Кнопки только пока запись не закрыта
 * (`eventStatus: closed`, дата не началась); закрытие по расписанию сервер проверяет сам.
 */
export function autoBookingRow(
  date: AutoBookingDate,
  tz: string,
  now: Date,
  opts: { enabled?: boolean } = {},
): AutoBookingRow {
  const enabled = opts.enabled ?? true
  const open = date.eventStatus === 'published' && new Date(date.startsAt) > now
  const base = {
    eventId: date.eventId,
    title: formatDay(date.startsAt, tz),
    time: formatTime(date.startsAt, tz),
  }
  const row = (
    chip: AutoBookingChip,
    action: 'skip' | 'return' | null,
    note: string | null = null,
    muted = false,
  ): AutoBookingRow => ({ ...base, chip, note, action: open ? action : null, muted })

  if (date.state === 'booked') {
    if (date.manual) {
      if (date.bookingStatus === 'waitlisted')
        return row({ tone: 'amber', text: 'в листе ожидания', dot: true }, 'skip')
      return row(
        { tone: 'grass', text: 'записаны вручную', dot: true },
        'skip',
        'Вы записались сами: пропуск отменит запись по обычным правилам группы.',
      )
    }
    return row(
      { tone: 'grass', text: 'записаны автоматически', dot: true },
      'skip',
      date.bookingStatus === 'pending_payment' ? 'Ждём оплату — подтвердит организатор.' : null,
    )
  }
  if (date.state === 'skipped')
    return row({ tone: 'state', text: 'пропускаете', dot: false }, 'return', null, true)
  if (date.state === 'failed')
    return row(
      { tone: 'rose', text: 'не удалось записать', dot: true },
      'return',
      autoBookingReasonText(date.reason),
    )
  // pending
  if (date.eventStatus !== 'published')
    return row({ tone: 'state', text: 'запись закрыта', dot: false }, null)
  if (!enabled) return row({ tone: 'state', text: 'автозапись выключена', dot: false }, null)
  if (date.limitReached)
    return row(
      { tone: 'state', text: 'лимит автозаписей исчерпан', dot: false },
      null,
      'Запишитесь как все — по общей очереди.',
    )
  const opensAt = date.bookingOpensAt ? new Date(date.bookingOpensAt) : null
  if (opensAt && opensAt > now)
    return row(
      { tone: 'default', text: 'ожидает открытия', dot: false },
      'skip',
      `Запись откроется ${formatEventDate(opensAt, tz)}.`,
    )
  return row({ tone: 'default', text: 'ждёт записи', dot: false }, 'skip')
}

export interface AutoBookingMethodOption {
  id: string
  label: string
  hint: string
}

export interface AutoBookingSubscription {
  id: number
  totalSessions: number
  usedSessions: number
}

/** Способы оплаты автозаписи — те же, что у ручной записи (`online` пока недоступен). */
export function autoBookingMethodOptions(input: {
  priceMode: string
  price: number
  subscriptionsEnabled: boolean | null
  subscriptions: AutoBookingSubscription[]
}): AutoBookingMethodOption[] {
  const split = input.priceMode === 'split'
  if (!split && input.price === 0)
    return [{ id: 'free', label: 'Бесплатное событие', hint: 'платить не нужно' }]
  const options: AutoBookingMethodOption[] = []
  if (!split && input.subscriptionsEnabled === true) {
    for (const s of input.subscriptions) {
      const left = s.totalSessions - s.usedSessions
      if (left <= 0) continue
      options.push({
        id: `subscription:${s.id}`,
        label: 'С абонемента',
        hint: `осталось ${left} из ${s.totalSessions}; по одному занятию за каждую дату`,
      })
    }
  }
  options.push(
    { id: 'cash', label: 'Наличными организатору', hint: 'подтвердит организатор' },
    { id: 'transfer', label: 'Переводом', hint: 'реквизиты — у организатора' },
  )
  return options
}

/** Тело PUT …/auto-booking по выбранному варианту. */
export function autoBookingPayload(
  id: string,
): { method: 'cash' | 'transfer' | 'free' } | { method: 'subscription'; subscriptionId: number } {
  if (id === 'cash' || id === 'transfer' || id === 'free') return { method: id }
  const match = /^subscription:(\d+)$/.exec(id)
  if (!match) throw new Error('Choose a payment method before enabling auto booking')
  return { method: 'subscription', subscriptionId: Number(match[1]) }
}

const METHOD_LABELS: Record<string, string> = {
  cash: 'Наличными организатору',
  transfer: 'Переводом',
  free: 'Бесплатное событие',
  subscription: 'С абонемента',
}

export const methodLabel = (method: string): string => METHOD_LABELS[method] ?? method

const LIMIT_ERROR = 'Укажите целое число от 1 до 500'

/** Лимит автозаписей на дату из поля формы (контракт PUT …/auto-booking-limit: 1–500). */
export function parseAutoBookingLimit(
  text: string,
): { ok: true; limit: number } | { ok: false; error: string } {
  const value = text.trim()
  if (!/^\d+$/.test(value)) return { ok: false, error: LIMIT_ERROR }
  const limit = Number(value)
  return limit >= 1 && limit <= 500 ? { ok: true, limit } : { ok: false, error: LIMIT_ERROR }
}
