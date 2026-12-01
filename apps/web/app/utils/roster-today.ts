/**
 * «Состав сегодня» (30.2.3, M-26): проекции для экрана зала. Только представление: деньги и права
 * решает сервер. Денежные поля есть в строках состава лишь у тех, кто видит деньги события
 * (владелец, организатор, тренер с флагом); у строки тренера без флага их нет вовсе, поэтому
 * `paymentLineOf` для неё — `null`.
 */
import { dateToZonedInput, formatTime } from '@volley-time/shared'

import type { ActiveClaimView, ClaimMethod } from '~/utils/payment-claim'
import { levelTitle, type PlayerLevelView } from '~/utils/player-level'

export interface MoneyRowFields {
  pendingPaymentIds?: number[]
  paidSeats?: number
  paymentClaim?: ActiveClaimView | null
  method?: string
}

/** Оплата записи глазами того, кто принимает деньги на зале. */
export type PaymentLine =
  | { kind: 'paid' }
  | { kind: 'unpaid' }
  | { kind: 'claimed'; method: ClaimMethod; amount: number; currency: string }

export function paymentLineOf(row: MoneyRowFields): PaymentLine | null {
  if (!row.pendingPaymentIds) return null
  if (row.pendingPaymentIds.length > 0) {
    const claim = row.paymentClaim
    return claim
      ? { kind: 'claimed', method: claim.method, amount: claim.amount, currency: claim.currency }
      : { kind: 'unpaid' }
  }
  return (row.paidSeats ?? 0) > 0 ? { kind: 'paid' } : null
}

/** Счётчик «к оплате»: записи, по которым деньги ещё не приняты (не оплачено или «говорит, что перевёл»). */
export function toPayCount(rows: readonly MoneyRowFields[]): number {
  return rows.filter((r) => {
    const line = paymentLineOf(r)
    return line?.kind === 'unpaid' || line?.kind === 'claimed'
  }).length
}

/**
 * Подпись действия подтверждения: как пришли деньги. Сервер подтверждает платёж способом самого
 * платежа или заявления игрока, поэтому подпись называет именно его, а не предлагает выбор.
 */
export function paymentConfirmLabel(line: PaymentLine, bookingMethod?: string): string {
  const method = line.kind === 'claimed' ? line.method : bookingMethod
  return method === 'transfer' ? 'Перевод пришёл' : 'Получил наличными'
}

const POSITION_SHORT: { code: string; label: string }[] = [
  { code: 'setter', label: 'связ.' },
  { code: 'outside_hitter', label: 'доигр.' },
  { code: 'opposite', label: 'диаг.' },
  { code: 'middle_blocker', label: 'центр.' },
  { code: 'libero', label: 'либеро' },
  { code: 'utility', label: 'универс.' },
]

/** Чипы амплуа над составом: «связ. 1 · доигр. 6 …» — по шкале амплуа, без пустых. */
export function positionCounts(rows: readonly { position?: string | null }[]) {
  return POSITION_SHORT.map(({ code, label }) => ({
    code,
    label,
    count: rows.filter((r) => r.position === code).length,
  })).filter((p) => p.count > 0)
}

/** Подпись уровня игрока (В1–В4+) из справочника; `null`, если уровня нет. */
export function levelChipOf(
  code: string | null | undefined,
  levels: readonly PlayerLevelView[],
): string | null {
  return levelTitle(code, levels)
}

/** «Сегодня · Основа в 20:00» (время — в часовом поясе группы). */
export function todayLabel(event: Pick<TodayEventLike, 'title' | 'startsAt'>, tz: string): string {
  return `Сегодня · ${event.title} в ${formatTime(event.startsAt, tz)}`
}

export interface TodayEventLike {
  id: number
  title: string
  status: string
  startsAt: string
  endsAt: string
}

/**
 * Событие для строки «Сегодня · Основа в 20:00» на главной организатора: первое живое событие
 * группы, которое начинается сегодня (в часовом поясе группы) и ещё не закончилось. Идущее
 * событие остаётся: именно в нём отмечают пришедших.
 */
export function organizerToday<T extends TodayEventLike>(
  events: readonly T[],
  now: Date,
  tz: string,
): { event: T; label: string } | null {
  const today = dateToZonedInput(now, tz).slice(0, 10)
  const event = events
    .filter(
      (e) =>
        e.status !== 'draft' &&
        e.status !== 'cancelled' &&
        Date.parse(e.endsAt) > now.getTime() &&
        dateToZonedInput(e.startsAt, tz).slice(0, 10) === today,
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0]
  return event ? { event, label: todayLabel(event, tz) } : null
}
