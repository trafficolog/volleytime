import {
  and,
  bookings,
  eq,
  events,
  inArray,
  isNotNull,
  isNull,
  organizationMembers,
  payments,
  sql,
  type Booking,
  type Payment,
} from '@volley-time/db'
import { z } from 'zod'

import { AUDIT_ACTIONS } from '../audit/actions'
import { auditService } from '../audit/service'
import {
  BookingNotFoundError,
  BookingNotPayableError,
  BookingPaymentNotRequiredError,
} from '../bookings/errors'
import { canCoachEvent, requireCanAcceptEventPayment } from '../permissions/policies'
import { getDb, inTransaction, type ServiceContext } from '../shared/context'

import { PaymentClaimNotFoundError, PaymentNotPendingError } from './errors'
import { paymentService } from './service'

/** «Я оплатил» (30.2.2, P-20): способ, который называет игрок. Абонемент заявления не требует. */
export const PaymentClaimInput = z.object({ method: z.enum(['transfer', 'cash']) }).strict()
export type PaymentClaimInput = z.infer<typeof PaymentClaimInput>

/** Решение организатора или тренера с флагом: подтвердить оплату или отклонить заявление. */
export const PaymentDecisionInput = z
  .object({ decision: z.enum(['confirm', 'reject']).default('confirm') })
  .strict()
export type PaymentDecisionInput = z.input<typeof PaymentDecisionInput>

/**
 * Статус оплаты записи для «Я оплатил»: `unpaid` — не оплачено; `claimed` — игрок отметил, ждёт
 * подтверждения; `rejected` — заявление отклонено, платёж по-прежнему ждёт; `confirmed` — все живые
 * платежи оплачены; `not_required` — денег к оплате нет (абонемент, бесплатно, split до расчёта,
 * отменённая запись).
 */
export type PaymentClaimState = 'unpaid' | 'claimed' | 'rejected' | 'confirmed' | 'not_required'

export interface PaymentClaimView {
  bookingId: number
  state: PaymentClaimState
  claimMethod: 'cash' | 'transfer' | null
  claimedAt: Date | null
  /** К оплате (pending) или оплачено (confirmed), minor units; сумма платежей мест без деления */
  amount: number
  currency: string
  seats: number
}

type Db = ReturnType<typeof getDb>
type ClaimEvent = { id: number; status: string; coachUserIds: number[] }

const PAYABLE_STATUSES = ['pending_payment', 'confirmed']

/** Живые платежи записи: текущее воплощение, место не освобождено, pending/succeeded (ADR v3). */
function liveOf(booking: Pick<Booking, 'id' | 'incarnation'>) {
  return and(
    eq(payments.bookingId, booking.id),
    eq(payments.bookingIncarnation, booking.incarnation),
    isNull(payments.seatReleasedAt),
    inArray(payments.status, ['pending', 'succeeded']),
  )
}

async function loadBooking(
  db: Db,
  orgId: number,
  bookingId: number,
): Promise<{ booking: Booking; event: ClaimEvent }> {
  const [row] = await db
    .select({
      booking: bookings,
      event: { id: events.id, status: events.status, coachUserIds: events.coachUserIds },
    })
    .from(bookings)
    .innerJoin(events, eq(events.id, bookings.eventId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.organizationId, orgId)))
    .limit(1)
  if (!row) throw new BookingNotFoundError(bookingId)
  return row
}

async function livePayments(db: Db, booking: Booking): Promise<Payment[]> {
  return db.select().from(payments).where(liveOf(booking)).orderBy(payments.createdAt, payments.id)
}

function viewOf(booking: Booking, live: Payment[]): PaymentClaimView {
  const pending = live.filter((p) => p.status === 'pending')
  const rows = pending.length > 0 ? pending : live
  const claimed = pending.find((p) => p.claimedAt !== null)
  let state: PaymentClaimState
  if (live.length === 0 || !PAYABLE_STATUSES.includes(booking.status)) state = 'not_required'
  else if (pending.length === 0) state = 'confirmed'
  else if (pending.some((p) => p.claimRejectedAt !== null)) state = 'rejected'
  else if (pending.every((p) => p.claimedAt !== null)) state = 'claimed'
  else state = 'unpaid'
  const showClaim = state === 'claimed' || state === 'rejected'
  return {
    bookingId: booking.id,
    state,
    claimMethod: showClaim ? ((claimed?.claimMethod as 'cash' | 'transfer' | null) ?? null) : null,
    claimedAt: showClaim ? (claimed?.claimedAt ?? null) : null,
    amount: state === 'not_required' ? 0 : rows.reduce((a, p) => a + p.amount, 0),
    currency: rows[0]?.currency ?? 'BYN',
    seats: state === 'not_required' ? 0 : rows.length,
  }
}

/**
 * Под блокировкой события: запись и её живые pending-платежи, которые ещё можно оплатить.
 * Порядок ошибок: отменённая запись/событие → 422; нет денег → 422; всё оплачено → 409.
 */
async function lockPayable(
  db: Db,
  orgId: number,
  bookingId: number,
  check?: (booking: Booking, event: ClaimEvent) => Promise<void> | void,
): Promise<{ booking: Booking; event: ClaimEvent; live: Payment[]; pending: Payment[] }> {
  const first = await loadBooking(db, orgId, bookingId)
  if (check) await check(first.booking, first.event)
  // тот же порядок блокировок, что у подтверждения, отмены записи и события: сначала событие
  await db.execute(sql`SELECT pg_advisory_xact_lock(${first.booking.eventId})`)
  const { booking, event } = await loadBooking(db, orgId, bookingId)
  if (event.status === 'cancelled') throw new BookingNotPayableError('event cancelled')
  if (!PAYABLE_STATUSES.includes(booking.status))
    throw new BookingNotPayableError(`booking ${booking.status}`)
  const live = await livePayments(db, booking)
  if (live.length === 0) throw new BookingPaymentNotRequiredError()
  const pending = live.filter((p) => p.status === 'pending')
  if (pending.length === 0) throw new PaymentNotPendingError()
  if (pending.some((p) => p.method === 'online')) throw new BookingNotPayableError('online payment')
  return { booking, event, live, pending }
}

function requireOwnBooking(ctx: ServiceContext, booking: Booking): void {
  // чужая запись не раскрывается (IDOR): 404, как у отмены и мест записи
  if (booking.userId !== ctx.userId) throw new BookingNotFoundError(booking.id)
}

async function freshMemberOf(db: Db, orgId: number, userId: number) {
  const member = await db.query.organizationMembers.findFirst({
    where: and(
      eq(organizationMembers.organizationId, orgId),
      eq(organizationMembers.userId, userId),
    ),
  })
  return member ?? null
}

/** Участник из контекста запроса (режим «Играю» учтён), иначе — из базы. */
async function memberOf(ctx: ServiceContext, orgId: number) {
  if (ctx.member && ctx.member.organizationId === orgId) return ctx.member
  return freshMemberOf(getDb(ctx), orgId, ctx.userId)
}

const ids = (rows: Payment[]) => rows.map((p) => p.id)

/**
 * «Я оплатил» (30.2.2, P-20). Заявление — отметка на живых pending-платежах записи; статус платежа и
 * касса не меняются. Подтверждение — существующий `paymentService.confirm` (доход кассы по каждому
 * платежу, автор — подтвердивший) в той же транзакции; отказ оставляет платёж pending.
 */
export const paymentClaimService = {
  /** Статус оплаты записи: игрок — своей; владелец, организатор и тренер события с флагом. */
  async read(ctx: ServiceContext, orgId: number, bookingId: number): Promise<PaymentClaimView> {
    const db = getDb(ctx)
    const { booking, event } = await loadBooking(db, orgId, bookingId)
    if (booking.userId !== ctx.userId) {
      const member = await memberOf(ctx, orgId)
      // тренер события без флага знает о записи, но не о деньгах: 403; остальным запись не видна
      if (!canCoachEvent(member, event)) throw new BookingNotFoundError(bookingId)
      requireCanAcceptEventPayment(member, event)
    }
    return viewOf(booking, await livePayments(db, booking))
  },

  /** Игрок отмечает оплату своей записи. Повтор с тем же способом ничего не меняет. */
  async claim(
    ctx: ServiceContext,
    orgId: number,
    bookingId: number,
    input: PaymentClaimInput,
  ): Promise<PaymentClaimView> {
    const { method } = PaymentClaimInput.parse(input)
    return inTransaction(ctx, async (txCtx) => {
      const db = getDb(txCtx)
      const { booking, pending } = await lockPayable(db, orgId, bookingId, (b) =>
        requireOwnBooking(ctx, b),
      )
      const unchanged = pending.every(
        (p) => p.claimedAt !== null && p.claimRejectedAt === null && p.claimMethod === method,
      )
      if (!unchanged) {
        await db
          .update(payments)
          .set({
            claimedAt: new Date(),
            claimMethod: method,
            claimRejectedAt: null,
            claimRejectedByUserId: null,
          })
          .where(and(inArray(payments.id, ids(pending)), eq(payments.status, 'pending')))
        await auditService.record(txCtx, {
          organizationId: orgId,
          action: AUDIT_ACTIONS.PAYMENT_CLAIMED,
          entityType: 'booking',
          entityId: booking.id,
          newValue: { method, paymentIds: ids(pending) },
        })
      }
      return viewOf(booking, await livePayments(db, booking))
    })
  },

  /** Игрок снимает отметку. Без отметки — ничего не меняется; после подтверждения — 409. */
  async withdraw(ctx: ServiceContext, orgId: number, bookingId: number): Promise<PaymentClaimView> {
    return inTransaction(ctx, async (txCtx) => {
      const db = getDb(txCtx)
      const { booking, pending } = await lockPayable(db, orgId, bookingId, (b) =>
        requireOwnBooking(ctx, b),
      )
      const claimed = pending.filter((p) => p.claimedAt !== null)
      if (claimed.length > 0) {
        await db
          .update(payments)
          .set({
            claimedAt: null,
            claimMethod: null,
            claimRejectedAt: null,
            claimRejectedByUserId: null,
          })
          .where(and(inArray(payments.id, ids(claimed)), eq(payments.status, 'pending')))
        await auditService.record(txCtx, {
          organizationId: orgId,
          action: AUDIT_ACTIONS.PAYMENT_CLAIM_WITHDRAWN,
          entityType: 'booking',
          entityId: booking.id,
          newValue: { paymentIds: ids(claimed) },
        })
      }
      return viewOf(booking, await livePayments(db, booking))
    })
  },

  /**
   * Организатор или тренер события с флагом: `confirm` — все неоплаченные места записи → succeeded,
   * доход кассы по каждому платежу (автор — подтвердивший), запись пересчитывается; заявления может
   * не быть (наличные на игре). `reject` — заявление отклонено, платёж и запись остаются. Под
   * блокировкой события: второе подтверждение и гонка подтверждения с отказом получают 409.
   */
  async decide(
    ctx: ServiceContext,
    orgId: number,
    bookingId: number,
    input: PaymentDecisionInput,
  ): Promise<PaymentClaimView> {
    const { decision } = PaymentDecisionInput.parse(input)
    return inTransaction(ctx, async (txCtx) => {
      const db = getDb(txCtx)
      const { booking, event, pending } = await lockPayable(db, orgId, bookingId, async (_b, ev) =>
        requireCanAcceptEventPayment(await memberOf(ctx, orgId), ev),
      )
      // право перепроверяется под блокировкой: флаг и назначение тренера могли смениться, пока ждали
      requireCanAcceptEventPayment(await freshMemberOf(db, orgId, ctx.userId), event)
      const claimed = pending.filter((p) => p.claimedAt !== null && p.claimRejectedAt === null)
      if (decision === 'confirm') {
        // существующая операция над записью: доход кассы, статус записи и уведомление в этой tx
        await paymentService.confirm(txCtx, pending[0]!.id, { orgId })
        await auditService.record(txCtx, {
          organizationId: orgId,
          action: AUDIT_ACTIONS.PAYMENT_CLAIM_CONFIRMED,
          entityType: 'booking',
          entityId: booking.id,
          newValue: {
            paymentIds: ids(pending),
            claimed: claimed.length > 0,
            method: claimed[0]?.claimMethod ?? pending[0]!.method,
          },
        })
      } else {
        if (claimed.length === 0) throw new PaymentClaimNotFoundError()
        await db
          .update(payments)
          .set({ claimRejectedAt: new Date(), claimRejectedByUserId: ctx.userId })
          .where(
            and(
              inArray(payments.id, ids(claimed)),
              eq(payments.status, 'pending'),
              isNotNull(payments.claimedAt),
            ),
          )
        await auditService.record(txCtx, {
          organizationId: orgId,
          action: AUDIT_ACTIONS.PAYMENT_CLAIM_REJECTED,
          entityType: 'booking',
          entityId: booking.id,
          newValue: { paymentIds: ids(claimed) },
        })
      }
      const after = await loadBooking(db, orgId, bookingId)
      return viewOf(after.booking, await livePayments(db, after.booking))
    })
  },
}
