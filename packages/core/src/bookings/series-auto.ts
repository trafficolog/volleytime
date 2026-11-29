import {
  and,
  asc,
  eq,
  eventSeries,
  isNotNull,
  seriesAutoBookingDates,
  seriesAutoBookings,
  sql,
  type Booking,
  type DbOrTx,
  type Event,
} from '@volley-time/db'

import { isBookingClosedBySchedule } from '../events/booking-close'
import type { PendingNotification } from '../notifier/types'
import { getDb, type ServiceContext } from '../shared/context'

import { BookingError } from './errors'
import type { BookInput } from './schemas'

/** Запись подписчика на дату — `bookingService.book` с его контекстом (без повторной автозаписи). */
export type SeriesAutoBookFn = (ctx: ServiceContext, input: BookInput) => Promise<Booking>

const DOMAIN_CODE = /^[a-z_]+\.[a-z_.]+$/

/** Сколько подписчиков ручная запись обрабатывает синхронно; остальных — проход планировщика. */
export const SERIES_AUTO_BOOK_INLINE_MAX = 5

/** Автозапись снята обычной отменой: строка даты в лимите и не автозапись, пока игрок не нажмёт «Вернуть». */
export const SERIES_AUTO_BOOKING_CANCELLED = 'series.auto_booking_cancelled'

/** Подписчик записался на дату сам: автозапись на неё не выполняется. */
export const SERIES_AUTO_BOOKING_MANUAL = 'series.auto_booking_manual'

/** Свободного места нет: автозапись в лист ожидания не ставит (30.3.2). */
export class SeriesAutoBookingFullError extends BookingError {
  constructor() {
    super('series.auto_booking_full', 'No free seat for the auto booking')
  }
}

/** Дата серии открыта для записи прямо сейчас: те же условия, что у ручной записи. */
export async function isSeriesDateOpen(ctx: ServiceContext, event: Event): Promise<boolean> {
  const now = new Date()
  if (event.seriesId === null || event.status !== 'published') return false
  if (event.startsAt <= now || event.pricingSettledAt) return false
  if (event.bookingOpensAt && event.bookingOpensAt > now) return false
  return !(await isBookingClosedBySchedule(getDb(ctx), event))
}

/** Сколько автозаписей на дату уже создано (строки с `booking_id`, включая снятые пропуском). */
export async function autoBookingsUsed(ctx: ServiceContext, eventId: number): Promise<number> {
  const [row] = await getDb(ctx)
    .select({ n: sql<number>`count(*)::int` })
    .from(seriesAutoBookingDates)
    .where(
      and(eq(seriesAutoBookingDates.eventId, eventId), isNotNull(seriesAutoBookingDates.bookingId)),
    )
  return row?.n ?? 0
}

/**
 * Автозапись подписчиков на открытую дату серии (30.3.2, M-30). Вызывающий держит advisory-lock
 * события в транзакции `ctx.db`: ручная запись (до своей записи — так подписчики идут раньше общей
 * очереди), проход планировщика, подписка и «Вернуть». Подписчики без итога по дате — по порядку
 * подписки, пока созданных автозаписей меньше лимита серии; каждый — в своей точке сохранения через
 * сервис записи (тот же способ оплаты, абонемент, членство, приглашение, вместимость). Ошибка
 * записи — итог `failed` с кодом и лимит не расходует; дата без свободного места — `failed`
 * (`series.auto_booking_full`), в очередь не ставится. Итог по подписке и дате пишется один раз:
 * повтор, параллельный проход и повторное открытие не записывают снова. Возвращает число записей.
 */
export async function autoBookSeriesDate(
  ctx: ServiceContext,
  event: Event,
  book: SeriesAutoBookFn,
  opts: { excludeUserId?: number; maxAttempts?: number } = {},
): Promise<number> {
  if (event.seriesId === null) return 0
  const db = getDb(ctx)
  const [series] = await db
    .select({ limit: eventSeries.autoBookingLimit })
    .from(eventSeries)
    .where(
      and(eq(eventSeries.id, event.seriesId), eq(eventSeries.organizationId, event.organizationId)),
    )
  if (!series || series.limit === null) return 0
  if (!(await isSeriesDateOpen(ctx, event))) return 0

  const pending = await db
    .select()
    .from(seriesAutoBookings)
    .where(
      and(
        eq(seriesAutoBookings.seriesId, event.seriesId),
        sql`NOT EXISTS (SELECT 1 FROM ${seriesAutoBookingDates} d
          WHERE d.auto_booking_id = ${seriesAutoBookings.id} AND d.event_id = ${event.id})`,
      ),
    )
    .orderBy(asc(seriesAutoBookings.createdAt), asc(seriesAutoBookings.id))
  let used = await autoBookingsUsed(ctx, event.id)
  let booked = 0
  let attempts = 0
  for (const sub of pending) {
    if (used >= series.limit) break
    // ручная запись самого подписчика идёт своим ходом — его не записываем повторно
    if (sub.userId === opts.excludeUserId) continue
    if (opts.maxAttempts !== undefined && attempts >= opts.maxAttempts) break
    attempts += 1
    // уведомления подписчика — только если его запись осталась (точка сохранения не откатилась)
    const notifications: PendingNotification[] = []
    try {
      await db.transaction(async (sp) => {
        const booking = await book(
          { userId: sub.userId, db: sp, notifications },
          {
            method: sub.method as BookInput['method'],
            ...(sub.subscriptionId ? { subscriptionId: sub.subscriptionId } : {}),
            seats: 1,
          },
        )
        if (booking.status === 'waitlisted') throw new SeriesAutoBookingFullError()
        await sp.insert(seriesAutoBookingDates).values({
          autoBookingId: sub.id,
          eventId: event.id,
          state: 'booked',
          bookingId: booking.id,
        })
      })
    } catch (e) {
      const code = (e as { code?: unknown }).code
      // итог — только доменный отказ сервиса записи (`booking.*`, `subscription.*` …); сбой БД или
      // баг не превращается в постоянный итог — транзакция вызывающего падает
      if (typeof code !== 'string' || !DOMAIN_CODE.test(code)) throw e
      await db
        .insert(seriesAutoBookingDates)
        .values({ autoBookingId: sub.id, eventId: event.id, state: 'failed', reason: code })
      continue
    }
    ctx.notifications?.push(...notifications)
    used += 1
    booked += 1
  }
  return booked
}

/**
 * Подписчик записался на открытую дату сам (30.3.2): дата получает итог без автозаписи, лимит не
 * расходуется, и «Пропустить» не снимает ручную запись без политики отмены.
 */
export async function markSeriesDateBookedManually(
  ctx: ServiceContext,
  event: Event,
  userId: number,
): Promise<void> {
  if (event.seriesId === null) return
  const [sub] = await getDb(ctx)
    .select({ id: seriesAutoBookings.id })
    .from(seriesAutoBookings)
    .where(
      and(eq(seriesAutoBookings.seriesId, event.seriesId), eq(seriesAutoBookings.userId, userId)),
    )
  if (!sub) return
  await getDb(ctx)
    .insert(seriesAutoBookingDates)
    .values({
      autoBookingId: sub.id,
      eventId: event.id,
      state: 'failed',
      reason: SERIES_AUTO_BOOKING_MANUAL,
    })
    .onConflictDoNothing()
}

/** Обычная отмена автозаписи (30.3.2): строка даты перестаёт быть автозаписью; «Вернуть» её освобождает. */
export async function markSeriesAutoBookingCancelled(
  ctx: ServiceContext,
  bookingId: number,
): Promise<void> {
  await getDb(ctx)
    .update(seriesAutoBookingDates)
    .set({ state: 'failed', reason: SERIES_AUTO_BOOKING_CANCELLED, updatedAt: new Date() })
    .where(
      and(
        eq(seriesAutoBookingDates.bookingId, bookingId),
        eq(seriesAutoBookingDates.state, 'booked'),
      ),
    )
}

/** Бронь создана автозаписью серии и остаётся ею (итог `booked`, 30.3.2). */
export async function isSeriesAutoBooking(db: DbOrTx, bookingId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: seriesAutoBookingDates.bookingId })
    .from(seriesAutoBookingDates)
    .where(
      and(
        eq(seriesAutoBookingDates.bookingId, bookingId),
        eq(seriesAutoBookingDates.state, 'booked'),
      ),
    )
  return row !== undefined
}
