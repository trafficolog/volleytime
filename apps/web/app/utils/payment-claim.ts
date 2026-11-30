/**
 * «Я оплатил» (30.2.2, P-20): подписи, назначение платежа и время отметки. Сервер — источник
 * истины для состояния; здесь только представление для Mini App и кабинета.
 */
import { formatDay, formatShortDate, formatTime } from '@volley-time/shared'

export type ClaimMethod = 'cash' | 'transfer'
export type ClaimState = 'unpaid' | 'claimed' | 'confirmed' | 'rejected' | 'not_required'

/** Ответ GET|POST|DELETE …/bookings/{id}/payment-claim. */
export interface PaymentClaimView {
  bookingId: number
  state: ClaimState
  claimMethod: ClaimMethod | null
  claimedAt: string | null
  /** К оплате или оплачено, minor units. */
  amount: number
  currency: string
  seats: number
}

/** Действующее заявление в строке состава или в списке ожидающих платежей. */
export interface ActiveClaimView {
  method: ClaimMethod
  claimedAt: string | Date
  amount: number
  currency: string
}

export const CLAIM_METHOD_LABELS: Record<ClaimMethod, string> = {
  transfer: 'Перевёл на карту',
  cash: 'Отдам наличными на игре',
}

/** Что говорит игрок, глазами организатора и тренера. */
export function claimSubtitle(method: ClaimMethod): string {
  return method === 'transfer' ? 'говорит, что перевёл' : 'отдаст наличными на игре'
}

/** «Артём К.»: имя и первая буква фамилии; без имени — пустая строка. */
export function shortPlayerName(name: string | null | undefined): string {
  const [first, ...rest] = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (!first) return ''
  const last = rest.at(-1)
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first
}

/** Назначение платежа: «Основа 28 мая · Артём К.» (день — в часовом поясе группы). */
export function paymentPurpose(
  event: { title: string; startsAt: string | Date },
  tz: string,
  playerName: string | null | undefined,
): string {
  const day = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    timeZone: tz,
  }).format(new Date(event.startsAt))
  const who = shortPlayerName(playerName)
  return `${event.title} ${day}${who ? ` · ${who}` : ''}`
}

/** «сегодня в 19:24» либо «вт, 26 мая в 19:24» — в часовом поясе группы. */
export function claimedAtLabel(iso: string | Date, tz: string, now: Date = new Date()): string {
  const at = new Date(iso)
  const time = formatTime(at, tz)
  return formatShortDate(at, tz) === formatShortDate(now, tz)
    ? `сегодня в ${time}`
    : `${formatDay(at, tz)} в ${time}`
}

/** Подтверждение или отказ по записи (30.2.2): владелец, организатор, тренер своего события с флагом. */
export function paymentConfirmUrl(orgId: number, bookingId: number): string {
  return `/api/organizations/${orgId}/bookings/${bookingId}/payment-confirm`
}

/** Вопрос перед отказом по заявлению: запись и платёж остаются, игрок может отметить снова. */
export function claimRejectQuestion(who: string): string {
  return `Отклонить заявление «Я оплатил» от ${who}? Запись останется, игрок сможет отметить оплату снова.`
}
