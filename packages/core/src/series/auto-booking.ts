import {
  and,
  asc,
  bookings,
  db as defaultDb,
  eq,
  events,
  eventSeries,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  seriesAutoBookingDates,
  seriesAutoBookings,
  sql,
  subscriptions,
  type Booking,
  type Event,
  type SeriesAutoBooking,
} from '@volley-time/db'

import { AUDIT_ACTIONS } from '../audit/actions'
import { auditService } from '../audit/service'
import {
  autoBookingsUsed,
  autoBookSeriesDate,
  isSeriesDateOpen,
  type SeriesAutoBookFn,
} from '../bookings/series-auto'
import { bookingService } from '../bookings/service'
import { EventNotFoundError } from '../events/errors'
import { dispatchNotifications } from '../notifier/collect'
import type { PendingNotification } from '../notifier/types'
import { orgNotDeletedSql } from '../organization-lifecycle/live'
import { organizationService } from '../organizations/service'
import { getDb, inTransaction, systemContext, type ServiceContext } from '../shared/context'
import { SubscriptionNotFoundError } from '../subscriptions/errors'

import {
  SeriesAutoBookingClosedError,
  SeriesAutoBookingDisabledError,
  SeriesAutoBookingNotSubscribedError,
  SeriesNotFoundError,
} from './errors'
import {
  AutoBookingLimitInput,
  SkipAutoBookingDateInput,
  SubscribeAutoBookingInput,
  type AutoBookingLimitInput as LimitInput,
  type SkipAutoBookingDateInput as SkipInput,
  type SubscribeAutoBookingInput as SubscribeInput,
} from './schemas'

/** Итог даты для игрока: `pending` — ещё не обработана (не открыта, лимит исчерпан). */
export type AutoBookingDateState = 'pending' | 'booked' | 'skipped' | 'failed'

export interface AutoBookingDateView {
  eventId: number
  seriesDate: string
  startsAt: Date
  bookingOpensAt: Date | null
  eventStatus: Event['status']
  state: AutoBookingDateState
  /**
   * Запись игрока на дату: созданная автозаписью (у пропущенной после записи — снятая) или, при
   * `manual`, его собственная действующая запись.
   */
  bookingId: number | null
  bookingStatus: Booking['status'] | null
  /** Код отказа сервиса записи у `failed`. */
  reason: string | null
  /** Дата открыта, а лимит автозаписей уже исчерпан: остаётся обычная запись. */
  limitReached: boolean
  /**
   * Игрок записан на дату не автозаписью (сам или после отмены автозаписи): `state` — `booked`.
   * «Вернуть» её не меняет, «Пропустить» отменяет по обычным правилам отмены.
   */
  manual: boolean
}

/** Автозапись серии глазами игрока (GET/PUT/DELETE …/series/{id}/auto-booking, 30.3.2). */
export interface MyAutoBookingView {
  seriesId: number
  /** Организатор задал лимит — подписка возможна. */
  enabled: boolean
  limit: number | null
  subscription: {
    method: SeriesAutoBooking['method']
    subscriptionId: number | null
    createdAt: Date
  } | null
  /** Ближайшие даты серии: опубликованные или закрытые, ещё не начавшиеся. */
  dates: AutoBookingDateView[]
}

const bookAsSubscriber =
  (orgId: number, eventId: number): SeriesAutoBookFn =>
  (ctx, input) =>
    bookingService.book(ctx, orgId, eventId, input, { seriesAutoBooking: false })

async function readSeries(ctx: ServiceContext, orgId: number, seriesId: number) {
  const [series] = await getDb(ctx)
    .select({ id: eventSeries.id, limit: eventSeries.autoBookingLimit })
    .from(eventSeries)
    .where(and(eq(eventSeries.id, seriesId), eq(eventSeries.organizationId, orgId)))
  if (!series) throw new SeriesNotFoundError(seriesId)
  return series
}

async function mySubscription(ctx: ServiceContext, seriesId: number) {
  const [sub] = await getDb(ctx)
    .select()
    .from(seriesAutoBookings)
    .where(
      and(eq(seriesAutoBookings.seriesId, seriesId), eq(seriesAutoBookings.userId, ctx.userId)),
    )
  return sub ?? null
}

/** Ближайшие даты серии, по которым ещё возможна запись или её снятие. */
async function upcomingDates(ctx: ServiceContext, seriesId: number) {
  return getDb(ctx)
    .select()
    .from(events)
    .where(
      and(
        eq(events.seriesId, seriesId),
        inArray(events.status, ['published', 'closed']),
        gt(events.startsAt, sql`now()`),
      ),
    )
    .orderBy(asc(events.seriesDate), asc(events.id))
}

/** Advisory-lock дат в порядке `(series_date, id)` — тот же порядок, что у правок и отмены серии. */
/** Действующие (не отменённые) записи игрока на даты: eventId → запись. */
async function activeBookingsOf(ctx: ServiceContext, eventIds: number[]) {
  if (eventIds.length === 0) return new Map<number, Booking>()
  const rows = await getDb(ctx)
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.userId, ctx.userId),
        inArray(bookings.eventId, eventIds),
        ne(bookings.status, 'cancelled'),
      ),
    )
  return new Map(rows.map((b) => [b.eventId, b]))
}

async function lockEvents(ctx: ServiceContext, rows: readonly { id: number }[]) {
  for (const row of rows) await getDb(ctx).execute(sql`SELECT pg_advisory_xact_lock(${row.id})`)
}

async function view(
  ctx: ServiceContext,
  orgId: number,
  seriesId: number,
): Promise<MyAutoBookingView> {
  const db = getDb(ctx)
  const series = await readSeries(ctx, orgId, seriesId)
  const sub = await mySubscription(ctx, seriesId)
  const dates = await upcomingDates(ctx, seriesId)
  const rows =
    sub && dates.length > 0
      ? await db
          .select({
            eventId: seriesAutoBookingDates.eventId,
            state: seriesAutoBookingDates.state,
            bookingId: seriesAutoBookingDates.bookingId,
            reason: seriesAutoBookingDates.reason,
            bookingStatus: bookings.status,
          })
          .from(seriesAutoBookingDates)
          .leftJoin(bookings, eq(bookings.id, seriesAutoBookingDates.bookingId))
          .where(
            and(
              eq(seriesAutoBookingDates.autoBookingId, sub.id),
              inArray(
                seriesAutoBookingDates.eventId,
                dates.map((d) => d.id),
              ),
            ),
          )
      : []
  const byEvent = new Map(rows.map((r) => [r.eventId, r]))
  const active = sub
    ? await activeBookingsOf(
        ctx,
        dates.map((d) => d.id),
      )
    : new Map<number, Booking>()
  const out: AutoBookingDateView[] = []
  for (const d of dates) {
    const row = byEvent.get(d.id)
    const mine = active.get(d.id)
    // действующая запись не автозаписью — дата показывается как записанная игроком
    const manual = mine !== undefined && !(row?.state === 'booked' && row.bookingId === mine.id)
    const limitReached =
      !row &&
      series.limit !== null &&
      (await isSeriesDateOpen(ctx, d)) &&
      (await autoBookingsUsed(ctx, d.id)) >= series.limit
    out.push({
      eventId: d.id,
      seriesDate: d.seriesDate!,
      startsAt: d.startsAt,
      bookingOpensAt: d.bookingOpensAt,
      eventStatus: d.status,
      state: manual ? 'booked' : ((row?.state as AutoBookingDateState | undefined) ?? 'pending'),
      bookingId: manual ? mine.id : (row?.bookingId ?? null),
      bookingStatus: manual ? mine.status : (row?.bookingStatus ?? null),
      reason: manual ? null : (row?.reason ?? null),
      limitReached: !manual && limitReached,
      manual,
    })
  }
  return {
    seriesId,
    enabled: series.limit !== null,
    limit: series.limit,
    subscription: sub
      ? { method: sub.method, subscriptionId: sub.subscriptionId, createdAt: sub.createdAt }
      : null,
    dates: out,
  }
}

/** Перечитать дату под lock и записать подписчиков, если она открыта. */
async function processLocked(ctx: ServiceContext, orgId: number, eventId: number) {
  const [event] = await getDb(ctx).select().from(events).where(eq(events.id, eventId))
  if (!event || event.organizationId !== orgId) return 0
  return autoBookSeriesDate(ctx, event, bookAsSubscriber(orgId, eventId))
}

/**
 * Автозапись на серию (30.3.2, M-30). Подписка игрока и лимит организатора; сами записи создаёт
 * `autoBookSeriesDate` через `bookingService.book` — деньги, абонемент и баланс событий те же, что у
 * ручной записи. Все изменения дат — под advisory-lock события.
 */
export const seriesAutoBookingService = {
  async getMine(ctx: ServiceContext, orgId: number, seriesId: number): Promise<MyAutoBookingView> {
    return view(ctx, orgId, seriesId)
  },

  /**
   * Включить автозапись игрока (ctx.userId) на серию или сменить способ оплаты. Нужен лимит
   * организатора. Абонемент — только свой в этой группе (чужой неотличим от несуществующего).
   * Уже открытые даты записываются сразу, тем же проходом и порядком подписчиков, что при открытии.
   */
  async subscribe(
    ctx: ServiceContext,
    orgId: number,
    seriesId: number,
    input: SubscribeInput,
  ): Promise<MyAutoBookingView> {
    const data = SubscribeAutoBookingInput.parse(input)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const series = await readSeries(tx, orgId, seriesId)
      if (series.limit === null) throw new SeriesAutoBookingDisabledError()
      if (data.method === 'subscription')
        await organizationService.requireSubscriptionsEnabled(tx, orgId)
      if (data.subscriptionId !== undefined) {
        const [own] = await db
          .select({ id: subscriptions.id })
          .from(subscriptions)
          .where(
            and(
              eq(subscriptions.id, data.subscriptionId),
              eq(subscriptions.userId, tx.userId),
              eq(subscriptions.organizationId, orgId),
            ),
          )
        if (!own) throw new SubscriptionNotFoundError(data.subscriptionId)
      }
      const subscriptionId = data.method === 'subscription' ? (data.subscriptionId ?? null) : null
      await db
        .insert(seriesAutoBookings)
        .values({
          organizationId: orgId,
          seriesId,
          userId: tx.userId,
          method: data.method,
          subscriptionId,
        })
        .onConflictDoUpdate({
          target: [seriesAutoBookings.seriesId, seriesAutoBookings.userId],
          set: { method: data.method, subscriptionId },
        })
      await auditService.record(tx, {
        organizationId: orgId,
        action: AUDIT_ACTIONS.SERIES_AUTO_BOOKING_SUBSCRIBED,
        entityType: 'event_series',
        entityId: seriesId,
        newValue: { method: data.method, subscriptionId },
      })
      const dates = await upcomingDates(tx, seriesId)
      await lockEvents(tx, dates)
      for (const d of dates) await processLocked(tx, orgId, d.id)
      return view(tx, orgId, seriesId)
    })
  },

  /** Выключить автозапись: созданные записи остаются обычными записями игрока. Повтор — no-op. */
  async unsubscribe(
    ctx: ServiceContext,
    orgId: number,
    seriesId: number,
  ): Promise<MyAutoBookingView> {
    return inTransaction(ctx, async (tx) => {
      await readSeries(tx, orgId, seriesId)
      const removed = await getDb(tx)
        .delete(seriesAutoBookings)
        .where(
          and(eq(seriesAutoBookings.seriesId, seriesId), eq(seriesAutoBookings.userId, tx.userId)),
        )
        .returning({ id: seriesAutoBookings.id })
      if (removed.length > 0) {
        await auditService.record(tx, {
          organizationId: orgId,
          action: AUDIT_ACTIONS.SERIES_AUTO_BOOKING_UNSUBSCRIBED,
          entityType: 'event_series',
          entityId: seriesId,
        })
      }
      return view(tx, orgId, seriesId)
    })
  },

  /**
   * «Пропустить» (`skipped: true`) / «Вернуть» дату серии. Пропуск до открытия — дата не
   * обрабатывается; после автозаписи — запись снимается без штрафа (`waivePolicy`: без запрета
   * отмены и срока группы; неоплаченные места отменяются, занятия абонемента возвращаются), пока
   * запись на дату не закрыта, иначе `series.auto_booking_closed`; собственная запись игрока
   * отменяется по обычным правилам. «Вернуть» снимает пропуск, отказ или обычную отмену автозаписи:
   * открытая дата записывается сразу (в порядке подписчиков и в пределах лимита); если игрок уже
   * записан — ничего не меняется.
   */
  async setDateSkipped(
    ctx: ServiceContext,
    orgId: number,
    seriesId: number,
    input: SkipInput,
  ): Promise<MyAutoBookingView> {
    const data = SkipAutoBookingDateInput.parse(input)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      await readSeries(tx, orgId, seriesId)
      await db.execute(sql`SELECT pg_advisory_xact_lock(${data.eventId})`)
      const [event] = await db
        .select()
        .from(events)
        .where(
          and(
            eq(events.id, data.eventId),
            eq(events.organizationId, orgId),
            eq(events.seriesId, seriesId),
          ),
        )
      if (!event) throw new EventNotFoundError(data.eventId)
      const sub = await mySubscription(tx, seriesId)
      if (!sub) throw new SeriesAutoBookingNotSubscribedError()
      if (!['published', 'closed'].includes(event.status) || event.startsAt <= new Date())
        throw new SeriesAutoBookingClosedError()
      const [row] = await db
        .select()
        .from(seriesAutoBookingDates)
        .where(
          and(
            eq(seriesAutoBookingDates.autoBookingId, sub.id),
            eq(seriesAutoBookingDates.eventId, event.id),
          ),
        )

      const mine = (await activeBookingsOf(tx, [event.id])).get(event.id)

      if (data.skipped) {
        if (row?.state === 'skipped' && !mine) return view(tx, orgId, seriesId)
        if (mine) {
          // без политики — только настоящая автозапись и только пока запись открыта; запись игрока
          // (сам или после обычной отмены автозаписи) отменяется по обычным правилам
          const auto = row?.state === 'booked' && row.bookingId === mine.id
          if (auto && !(await isSeriesDateOpen(tx, event))) throw new SeriesAutoBookingClosedError()
          await bookingService.cancel(tx, mine.id, { waivePolicy: auto })
        }
        await db
          .insert(seriesAutoBookingDates)
          .values({
            autoBookingId: sub.id,
            eventId: event.id,
            state: 'skipped',
            bookingId: row?.bookingId ?? null,
          })
          .onConflictDoUpdate({
            target: [seriesAutoBookingDates.autoBookingId, seriesAutoBookingDates.eventId],
            set: { state: 'skipped', reason: null, updatedAt: new Date() },
          })
        return view(tx, orgId, seriesId)
      }

      // игрок уже записан (автозаписью или сам) — «Вернуть» ничего не меняет
      if (mine) return view(tx, orgId, seriesId)
      // пропуск, отказ или отмена автозаписи (решение владельца 2026-11-29, п. 2): строка лимита
      // освобождается, и дата записывается заново обычным сервисом записи в пределах лимита — все
      // его проверки (членство, блокировка, места) действуют
      if (row) {
        await db
          .delete(seriesAutoBookingDates)
          .where(
            and(
              eq(seriesAutoBookingDates.autoBookingId, sub.id),
              eq(seriesAutoBookingDates.eventId, event.id),
            ),
          )
      }
      await processLocked(tx, orgId, event.id)
      return view(tx, orgId, seriesId)
    })
  },

  /**
   * Лимит автозаписей на дату серии (организатор): сколько подписчиков в порядке подписки получают
   * место при открытии; остальные записываются как все. `null` выключает автозапись (подписки
   * сохраняются). Поднятый лимит дописывает ожидающих подписчиков на открытых датах при следующем
   * проходе планировщика или записи.
   */
  async setLimit(
    ctx: ServiceContext,
    orgId: number,
    seriesId: number,
    input: LimitInput,
  ): Promise<{ limit: number | null; subscribers: number }> {
    const { limit } = AutoBookingLimitInput.parse(input)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const [series] = await db
        .select({ limit: eventSeries.autoBookingLimit })
        .from(eventSeries)
        .where(and(eq(eventSeries.id, seriesId), eq(eventSeries.organizationId, orgId)))
        .for('update')
      if (!series) throw new SeriesNotFoundError(seriesId)
      if (series.limit !== limit) {
        await db
          .update(eventSeries)
          .set({ autoBookingLimit: limit, updatedAt: new Date() })
          .where(eq(eventSeries.id, seriesId))
        await auditService.record(tx, {
          organizationId: orgId,
          action: AUDIT_ACTIONS.SERIES_AUTO_BOOKING_LIMIT_UPDATED,
          entityType: 'event_series',
          entityId: seriesId,
          oldValue: { limit: series.limit },
          newValue: { limit },
        })
      }
      const [count] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(seriesAutoBookings)
        .where(eq(seriesAutoBookings.seriesId, seriesId))
      return { limit, subscribers: count?.n ?? 0 }
    })
  },
}

/**
 * Шаг планировщика (30.3.2): открытые даты серий с лимитом, у которых есть подписчики без итога, —
 * каждая в своей транзакции под advisory-lock события; уведомления подписчиков — после коммита.
 * Запись открылась по `booking_opens_at` или публикацией черновика — дата попадает сюда на ближайшем
 * проходе (раньше — если кто-то записывается вручную: автозапись идёт перед ним). Возвращает число
 * созданных записей.
 */
export async function autoBookOpenSeriesDates(now: Date, limit = 100): Promise<number> {
  const due = await defaultDb
    .select({ id: events.id, organizationId: events.organizationId })
    .from(events)
    .innerJoin(eventSeries, eq(eventSeries.id, events.seriesId))
    .where(
      and(
        isNotNull(eventSeries.autoBookingLimit),
        eq(events.status, 'published'),
        gt(events.startsAt, now),
        or(isNull(events.bookingOpensAt), lte(events.bookingOpensAt, now)),
        isNull(events.pricingSettledAt),
        orgNotDeletedSql(events.organizationId),
        sql`EXISTS (SELECT 1 FROM ${seriesAutoBookings} a WHERE a.series_id = ${eventSeries.id}
          AND NOT EXISTS (SELECT 1 FROM ${seriesAutoBookingDates} d
            WHERE d.auto_booking_id = a.id AND d.event_id = ${events.id}))`,
        sql`(SELECT count(*) FROM ${seriesAutoBookingDates} d WHERE d.event_id = ${events.id}
          AND d.booking_id IS NOT NULL) < ${eventSeries.autoBookingLimit}`,
      ),
    )
    .orderBy(asc(events.startsAt), asc(events.id))
    .limit(limit)
  let total = 0
  for (const row of due) {
    const notifications: PendingNotification[] = []
    try {
      total += await defaultDb.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${row.id})`)
        return processLocked({ ...systemContext(tx), notifications }, row.organizationId, row.id)
      })
    } catch (e) {
      // сбой одной даты не останавливает остальные; дата вернётся на следующем проходе
      console.error('[scheduler] series auto booking failed', { eventId: row.id, error: e })
      continue
    }
    await dispatchNotifications(notifications).catch(() => 0)
  }
  return total
}
