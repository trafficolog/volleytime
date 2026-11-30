/** Записи, которые отмечаются в `marks` (как в 5.13.4). */
export const MARKABLE_STATUSES = ['confirmed', 'attended', 'no_show'] as const

/**
 * Можно ли отметить посещение по записи (30.2.1): один предикат для PATCH …/attendance и для флага
 * `markable` в составе, чтобы экран и сервер не расходились. На split нужна оплаченная доля
 * (`paymentStatus` — статус платежа самой записи). Это не сумма и не статус оплаты: тренеру отдаётся
 * только булев результат.
 */
export function isAttendanceMarkable(
  booking: { status: string; paymentStatus: string | null },
  priceMode: string,
): boolean {
  if (!(MARKABLE_STATUSES as readonly string[]).includes(booking.status)) return false
  return priceMode !== 'split' || booking.paymentStatus === 'succeeded'
}
