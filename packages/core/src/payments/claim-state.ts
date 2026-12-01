/**
 * Действующее заявление «Я оплатил» на живых pending-платежах записи (30.2.2). Чистая функция без
 * обращения к базе: её используют статус оплаты записи, список ожидающих платежей и состав события.
 */
export interface ClaimMarks {
  amount: number
  currency: string
  claimedAt: Date | null
  claimMethod: string | null
  claimRejectedAt: Date | null
}

export interface ActiveClaim {
  method: 'cash' | 'transfer'
  claimedAt: Date
  /** Сумма заявленных мест, minor units, и валюта. */
  amount: number
  currency: string
}

/**
 * Игрок отметил оплату всех ждущих мест и заявление не отклонено — иначе `null` (не отмечал,
 * отметил не все места после добавления мест, заявление отклонено).
 */
export function activeClaimOf(pending: readonly ClaimMarks[]): ActiveClaim | null {
  if (pending.length === 0) return null
  if (pending.some((p) => p.claimRejectedAt !== null)) return null
  if (!pending.every((p) => p.claimedAt !== null)) return null
  const first = pending[0]!
  return {
    method: first.claimMethod as ActiveClaim['method'],
    claimedAt: first.claimedAt!,
    amount: pending.reduce((sum, p) => sum + p.amount, 0),
    currency: first.currency,
  }
}
