import { eventService, memberService, organizationService } from '@volley-time/core'
import { bookings, closeDb, db, eq, events, organizations, users } from '@volley-time/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

type SavedBody = {
  saved: number
  bookings: {
    bookingId: number
    userId: number
    status: string
    attendance: { seats: string[]; source: string; markedAt: string }
  }[]
}

/**
 * Task 30.2.1 (P-19): PATCH …/events/{id}/attendance — права (владелец, организатор, тренер своих
 * событий; игрок и тренер чужого события — нет), окно отметки, IDOR и ответ без денег.
 */
describe('attendance API (HTTP integration, 30.2.1)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  const HOUR = 3600_000
  let ownerId: number
  let organizerId: number
  let coachId: number
  let coach2Id: number
  let playerId: number
  let otherOwnerId: number
  let orgId: number
  let otherOrgId: number
  let coachedEventId: number
  let otherEventId: number
  let foreignEventId: number
  let bookingId: number
  let foreignBookingId: number
  const path = (eventId: number, org = orgId) =>
    `/api/organizations/${org}/events/${eventId}/attendance`
  const patch = (user: number, eventId: number, body: unknown, headers?: Record<string, string>) =>
    request('PATCH', path(eventId), { user, body, headers })
  const startedAgo = (eventId: number, h: number) =>
    db
      .update(events)
      .set({
        startsAt: new Date(Date.now() - h * HOUR),
        endsAt: new Date(Date.now() - h * HOUR + 2 * HOUR),
      })
      .where(eq(events.id, eventId))
  const status = async (id: number) =>
    (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!.status

  async function newUser(tag: string) {
    const [u] = await db
      .insert(users)
      .values({ email: `att-api-${tag}-${Math.random()}@t.by`, name: `Name ${tag}` })
      .returning()
    return u!.id
  }
  const mkEvent = (title: string, coachUserIds?: number[]) => ({
    title,
    startsAt: new Date(Date.now() + 24 * HOUR),
    endsAt: new Date(Date.now() + 26 * HOUR),
    capacity: 10,
    price: 1500,
    ...(coachUserIds ? { coachUserIds } : {}),
  })

  beforeAll(async () => {
    request = await createTestApi()
  })

  beforeEach(async () => {
    await db.delete(organizations)
    await db.delete(users)
    ownerId = await newUser('owner')
    organizerId = await newUser('organizer')
    coachId = await newUser('coach')
    coach2Id = await newUser('coach2')
    playerId = await newUser('player')
    otherOwnerId = await newUser('other-owner')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Attendance HTTP' })).id
    otherOrgId = (await organizationService.create({ userId: otherOwnerId }, { name: 'Other' })).id
    const add = (userId: number, extra: Record<string, unknown> = {}) =>
      memberService.add({ userId: ownerId }, { organizationId: orgId, userId, ...extra })
    await add(organizerId, { role: 'organizer' })
    await add(coachId, { role: 'coach' })
    await add(coach2Id, { role: 'coach' })
    await add(playerId)
    coachedEventId = (
      await eventService.create({ userId: ownerId }, orgId, mkEvent('Тренировка', [coachId]))
    ).id
    otherEventId = (await eventService.create({ userId: ownerId }, orgId, mkEvent('Игра'))).id
    foreignEventId = (
      await eventService.create({ userId: otherOwnerId }, otherOrgId, mkEvent('Чужая'))
    ).id
    await memberService.add(
      { userId: otherOwnerId },
      { organizationId: otherOrgId, userId: playerId },
    )
    const book = async (org: number, eventId: number) => {
      const res = await request('POST', `/api/organizations/${org}/events/${eventId}/bookings`, {
        user: playerId,
        body: { method: 'cash' },
      })
      expect(res.status, res.text.slice(0, 200)).toBe(200)
      const id = (res.body as { booking: { id: number } }).booking.id
      // запись подтверждена (наличные приняты) — отметка открыта
      await db.update(bookings).set({ status: 'confirmed' }).where(eq(bookings.id, id))
      return id
    }
    bookingId = await book(orgId, coachedEventId)
    foreignBookingId = await book(otherOrgId, foreignEventId)
    await book(orgId, otherEventId)
    for (const id of [coachedEventId, otherEventId, foreignEventId]) await startedAgo(id, 1)
  })

  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  it('owner, organizer and the event coach save; response has no money fields', async () => {
    for (const [user, mark] of [
      [ownerId, 'late'],
      [organizerId, 'no_show'],
      [coachId, 'attended'],
    ] as const) {
      const res = await patch(user, coachedEventId, { marks: [{ bookingId, status: mark }] })
      expect(res.status, res.text.slice(0, 200)).toBe(200)
      const body = res.body as SavedBody
      expect(body.saved).toBe(1)
      expect(body.bookings[0]).toMatchObject({ bookingId, userId: playerId })
      expect(res.text).not.toMatch(/amount|price|payment|method/i)
    }
    expect(await status(bookingId)).toBe('attended')
  })

  it('GET roster carries attendance for owner and coach; coach still gets no money fields', async () => {
    await patch(ownerId, coachedEventId, { marks: [{ bookingId, status: 'late' }] })
    const rosterPath = `/api/organizations/${orgId}/events/${coachedEventId}/bookings`
    const asOwner = await request('GET', rosterPath, { user: ownerId })
    expect(asOwner.status).toBe(200)
    const ownerRow = (asOwner.body as { bookings: Record<string, unknown>[] }).bookings[0]!
    expect(ownerRow.attendance).toMatchObject({ seats: ['late'], source: 'manual' })
    expect(typeof (ownerRow.attendance as { markedAt: string }).markedAt).toBe('string')
    const asCoach = await request('GET', rosterPath, { user: coachId })
    expect(asCoach.status).toBe(200)
    const coachRow = (asCoach.body as { bookings: Record<string, unknown>[] }).bookings[0]!
    expect(coachRow.attendance).toMatchObject({ seats: ['late'], source: 'manual' })
    expect(asCoach.text).not.toMatch(/amount|price|payment|method|allocated|subscription/i)
  })

  it('player, a coach of another event, play mode and an outsider get 403', async () => {
    const body = { marks: [{ bookingId, status: 'no_show' }] }
    for (const user of [playerId, coach2Id, otherOwnerId]) {
      const res = await patch(user, coachedEventId, body)
      expect(res.status, `user ${user}`).toBe(403)
    }
    // тренер не ведёт otherEventId
    expect(
      (await patch(coachId, otherEventId, { walkIns: [{ userId: organizerId }] })).status,
    ).toBe(403)
    // режим «Играю»: права игрока
    expect((await patch(coachId, coachedEventId, body, { 'x-vt-mode': 'play' })).status).toBe(403)
    expect(await status(bookingId)).toBe('confirmed')
  })

  it('window: coach is closed after +24 h, organizer still can; 422 before start', async () => {
    await startedAgo(coachedEventId, 25)
    const body = { marks: [{ bookingId, status: 'no_show' }] }
    const late = await patch(coachId, coachedEventId, body)
    expect(late.status).toBe(403)
    expect(late.text).toContain('booking.attendance_window_closed')
    expect((await patch(organizerId, coachedEventId, body)).status).toBe(200)

    await db
      .update(events)
      .set({ startsAt: new Date(Date.now() + HOUR), endsAt: new Date(Date.now() + 3 * HOUR) })
      .where(eq(events.id, coachedEventId))
    const early = await patch(ownerId, coachedEventId, body)
    expect(early.status).toBe(422)
    expect(early.text).toContain('booking.attendance_too_early')
  })

  it('IDOR: foreign event, foreign booking and foreign user change nothing', async () => {
    // чужое событие через свою группу
    const foreignEvent = await patch(ownerId, foreignEventId, {
      marks: [{ bookingId: foreignBookingId, status: 'no_show' }],
    })
    expect(foreignEvent.status).toBe(404)
    // запись чужой группы в своём событии
    const foreignBooking = await patch(ownerId, coachedEventId, {
      marks: [{ bookingId: foreignBookingId, status: 'no_show' }],
    })
    expect(foreignBooking.status).toBe(404)
    // «пришёл без записи» для участника другой группы
    const foreignUser = await patch(ownerId, coachedEventId, {
      walkIns: [{ userId: otherOwnerId }],
    })
    expect(foreignUser.status).toBe(422)
    expect(foreignUser.text).toContain('booking.walk_in_not_member')
    expect(await status(foreignBookingId)).toBe('confirmed')
    expect(await db.select().from(bookings).where(eq(bookings.userId, otherOwnerId))).toHaveLength(
      0,
    )
  })

  it('validation: unknown status and extra keys are 422', async () => {
    for (const body of [
      { marks: [{ bookingId, status: 'came' }] },
      { marks: [{ bookingId, status: 'attended', amount: 1 }] },
      { marks: [] },
    ]) {
      const res = await patch(ownerId, coachedEventId, body)
      expect(res.status, JSON.stringify(body)).toBe(422)
    }
  })
})
