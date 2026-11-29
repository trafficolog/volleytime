import { memberService, organizationService, seriesService } from '@volley-time/core'
import {
  and,
  bookings,
  closeDb,
  db,
  eq,
  events,
  organizationMembers,
  organizations,
  scheduledJobs,
  users,
} from '@volley-time/db'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

type Body = { data?: { code?: string }; [key: string]: unknown }

const DAY = 86_400_000
const BASE = new Date(Date.now() + 21 * DAY).toISOString().slice(0, 10)

/**
 * Task 30.3.2 (M-30): автозапись на серию по HTTP — роли и контракт для UI (шаг 2): подписка и
 * «Пропустить / Вернуть» — участник группы; лимит — владелец и организатор.
 */
describe('series auto booking API (HTTP integration)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  let ownerId: number
  let organizerId: number
  let playerId: number
  let applicantId: number
  let orgId: number
  let seriesId: number
  let eventIds: number[]
  const previousFlag = process.env.EVENT_BALANCE_ENFORCED
  const base = () => `/api/organizations/${orgId}/series/${seriesId}`

  async function newUser(tag: string) {
    const [u] = await db
      .insert(users)
      .values({ email: `sab-http-${tag}-${Math.random()}@t.by`, name: tag })
      .returning()
    return u!.id
  }

  beforeAll(async () => {
    request = await createTestApi()
  })

  beforeEach(async () => {
    process.env.EVENT_BALANCE_ENFORCED = 'false'
    await db.delete(organizations)
    await db.delete(users)
    ownerId = await newUser('owner')
    organizerId = await newUser('organizer')
    playerId = await newUser('player')
    applicantId = await newUser('applicant')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Auto HTTP' })).id
    await memberService.add(
      { userId: ownerId },
      { organizationId: orgId, userId: organizerId, role: 'organizer' },
    )
    await memberService.add({ userId: ownerId }, { organizationId: orgId, userId: playerId })
    await memberService.add({ userId: ownerId }, { organizationId: orgId, userId: applicantId })
    await db
      .update(organizationMembers)
      .set({ status: 'pending' })
      .where(
        and(
          eq(organizationMembers.organizationId, orgId),
          eq(organizationMembers.userId, applicantId),
        ),
      )
    const created = await seriesService.create({ userId: ownerId }, orgId, {
      rule: { freq: 'weekly', weekdays: [3], startDate: BASE, count: 2 },
      template: { title: 'Среда', startTime: '19:00', durationMinutes: 120, capacity: 12 },
      idempotencyKey: `sab-http-${Date.now()}`,
    })
    seriesId = created.series.id
    eventIds = created.events.map((e) => e.id)
  })

  afterEach(() => {
    if (previousFlag === undefined) delete process.env.EVENT_BALANCE_ENFORCED
    else process.env.EVENT_BALANCE_ENFORCED = previousFlag
  })

  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  it('organizer sets the limit; player and applicant cannot', async () => {
    for (const user of [playerId, applicantId]) {
      const res = await request('PUT', `${base()}/auto-booking-limit`, {
        user,
        body: { limit: 3 },
      })
      expect(res.status, res.text).toBe(403)
    }
    const set = await request('PUT', `${base()}/auto-booking-limit`, {
      user: organizerId,
      body: { limit: 3 },
    })
    expect(set.status, set.text).toBe(200)
    expect(set.body).toEqual({ limit: 3, subscribers: 0 })
    const bad = await request('PUT', `${base()}/auto-booking-limit`, {
      user: ownerId,
      body: { limit: 0 },
    })
    expect(bad.status).toBe(422)
    const view = await request('GET', base(), { user: ownerId })
    expect((view.body as { series: { autoBookingLimit: number } }).series.autoBookingLimit).toBe(3)
  })

  it('player subscribes, sees dates, skips and returns a date, unsubscribes', async () => {
    const disabled = await request('PUT', `${base()}/auto-booking`, {
      user: playerId,
      body: { method: 'free' },
    })
    expect(disabled.status).toBe(409)
    expect((disabled.body as Body).data?.code).toBe('series.auto_booking_disabled')
    await request('PUT', `${base()}/auto-booking-limit`, { user: ownerId, body: { limit: 2 } })

    const on = await request('PUT', `${base()}/auto-booking`, {
      user: playerId,
      body: { method: 'free' },
    })
    expect(on.status, on.text).toBe(200)
    expect(on.body).toMatchObject({
      seriesId,
      enabled: true,
      limit: 2,
      subscription: { method: 'free' },
      dates: [{ state: 'booked' }, { state: 'booked' }],
    })

    const skipped = await request('POST', `${base()}/auto-booking/skip`, {
      user: playerId,
      body: { eventId: eventIds[0], skipped: true },
    })
    expect(skipped.status, skipped.text).toBe(200)
    expect((skipped.body as { dates: { state: string }[] }).dates[0]!.state).toBe('skipped')
    const [cancelled] = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.eventId, eventIds[0]!), eq(bookings.userId, playerId)))
    expect(cancelled!.status).toBe('cancelled')

    const back = await request('POST', `${base()}/auto-booking/skip`, {
      user: playerId,
      body: { eventId: eventIds[0], skipped: false },
    })
    expect((back.body as { dates: { state: string }[] }).dates[0]!.state).toBe('booked')

    const mine = await request('GET', `${base()}/auto-booking`, { user: playerId })
    expect(mine.status).toBe(200)
    expect((mine.body as { subscription: unknown }).subscription).not.toBeNull()

    const off = await request('DELETE', `${base()}/auto-booking`, { user: playerId })
    expect(off.status).toBe(200)
    expect((off.body as { subscription: unknown }).subscription).toBeNull()
  })

  it('an applicant cannot subscribe or skip; a foreign date is 404; invalid body is 422', async () => {
    await request('PUT', `${base()}/auto-booking-limit`, { user: ownerId, body: { limit: 2 } })
    for (const [method, path, body] of [
      ['GET', `${base()}/auto-booking`, undefined],
      ['PUT', `${base()}/auto-booking`, { method: 'free' }],
      ['DELETE', `${base()}/auto-booking`, undefined],
      ['POST', `${base()}/auto-booking/skip`, { eventId: eventIds[0], skipped: true }],
    ] as const) {
      const res = await request(method, path, { user: applicantId, body })
      expect(res.status, `${method} ${path}`).toBe(403)
    }
    await request('PUT', `${base()}/auto-booking`, { user: playerId, body: { method: 'free' } })
    const other = await seriesService.create({ userId: ownerId }, orgId, {
      rule: { freq: 'weekly', weekdays: [4], startDate: BASE, count: 1 },
      template: { title: 'Четверг', startTime: '19:00', durationMinutes: 120, capacity: 12 },
      idempotencyKey: `sab-http-other-${Date.now()}`,
    })
    const foreign = await request('POST', `${base()}/auto-booking/skip`, {
      user: playerId,
      body: { eventId: other.events[0]!.id, skipped: true },
    })
    expect(foreign.status).toBe(404)
    expect((foreign.body as Body).data?.code).toBe('event.not_found')
    const invalid = await request('PUT', `${base()}/auto-booking`, {
      user: playerId,
      body: { method: 'online' },
    })
    expect(invalid.status).toBe(422)
    const missing = await request(
      'GET',
      `/api/organizations/${orgId}/series/2147483000/auto-booking`,
      {
        user: playerId,
      },
    )
    expect(missing.status).toBe(404)
    expect((missing.body as Body).data?.code).toBe('series.not_found')
  })

  it('a refused manual booking still notifies the organizer about the auto booking it made', async () => {
    const date = eventIds[0]!
    await db
      .update(events)
      .set({ price: 1500, bookingOpensAt: new Date(Date.now() + 3600_000) })
      .where(eq(events.id, date))
    await request('PUT', `${base()}/auto-booking-limit`, { user: ownerId, body: { limit: 2 } })
    const on = await request('PUT', `${base()}/auto-booking`, {
      user: playerId,
      body: { method: 'cash' },
    })
    expect(on.status, on.text).toBe(200)
    await db
      .update(events)
      .set({ bookingOpensAt: new Date(Date.now() - 60_000) })
      .where(eq(events.id, date))
    // своя запись организатора отклонена сервисом (способ оплаты) — после автозаписи подписчика
    const refused = await request('POST', `/api/organizations/${orgId}/events/${date}/bookings`, {
      user: organizerId,
      body: { method: 'free' },
    })
    expect(refused.status, refused.text).toBe(422)
    expect((refused.body as Body).data?.code).toBe('booking.method_not_allowed')
    const [auto] = await db
      .select()
      .from(bookings)
      .where(and(eq(bookings.eventId, date), eq(bookings.userId, playerId)))
    expect(auto?.status).toBe('pending_payment')
    // отправка после ответа (fire-and-forget): ждём задачу журнала уведомлений организатору
    let jobs: { payload: unknown }[] = []
    for (let i = 0; i < 30 && jobs.length === 0; i++) {
      jobs = await db
        .select()
        .from(scheduledJobs)
        .where(
          and(eq(scheduledJobs.kind, 'payment_pending_organizer'), eq(scheduledJobs.eventId, date)),
        )
      if (jobs.length === 0) await new Promise((r) => setTimeout(r, 100))
    }
    expect(jobs.map((j) => (j.payload as { userId: number }).userId)).toContain(ownerId)
  })
})
