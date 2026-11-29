import {
  and,
  bookings,
  closeDb,
  db,
  eq,
  events,
  organizationMembers,
  organizations,
  payments,
  seriesAutoBookingDates,
  subscriptions,
  users,
} from '@volley-time/db'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { addDays, futureMonday } from '../__tests__/series-dates'
import { bookingService } from '../bookings/service'
import { excludeMember } from '../members/exclude'
import { memberService } from '../members/service'
import { notificationsCommitted } from '../notifier/collect'
import type { PendingNotification } from '../notifier/types'
import { organizationService } from '../organizations/service'
import { planService } from '../subscription-plans/service'

import { autoBookOpenSeriesDates, seriesAutoBookingService } from './auto-booking'
import { seriesService } from './service'

/**
 * Task 30.3.2 (M-30): автозапись на серию. Запись создаётся при открытии даты, до общей очереди,
 * тем же сервисом записи; «Пропустить / Вернуть» дату; лимит автозаписей на дату задаёт организатор.
 */
const BASE = futureMonday(3)
let ownerId: number
let orgId: number
let seq = 0
const previousBalance = process.env.EVENT_BALANCE_ENFORCED

async function newUser(tag: string) {
  const [u] = await db
    .insert(users)
    .values({ email: `sab-${tag}-${Math.random()}@t.by`, name: tag })
    .returning()
  return u!.id
}

async function player(tag: string) {
  const id = await newUser(tag)
  await memberService.add({ userId: ownerId }, { organizationId: orgId, userId: id })
  return id
}

/** Активный абонемент игрока на 4 занятия. */
async function activeSubscription(userId: number) {
  await db
    .update(organizations)
    .set({ subscriptionsEnabled: true })
    .where(eq(organizations.id, orgId))
  const plan = await planService.create(
    { userId: ownerId },
    { organizationId: orgId, name: `P-${seq++}`, totalSessions: 4, price: 4000 },
  )
  const [sub] = await db
    .insert(subscriptions)
    .values({
      organizationId: orgId,
      userId,
      planId: plan.id,
      totalSessions: 4,
      status: 'active',
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
    })
    .returning()
  return sub!.id
}

async function usedSessions(subscriptionId: number) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId))
  return row!.usedSessions
}

async function createSeries(extra: Record<string, unknown> = {}, count = 3) {
  const { series, events: dates } = await seriesService.create({ userId: ownerId }, orgId, {
    rule: { freq: 'weekly', weekdays: [3], startDate: BASE, count },
    template: { title: 'Среда', startTime: '19:00', durationMinutes: 120, capacity: 12, ...extra },
    idempotencyKey: `sab-key-${Date.now()}-${seq++}`,
  })
  return { seriesId: series.id, eventIds: dates.map((d) => d.id) }
}

const setLimit = (seriesId: number, limit: number | null) =>
  seriesAutoBookingService.setLimit({ userId: ownerId }, orgId, seriesId, { limit })

const subscribe = (userId: number, seriesId: number, method = 'free', subscriptionId?: number) =>
  seriesAutoBookingService.subscribe({ userId }, orgId, seriesId, {
    method: method as 'free',
    ...(subscriptionId ? { subscriptionId } : {}),
  })

const skip = (userId: number, seriesId: number, eventId: number, skipped = true) =>
  seriesAutoBookingService.setDateSkipped({ userId }, orgId, seriesId, { eventId, skipped })

/** Запись на дату ещё не открыта: время открытия в будущем. */
const closeUntilLater = (eventId: number) =>
  db
    .update(events)
    .set({ bookingOpensAt: new Date(Date.now() + 3600_000) })
    .where(eq(events.id, eventId))
/** Наступило время открытия записи. */
const open = (eventId: number) =>
  db
    .update(events)
    .set({ bookingOpensAt: new Date(Date.now() - 60_000) })
    .where(eq(events.id, eventId))

async function bookingsOf(eventId: number) {
  return db.select().from(bookings).where(eq(bookings.eventId, eventId))
}

async function bookingOf(eventId: number, userId: number) {
  const [b] = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.eventId, eventId), eq(bookings.userId, userId)))
  return b
}

const codeOf = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string; name?: string }) =>
      e.code ?? (e.name === 'ZodError' ? 'ZodError' : String(e)),
  )

beforeEach(async () => {
  process.env.EVENT_BALANCE_ENFORCED = 'false'
  await db.delete(organizations)
  await db.delete(users)
  ownerId = await newUser('owner')
  orgId = (await organizationService.create({ userId: ownerId }, { name: 'Auto series' })).id
})

afterEach(() => {
  if (previousBalance === undefined) delete process.env.EVENT_BALANCE_ENFORCED
  else process.env.EVENT_BALANCE_ENFORCED = previousBalance
})

afterAll(async () => {
  await db.delete(organizations)
  await db.delete(users)
  await closeDb()
})

describe('series auto booking (30.3.2)', () => {
  it('subscription needs the organizer limit; the limit is validated', async () => {
    const { seriesId } = await createSeries()
    const p = await player('p')
    expect(await codeOf(subscribe(p, seriesId))).toBe('series.auto_booking_disabled')
    expect(await codeOf(setLimit(seriesId, 0))).toBe('ZodError')
    expect(await codeOf(setLimit(seriesId, 501))).toBe('ZodError')
    expect(await setLimit(seriesId, 4)).toMatchObject({ limit: 4, subscribers: 0 })
    expect((await seriesService.get({ userId: ownerId }, orgId, seriesId)).series).toMatchObject({
      autoBookingLimit: 4,
    })
  })

  it('subscribing books already open dates through the booking service', async () => {
    const { seriesId, eventIds } = await createSeries()
    await setLimit(seriesId, 4)
    const p = await player('p')
    const view = await subscribe(p, seriesId)
    expect(view.subscription).toMatchObject({ method: 'free' })
    expect(view.dates.map((d) => d.state)).toEqual(['booked', 'booked', 'booked'])
    for (const id of eventIds) expect((await bookingOf(id, p))?.status).toBe('confirmed')
    // повторная подписка и повторный проход ничего не дублируют
    await subscribe(p, seriesId)
    expect(await autoBookOpenSeriesDates(new Date())).toBe(0)
    for (const id of eventIds) expect(await bookingsOf(id)).toHaveLength(1)
  })

  it('on opening, subscribers are booked before the general queue', async () => {
    const { seriesId, eventIds } = await createSeries({ capacity: 1 }, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 2)
    const sub = await player('sub')
    const rival = await player('rival')
    const view = await subscribe(sub, seriesId)
    expect(view.dates[0]).toMatchObject({ eventId: date, state: 'pending' })
    expect(await bookingsOf(date)).toHaveLength(0)
    await open(date)
    // первый ручной запрос после открытия: автозапись — раньше него, под тем же lock события
    const rivalBooking = await bookingService.book({ userId: rival }, orgId, date, {
      method: 'free',
    })
    expect(rivalBooking.status).toBe('waitlisted')
    expect((await bookingOf(date, sub))?.status).toBe('confirmed')
  })

  it('the scheduler books a date when it opens; repeat and re-open do not duplicate', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 3)
    const a = await player('a')
    await subscribe(a, seriesId)
    expect(await autoBookOpenSeriesDates(new Date())).toBe(0)
    await open(date)
    expect(await autoBookOpenSeriesDates(new Date())).toBe(1)
    expect(await autoBookOpenSeriesDates(new Date())).toBe(0)
    // игрок отменил сам — повторное открытие (closed → published) не записывает снова
    const b = (await bookingOf(date, a))!
    await bookingService.cancel({ userId: a }, b.id)
    await db.update(events).set({ status: 'closed' }).where(eq(events.id, date))
    await db.update(events).set({ status: 'published' }).where(eq(events.id, date))
    expect(await autoBookOpenSeriesDates(new Date())).toBe(0)
    expect((await bookingOf(date, a))?.status).toBe('cancelled')
  })

  it('limit: the first subscribers by order are booked, the rest use the usual booking', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 1)
    const first = await player('first')
    const second = await player('second')
    await subscribe(first, seriesId)
    await subscribe(second, seriesId)
    await open(date)
    await autoBookOpenSeriesDates(new Date())
    expect((await bookingOf(date, first))?.status).toBe('confirmed')
    expect(await bookingOf(date, second)).toBeUndefined()
    const view = await seriesAutoBookingService.getMine({ userId: second }, orgId, seriesId)
    expect(view.dates[0]).toMatchObject({ state: 'pending', limitReached: true })
    // обычная запись для остальных
    expect(
      (await bookingService.book({ userId: second }, orgId, date, { method: 'free' })).status,
    ).toBe('confirmed')
    // поднятый лимит не дублирует уже записанного вручную
    await setLimit(seriesId, 5)
    await autoBookOpenSeriesDates(new Date())
    expect(await bookingsOf(date)).toHaveLength(2)
  })

  it('a full date is not auto-booked into the waitlist', async () => {
    const { seriesId, eventIds } = await createSeries({ capacity: 1 }, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 5)
    const a = await player('a')
    const b = await player('b')
    await subscribe(a, seriesId)
    await subscribe(b, seriesId)
    await open(date)
    await autoBookOpenSeriesDates(new Date())
    expect((await bookingOf(date, a))?.status).toBe('confirmed')
    expect(await bookingOf(date, b)).toBeUndefined()
    const view = await seriesAutoBookingService.getMine({ userId: b }, orgId, seriesId)
    expect(view.dates[0]).toMatchObject({ state: 'failed', reason: 'series.auto_booking_full' })
  })

  it('skip before opening: the date is not booked; return books it', async () => {
    const { seriesId, eventIds } = await createSeries({}, 2)
    await closeUntilLater(eventIds[0]!)
    await closeUntilLater(eventIds[1]!)
    await setLimit(seriesId, 3)
    const p = await player('p')
    await subscribe(p, seriesId)
    await skip(p, seriesId, eventIds[0]!)
    await open(eventIds[0]!)
    await open(eventIds[1]!)
    await autoBookOpenSeriesDates(new Date())
    expect(await bookingOf(eventIds[0]!, p)).toBeUndefined()
    expect((await bookingOf(eventIds[1]!, p))?.status).toBe('confirmed')
    const view = await skip(p, seriesId, eventIds[0]!, false)
    expect(view.dates.map((d) => d.state)).toEqual(['booked', 'booked'])
    expect((await bookingOf(eventIds[0]!, p))?.status).toBe('confirmed')
  })

  it('skip after auto booking, before closing: no penalty even when cancellation is forbidden', async () => {
    const { seriesId, eventIds } = await createSeries({ price: 1500 }, 1)
    const date = eventIds[0]!
    await db
      .update(events)
      .set({ cancellationAllowed: false, cancellationDeadlineHours: 24 * 365 })
      .where(eq(events.id, date))
    await setLimit(seriesId, 2)
    const p = await player('p')
    await subscribe(p, seriesId, 'cash')
    const booked = (await bookingOf(date, p))!
    expect(booked.status).toBe('pending_payment')
    // обычная отмена игроком запрещена политикой события
    expect(await codeOf(bookingService.cancel({ userId: p }, booked.id))).toBe(
      'booking.cancellation_not_allowed',
    )
    const view = await skip(p, seriesId, date)
    expect(view.dates[0]).toMatchObject({ state: 'skipped' })
    expect((await bookingOf(date, p))?.status).toBe('cancelled')
    const rows = await db.select().from(payments).where(eq(payments.bookingId, booked.id))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((x) => x.status === 'cancelled')).toBe(true)
    // пропуск не повторяет автозапись на проходе
    await autoBookOpenSeriesDates(new Date())
    expect((await bookingOf(date, p))?.status).toBe('cancelled')
  })

  it('skip after closing is refused; the booking stays', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 2)
    const p = await player('p')
    await subscribe(p, seriesId)
    await db.update(events).set({ status: 'closed' }).where(eq(events.id, date))
    expect(await codeOf(skip(p, seriesId, date))).toBe('series.auto_booking_closed')
    expect((await bookingOf(date, p))?.status).toBe('confirmed')
  })

  it('a subscription session is spent like a manual booking and returned on skip', async () => {
    const { seriesId, eventIds } = await createSeries({ price: 1500 }, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 2)
    const p = await player('p')
    const subId = await activeSubscription(p)
    await subscribe(p, seriesId, 'subscription', subId)
    expect(await bookingOf(date, p)).toMatchObject({ status: 'confirmed', subscriptionId: subId })
    expect(await usedSessions(subId)).toBe(1)
    await skip(p, seriesId, date)
    expect(await usedSessions(subId)).toBe(0)
  })

  it('a blocked player is not booked and does not use the limit', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 1)
    const gone = await player('gone')
    const next = await player('next')
    await subscribe(gone, seriesId)
    await subscribe(next, seriesId)
    await db
      .update(organizationMembers)
      .set({ status: 'blocked' })
      .where(
        and(eq(organizationMembers.organizationId, orgId), eq(organizationMembers.userId, gone)),
      )
    await open(date)
    await autoBookOpenSeriesDates(new Date())
    expect(await bookingOf(date, gone)).toBeUndefined()
    expect((await bookingOf(date, next))?.status).toBe('confirmed')
    const rows = await db.select().from(seriesAutoBookingDates)
    expect(rows.find((r) => r.state === 'failed')?.reason).toBe('booking.event_not_bookable')
  })

  it('cancelled dates are not booked', async () => {
    const { seriesId, eventIds } = await createSeries({}, 2)
    await setLimit(seriesId, 2)
    await seriesService.cancel({ userId: ownerId }, orgId, seriesId, { from: addDays(BASE, 9) })
    const p = await player('p')
    const view = await subscribe(p, seriesId)
    expect(view.dates).toHaveLength(1)
    expect((await bookingOf(eventIds[0]!, p))?.status).toBe('confirmed')
    expect(await bookingOf(eventIds[1]!, p)).toBeUndefined()
  })

  it('unsubscribe keeps created bookings and stops future auto booking', async () => {
    const { seriesId, eventIds } = await createSeries({}, 2)
    await closeUntilLater(eventIds[1]!)
    await setLimit(seriesId, 2)
    const p = await player('p')
    await subscribe(p, seriesId)
    const view = await seriesAutoBookingService.unsubscribe({ userId: p }, orgId, seriesId)
    expect(view.subscription).toBeNull()
    await open(eventIds[1]!)
    await autoBookOpenSeriesDates(new Date())
    expect((await bookingOf(eventIds[0]!, p))?.status).toBe('confirmed')
    expect(await bookingOf(eventIds[1]!, p)).toBeUndefined()
  })

  it('concurrent opening: scheduler passes and manual bookings create one auto booking', async () => {
    const { seriesId, eventIds } = await createSeries({ capacity: 2 }, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 1)
    const sub = await player('sub')
    const rivals = [await player('r1'), await player('r2')]
    await subscribe(sub, seriesId)
    await open(date)
    const results = await Promise.allSettled([
      autoBookOpenSeriesDates(new Date()),
      autoBookOpenSeriesDates(new Date()),
      ...rivals.map((r) => bookingService.book({ userId: r }, orgId, date, { method: 'free' })),
    ])
    expect(results.map((r) => r.status)).toEqual(Array(4).fill('fulfilled'))
    const rows = await bookingsOf(date)
    expect(rows.filter((b) => b.userId === sub)).toHaveLength(1)
    expect((await bookingOf(date, sub))?.status).toBe('confirmed')
    expect(rows.filter((b) => b.status === 'confirmed')).toHaveLength(2)
    expect(rows.filter((b) => b.status === 'waitlisted')).toHaveLength(1)
  })

  it('IDOR: foreign group, foreign subscription and dates of another series are unreachable', async () => {
    const { seriesId } = await createSeries({}, 1)
    const other = await createSeries({}, 1)
    await setLimit(seriesId, 2)
    const p = await player('p')
    const stranger = await player('stranger')
    const foreignSub = await activeSubscription(stranger)
    expect(await codeOf(subscribe(p, seriesId, 'subscription', foreignSub))).toBe(
      'subscription.not_found',
    )
    await subscribe(p, seriesId)
    expect(await codeOf(skip(p, seriesId, other.eventIds[0]!))).toBe('event.not_found')
    expect(await codeOf(skip(stranger, seriesId, other.eventIds[0]!))).toBe('event.not_found')
    const foreignOrg = (await organizationService.create({ userId: ownerId }, { name: 'Other' })).id
    expect(
      await codeOf(seriesAutoBookingService.getMine({ userId: p }, foreignOrg, seriesId)),
    ).toBe('series.not_found')
    expect(
      await codeOf(
        seriesAutoBookingService.setLimit({ userId: ownerId }, foreignOrg, seriesId, { limit: 3 }),
      ),
    ).toBe('series.not_found')
  })

  it('a pending subscriber booking by hand before the scheduler gets exactly one booking', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 10)
    const sub = await player('sub')
    const other = await player('other')
    await subscribe(sub, seriesId)
    await subscribe(other, seriesId)
    await open(date)
    const own = await bookingService.book({ userId: sub }, orgId, date, { method: 'free' })
    expect(own.status).toBe('confirmed')
    expect((await bookingsOf(date)).filter((b) => b.userId === sub)).toHaveLength(1)
    // остальные подписчики при большом лимите записаны тем же проходом
    expect((await bookingOf(date, other))?.status).toBe('confirmed')
    // ручная запись снимает подписчика с ожидания: проход ничего не добавляет
    const view = await seriesAutoBookingService.getMine({ userId: sub }, orgId, seriesId)
    expect(view.dates[0]?.state).not.toBe('pending')
    await autoBookOpenSeriesDates(new Date())
    expect(await bookingsOf(date)).toHaveLength(2)
  })

  it('a refused manual booking of another player keeps the auto bookings', async () => {
    const { seriesId, eventIds } = await createSeries({ price: 1500 }, 2)
    const [first, second] = eventIds as [number, number]
    await closeUntilLater(first)
    await closeUntilLater(second)
    await setLimit(seriesId, 5)
    const sub = await player('sub')
    await subscribe(sub, seriesId, 'cash')
    await open(first)
    await open(second)
    const outsider = await newUser('outsider')
    expect(
      await codeOf(bookingService.book({ userId: outsider }, orgId, first, { method: 'cash' })),
    ).toBe('booking.event_not_bookable')
    expect((await bookingOf(first, sub))?.status).toBe('pending_payment')
    const rival = await player('rival')
    expect(
      await codeOf(bookingService.book({ userId: rival }, orgId, second, { method: 'free' })),
    ).toBe('booking.method_not_allowed')
    expect((await bookingOf(second, sub))?.status).toBe('pending_payment')
  })

  it('a refused manual booking on a full date keeps the auto booking', async () => {
    const { seriesId, eventIds } = await createSeries({ capacity: 1 }, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 5)
    const sub = await player('sub')
    await subscribe(sub, seriesId)
    await open(date)
    const rival = await player('rival')
    await bookingService.book({ userId: rival }, orgId, date, { method: 'free' })
    // повторная запись того же игрока отклоняется — автозапись остаётся
    expect(
      await codeOf(bookingService.book({ userId: rival }, orgId, date, { method: 'free' })),
    ).toBe('booking.already_booked')
    expect((await bookingOf(date, sub))?.status).toBe('confirmed')
  })

  it('skip does not waive the policy for a manual booking that reused the auto booking row', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 2)
    const p = await player('p')
    await subscribe(p, seriesId)
    const auto = (await bookingOf(date, p))!
    await bookingService.cancel({ userId: p }, auto.id)
    const manual = await bookingService.book({ userId: p }, orgId, date, { method: 'free' })
    expect(manual.id).toBe(auto.id)
    await db.update(events).set({ cancellationAllowed: false }).where(eq(events.id, date))
    expect(await codeOf(skip(p, seriesId, date))).toBe('booking.cancellation_not_allowed')
    expect((await bookingOf(date, p))?.status).toBe('confirmed')
  })

  it('a manual booking runs a bounded number of auto bookings; the scheduler does the rest', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 20)
    const subs: number[] = []
    for (let i = 0; i < 7; i++) {
      const id = await player(`s${i}`)
      await subscribe(id, seriesId)
      subs.push(id)
    }
    await open(date)
    const rival = await player('rival')
    await bookingService.book({ userId: rival }, orgId, date, { method: 'free' })
    expect((await bookingsOf(date)).filter((b) => b.userId !== rival)).toHaveLength(5)
    expect(await autoBookOpenSeriesDates(new Date())).toBe(2)
    expect(await bookingsOf(date)).toHaveLength(8)
  })

  it('skip without a subscription is refused', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    await setLimit(seriesId, 2)
    const p = await player('p')
    expect(await codeOf(skip(p, seriesId, eventIds[0]!))).toBe('series.auto_booking_not_subscribed')
  })

  it('a refused manual booking still hands over the committed auto booking notifications', async () => {
    const { seriesId, eventIds } = await createSeries({ price: 1500 }, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 5)
    const sub = await player('sub')
    await subscribe(sub, seriesId, 'cash')
    await open(date)
    const outsider = await newUser('outsider')
    const notifications: PendingNotification[] = []
    const error = await bookingService
      .book({ userId: outsider, notifications }, orgId, date, { method: 'cash' })
      .then(
        () => null,
        (e: unknown) => e,
      )
    expect((error as { code?: string }).code).toBe('booking.event_not_bookable')
    expect(notificationsCommitted(error)).toBe(true)
    expect((await bookingOf(date, sub))?.status).toBe('pending_payment')
    expect(
      notifications.some((n) => n.userId === sub && n.type === 'booking_pending_payment'),
    ).toBe(true)
    expect(
      notifications.some((n) => n.userId === ownerId && n.type === 'payment_pending_organizer'),
    ).toBe(true)
    expect(notifications.some((n) => n.userId === outsider)).toBe(false)
  })

  it('a refused manual booking without auto bookings commits no notifications', async () => {
    const { eventIds } = await createSeries({ price: 1500 }, 1)
    const outsider = await newUser('outsider')
    const error = await bookingService
      .book({ userId: outsider, notifications: [] }, orgId, eventIds[0]!, { method: 'cash' })
      .then(
        () => null,
        (e: unknown) => e,
      )
    expect(notificationsCommitted(error)).toBe(false)
  })

  it('return after a player cancellation books the date again within the limit', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 1)
    const p = await player('p')
    await subscribe(p, seriesId)
    await bookingService.cancel({ userId: p }, (await bookingOf(date, p))!.id)
    const view = await skip(p, seriesId, date, false)
    expect(view.dates[0]).toMatchObject({ state: 'booked' })
    expect((await bookingOf(date, p))?.status).toBe('confirmed')
  })

  it('return after an admin cancellation books the date again', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 1)
    const p = await player('p')
    await subscribe(p, seriesId)
    await bookingService.cancel({ userId: ownerId }, (await bookingOf(date, p))!.id, {
      byAdmin: true,
    })
    expect((await skip(p, seriesId, date, false)).dates[0]).toMatchObject({ state: 'booked' })
    expect((await bookingOf(date, p))?.status).toBe('confirmed')
  })

  it('return for an excluded member is refused by the booking service and books nothing', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 1)
    const p = await player('p')
    await subscribe(p, seriesId)
    const [member] = await db
      .select()
      .from(organizationMembers)
      .where(and(eq(organizationMembers.organizationId, orgId), eq(organizationMembers.userId, p)))
    await excludeMember({ userId: ownerId }, member!.id)
    expect((await bookingOf(date, p))?.status).toBe('cancelled')
    const result = await skip(p, seriesId, date, false).then(
      (v) => v.dates[0]?.state,
      (e: { code?: string }) => e.code,
    )
    expect(result).not.toBe('booked')
    expect((await bookingOf(date, p))?.status).toBe('cancelled')
  })

  it('skip then return after a cancellation behaves like return', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await setLimit(seriesId, 1)
    const p = await player('p')
    await subscribe(p, seriesId)
    await bookingService.cancel({ userId: p }, (await bookingOf(date, p))!.id)
    expect((await skip(p, seriesId, date)).dates[0]).toMatchObject({ state: 'skipped' })
    expect((await skip(p, seriesId, date, false)).dates[0]).toMatchObject({ state: 'booked' })
    expect((await bookingOf(date, p))?.status).toBe('confirmed')
  })

  it('a subscriber booked meanwhile by a parallel manual booking gets the auto booking back', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 5)
    const sub = await player('sub')
    const rival = await player('rival')
    await subscribe(sub, seriesId)
    await open(date)
    const [, own] = await Promise.all([
      bookingService.book({ userId: rival }, orgId, date, { method: 'free' }),
      bookingService.book({ userId: sub }, orgId, date, { method: 'free' }),
    ])
    expect(own.status).toBe('confirmed')
    expect((await bookingsOf(date)).filter((b) => b.userId === sub)).toHaveLength(1)
    expect(own.id).toBe((await bookingOf(date, sub))!.id)
    // тот же итог по порядку: чужая запись уже провела автозапись — своя возвращает её же
    const later = await player('later')
    await subscribe(later, seriesId)
    const second = eventIds[0]!
    expect((await bookingOf(second, later))?.status).toBe('confirmed')
    const again = await bookingService.book({ userId: later }, orgId, second, { method: 'free' })
    expect(again.id).toBe((await bookingOf(second, later))!.id)
  })

  it('a date booked by hand is shown as a manual booking; return keeps it, skip cancels it', async () => {
    const { seriesId, eventIds } = await createSeries({}, 1)
    const date = eventIds[0]!
    await closeUntilLater(date)
    await setLimit(seriesId, 5)
    const p = await player('p')
    await subscribe(p, seriesId)
    await open(date)
    const manual = await bookingService.book({ userId: p }, orgId, date, { method: 'free' })
    const expected = {
      state: 'booked',
      manual: true,
      bookingId: manual.id,
      bookingStatus: 'confirmed',
    }
    let view = await seriesAutoBookingService.getMine({ userId: p }, orgId, seriesId)
    expect(view.dates[0]).toMatchObject(expected)
    view = await skip(p, seriesId, date, false)
    expect(view.dates[0]).toMatchObject(expected)
    expect(await bookingsOf(date)).toHaveLength(1)
    view = await skip(p, seriesId, date)
    expect(view.dates[0]).toMatchObject({ state: 'skipped', manual: false })
    expect((await bookingOf(date, p))?.status).toBe('cancelled')
  })
})
