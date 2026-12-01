import {
  and,
  auditLog,
  bookings,
  closeDb,
  db,
  eq,
  events,
  ledgerEntries,
  organizationMembers,
  organizations,
  payments,
  users,
} from '@volley-time/db'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { eventService } from '../events/service'
import { memberService } from '../members/service'
import { organizationService } from '../organizations/service'
import { organizationSettingsService } from '../organizations/settings'
import { reportsService } from '../reports/service'

import { attendanceService } from './attendance'
import {
  AlreadyBookedError,
  AttendanceTooEarlyError,
  AttendanceWindowClosedError,
  BookingNotFoundError,
  EventNotBookableError,
  MultiSeatDisabledError,
  WalkInNotMemberError,
} from './errors'
import { bookingService, toCoachRosterRow } from './service'

/**
 * Task 30.2.1 (P-19): посещаемость — «опоздал», места записи, «пришёл без записи», окно отметки,
 * автоматический no-show и событие `attendance.saved`. Деньги не меняются.
 */
const HOUR = 3600_000
let ownerId: number
let organizerId: number
let orgId: number

async function newUser(tag: string) {
  const [u] = await db
    .insert(users)
    .values({ email: `att-${tag}-${Math.random()}@t.by` })
    .returning()
  return u!.id
}
async function newPlayer(status: 'active' | 'pending' | 'guest' = 'active') {
  const id = await newUser('p')
  await memberService.add({ userId: ownerId }, { organizationId: orgId, userId: id, status })
  return id
}
async function makeEvent(capacity = 5) {
  return eventService.create({ userId: ownerId }, orgId, {
    title: 'Тренировка',
    startsAt: new Date(Date.now() + 24 * HOUR),
    endsAt: new Date(Date.now() + 26 * HOUR),
    capacity,
    price: 0,
  })
}
/** Начало события `hoursAgo` часов назад. */
async function startedAgo(eventId: number, hoursAgo: number) {
  await db
    .update(events)
    .set({
      startsAt: new Date(Date.now() - hoursAgo * HOUR),
      endsAt: new Date(Date.now() - hoursAgo * HOUR + 2 * HOUR),
    })
    .where(eq(events.id, eventId))
}
const row = async (id: number) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!
const savedAudit = (eventId: number) =>
  db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.action, 'attendance.saved'),
        eq(auditLog.entityType, 'event'),
        eq(auditLog.entityId, eventId),
      ),
    )
    .orderBy(auditLog.id)
const sourceOf = (a: { newValue: unknown }) => (a.newValue as { source: string }).source
const manager = { manager: true }
const coach = { manager: false }

describe('attendanceService (integration, 30.2.1)', () => {
  beforeEach(async () => {
    vi.stubEnv('EVENT_MULTI_SEAT_ENABLED', 'true')
    await db.delete(organizations)
    await db.delete(users)
    ownerId = await newUser('o')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Attendance Org' })).id
    organizerId = await newUser('org')
    await memberService.add(
      { userId: ownerId },
      { organizationId: orgId, userId: organizerId, role: 'organizer' },
    )
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await closeDb()
  })

  it('marks late: status attended, per-seat mark, author and attendance.saved', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
    await startedAgo(ev.id, 1)
    const res = await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, status: 'late' }] },
      manager,
    )
    expect(res.saved).toBe(1)
    expect(res.bookings[0]).toMatchObject({
      bookingId: b.id,
      userId: p,
      status: 'attended',
      attendance: { seats: ['late'], source: 'manual' },
    })
    const r = await row(b.id)
    expect(r.status).toBe('attended')
    expect(r.attendanceSeats).toEqual(['late'])
    expect(r.attendanceMarkedByUserId).toBe(ownerId)
    expect(r.attendanceMarkedAt).toBeInstanceOf(Date)
    const [audit] = await savedAudit(ev.id)
    expect(audit!.userId).toBe(ownerId)
    expect(audit!.newValue).toMatchObject({
      source: 'manual',
      marks: [
        { bookingId: b.id, userId: p, status: 'attended', seats: ['late'], previous: 'confirmed' },
      ],
    })
  })

  it('re-marking overwrites the status and records the new author', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
    await startedAgo(ev.id, 1)
    await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, status: 'attended' }] },
      manager,
    )
    await attendanceService.save(
      { userId: organizerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, status: 'no_show' }] },
      manager,
    )
    const r = await row(b.id)
    expect(r.status).toBe('no_show')
    expect(r.attendanceSeats).toEqual(['no_show'])
    expect(r.attendanceMarkedByUserId).toBe(organizerId)
    const audits = await savedAudit(ev.id)
    expect(audits.map((a) => a.userId)).toEqual([ownerId, organizerId])
    expect(audits[1]!.newValue).toMatchObject({ marks: [{ previous: 'attended' }] })
  })

  it('marks every seat of a booking; status attended if any seat came', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free', seats: 3 })
    await startedAgo(ev.id, 1)
    await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, seats: ['no_show', 'late', 'no_show'] }] },
      manager,
    )
    expect((await row(b.id)).status).toBe('attended')
    expect((await row(b.id)).attendanceSeats).toEqual(['no_show', 'late', 'no_show'])
    await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, seats: ['no_show', 'no_show', 'no_show'] }] },
      manager,
    )
    expect((await row(b.id)).status).toBe('no_show')
    // число отметок должно совпадать с местами записи
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: b.id, seats: ['attended'] }] },
        manager,
      ),
    ).rejects.toThrow(EventNotBookableError)
  })

  it('a whole-booking status applies to every seat', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free', seats: 2 })
    await startedAgo(ev.id, 1)
    await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, status: 'attended' }] },
      manager,
    )
    expect((await row(b.id)).attendanceSeats).toEqual(['attended', 'attended'])
  })

  it('window: too early before start; coach until +24 h, later only managers', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
    const input = { marks: [{ bookingId: b.id, status: 'attended' as const }] }
    await expect(
      attendanceService.save({ userId: ownerId }, orgId, ev.id, input, manager),
    ).rejects.toThrow(AttendanceTooEarlyError)

    await startedAgo(ev.id, 23)
    await attendanceService.save({ userId: organizerId }, orgId, ev.id, input, coach)
    await startedAgo(ev.id, 25)
    await expect(
      attendanceService.save({ userId: organizerId }, orgId, ev.id, input, coach),
    ).rejects.toThrow(AttendanceWindowClosedError)
    await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, status: 'no_show' }] },
      manager,
    )
    expect((await row(b.id)).status).toBe('no_show')
  })

  it('rejects a cancelled event, foreign and not-markable bookings; nothing is saved', async () => {
    const ev = await makeEvent(1)
    const p1 = await newPlayer()
    const p2 = await newPlayer()
    const b1 = await bookingService.book({ userId: p1 }, orgId, ev.id, { method: 'free' })
    const wl = await bookingService.book({ userId: p2 }, orgId, ev.id, { method: 'free' })
    expect(wl.status).toBe('waitlisted')
    await startedAgo(ev.id, 1)
    // лист ожидания отмечается через «пришёл без записи», не через marks
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        {
          marks: [
            { bookingId: b1.id, status: 'attended' },
            { bookingId: wl.id, status: 'attended' },
          ],
        },
        manager,
      ),
    ).rejects.toThrow(EventNotBookableError)
    expect((await row(b1.id)).status).toBe('confirmed')

    // запись другого события
    const other = await makeEvent()
    const p3 = await newPlayer()
    const bOther = await bookingService.book({ userId: p3 }, orgId, other.id, { method: 'free' })
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: bOther.id, status: 'attended' }] },
        manager,
      ),
    ).rejects.toThrow(BookingNotFoundError)

    // событие через чужую группу
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId + 100_000,
        ev.id,
        { marks: [{ bookingId: b1.id, status: 'attended' }] },
        manager,
      ),
    ).rejects.toThrow()

    await db.update(events).set({ status: 'cancelled' }).where(eq(events.id, ev.id))
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: b1.id, status: 'attended' }] },
        manager,
      ),
    ).rejects.toThrow(EventNotBookableError)
    expect(await savedAudit(ev.id)).toHaveLength(0)
  })

  it('rejects duplicate bookings or users in one batch and an empty batch', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
    await startedAgo(ev.id, 1)
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        {
          marks: [
            { bookingId: b.id, status: 'attended' },
            { bookingId: b.id, status: 'no_show' },
          ],
        },
        manager,
      ),
    ).rejects.toThrow()
    await expect(
      attendanceService.save({ userId: ownerId }, orgId, ev.id, {}, manager),
    ).rejects.toThrow()
    const w = await newPlayer()
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { walkIns: [{ userId: w }, { userId: w }] },
        manager,
      ),
    ).rejects.toThrow()
    expect(await savedAudit(ev.id)).toHaveLength(0)
  })

  it('roster rows expose attendance (null before the mark) for manager and coach rows', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free', seats: 2 })
    let [r] = await bookingService.listByEvent({ userId: ownerId }, orgId, ev.id)
    expect(r!.attendance).toEqual({ seats: null, source: null, markedAt: null })
    await startedAgo(ev.id, 1)
    await attendanceService.save(
      { userId: ownerId },
      orgId,
      ev.id,
      { marks: [{ bookingId: b.id, seats: ['late', 'no_show'] }] },
      manager,
    )
    ;[r] = await bookingService.listByEvent({ userId: ownerId }, orgId, ev.id)
    expect(r!.attendance).toMatchObject({ seats: ['late', 'no_show'], source: 'manual' })
    expect(r!.attendance.markedAt).toBeInstanceOf(Date)
    const coachRow = toCoachRosterRow(r!)
    expect(coachRow.attendance).toEqual(r!.attendance)
    // тренеру по-прежнему без денег
    expect(Object.keys(coachRow).sort()).toEqual(
      [
        'attendance',
        'bookedAt',
        'eventId',
        'id',
        'level',
        'markable',
        'position',
        'seats',
        'status',
        'user',
        'waitlistSeats',
      ].sort(),
    )
  })

  it('roster rows carry a money-free `markable` flag for manager and coach', async () => {
    const ev = await makeEvent()
    const p1 = await newPlayer()
    const p2 = await newPlayer()
    const bPaid = await bookingService.book({ userId: p1 }, orgId, ev.id, { method: 'free' })
    const bFree = await bookingService.book({ userId: p2 }, orgId, ev.id, { method: 'free' })
    await db.update(bookings).set({ status: 'pending_payment' }).where(eq(bookings.id, bFree.id))
    const rows = await bookingService.listByEvent({ userId: ownerId }, orgId, ev.id)
    const unpaid = rows.find((r) => r.id === bFree.id)!
    expect(unpaid.status).toBe('pending_payment')
    expect(unpaid.markable).toBe(false)
    const confirmed = rows.find((r) => r.id === bPaid.id)!
    // тренер: статус оплаты скрыт (confirmed), но неотмечаемость видна флагом без денег
    const coachUnpaid = toCoachRosterRow(unpaid)
    expect(coachUnpaid.status).toBe('confirmed')
    expect(coachUnpaid.markable).toBe(false)
    expect(Object.keys(coachUnpaid).sort()).toEqual(
      [
        'attendance',
        'bookedAt',
        'eventId',
        'id',
        'level',
        'markable',
        'position',
        'seats',
        'status',
        'user',
        'waitlistSeats',
      ].sort(),
    )
    expect(toCoachRosterRow(confirmed).markable).toBe(confirmed.status === 'confirmed')
  })

  it('split without a paid share is not markable; with a paid share it is', async () => {
    const ev = await makeEvent()
    await db
      .update(events)
      .set({
        priceMode: 'split',
        price: 0,
        targetAmount: 3000,
        pricingSettledAt: new Date(),
        pricingParticipantCount: 2,
      })
      .where(eq(events.id, ev.id))
    const p1 = await newPlayer()
    const p2 = await newPlayer()
    const mk = (userId: number) =>
      db
        .insert(bookings)
        .values({
          eventId: ev.id,
          userId,
          organizationId: orgId,
          status: 'confirmed',
          method: 'cash',
          seats: 1,
          bookedAt: new Date(),
          confirmedAt: new Date(),
        })
        .returning()
    const [unpaid] = await mk(p1)
    const [paid] = await mk(p2)
    const [pay] = await db
      .insert(payments)
      .values({
        bookingId: paid!.id,
        bookingIncarnation: 1,
        userId: p2,
        organizationId: orgId,
        amount: 1500,
        method: 'cash',
        status: 'succeeded',
      })
      .returning()
    await db.update(bookings).set({ paymentId: pay!.id }).where(eq(bookings.id, paid!.id))
    const rows = await bookingService.listByEvent({ userId: ownerId }, orgId, ev.id)
    expect(rows.find((r) => r.id === unpaid!.id)!.markable).toBe(false)
    expect(rows.find((r) => r.id === paid!.id)!.markable).toBe(true)
  })

  it('names the offending booking in a 422 and keeps the batch atomic', async () => {
    const ev = await makeEvent()
    const p1 = await newPlayer()
    const p2 = await newPlayer()
    const ok = await bookingService.book({ userId: p1 }, orgId, ev.id, { method: 'free' })
    const bad = await bookingService.book({ userId: p2 }, orgId, ev.id, { method: 'free' })
    await db.update(bookings).set({ status: 'pending_payment' }).where(eq(bookings.id, bad.id))
    await startedAgo(ev.id, 1)
    const err = await attendanceService
      .save(
        { userId: ownerId },
        orgId,
        ev.id,
        {
          marks: [
            { bookingId: ok.id, status: 'attended' },
            { bookingId: bad.id, status: 'attended' },
          ],
        },
        manager,
      )
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(EventNotBookableError)
    expect((err as EventNotBookableError).details).toEqual({ bookingId: bad.id })
    expect((await row(ok.id)).status).toBe('confirmed')
  })

  it('rejects marks and walk-ins for a draft event', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const walker = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
    await startedAgo(ev.id, 1)
    await db.update(events).set({ status: 'draft' }).where(eq(events.id, ev.id))
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: b.id, status: 'attended' }] },
        manager,
      ),
    ).rejects.toThrow(EventNotBookableError)
    await expect(
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { walkIns: [{ userId: walker }] },
        manager,
      ),
    ).rejects.toThrow(EventNotBookableError)
    expect((await row(b.id)).status).toBe('confirmed')
    expect(await db.select().from(bookings).where(eq(bookings.userId, walker))).toHaveLength(0)
  })

  describe('walk-in («пришёл без записи»)', () => {
    it('creates a booking after the fact without payment, over capacity', async () => {
      const ev = await makeEvent(1)
      const p1 = await newPlayer()
      await bookingService.book({ userId: p1 }, orgId, ev.id, { method: 'free' })
      const w = await newPlayer()
      await startedAgo(ev.id, 1)
      const paymentsBefore = (await db.select().from(payments)).length
      const res = await attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { walkIns: [{ userId: w, status: 'late', seats: 2 }] },
        manager,
      )
      const created = res.bookings[0]!
      expect(created).toMatchObject({
        userId: w,
        status: 'attended',
        attendance: { seats: ['late', 'late'], source: 'walk_in' },
      })
      expect(await row(created.bookingId)).toMatchObject({
        eventId: ev.id,
        organizationId: orgId,
        status: 'attended',
        method: 'cash',
        seats: 2,
        paymentId: null,
        subscriptionId: null,
        allocatedAmount: null,
        attendanceSource: 'walk_in',
        attendanceMarkedByUserId: ownerId,
      })
      expect((await db.select().from(payments)).length).toBe(paymentsBefore)
      const [audit] = await savedAudit(ev.id)
      expect(audit!.newValue).toMatchObject({
        source: 'manual',
        marks: [{ userId: w, status: 'attended', source: 'walk_in', previous: null }],
      })
    })

    it('several walk-in seats need the multi-seat capability', async () => {
      vi.stubEnv('EVENT_MULTI_SEAT_ENABLED', 'false')
      const ev = await makeEvent()
      const w = await newPlayer()
      await startedAgo(ev.id, 1)
      await expect(
        attendanceService.save(
          { userId: ownerId },
          orgId,
          ev.id,
          { walkIns: [{ userId: w, seats: 2 }] },
          manager,
        ),
      ).rejects.toThrow(MultiSeatDisabledError)
      expect(await db.select().from(bookings).where(eq(bookings.eventId, ev.id))).toHaveLength(0)
    })

    it('converts a waitlisted booking and restores a cancelled one', async () => {
      const ev = await makeEvent(1)
      const p1 = await newPlayer()
      const wlUser = await newPlayer()
      const cUser = await newPlayer()
      await bookingService.book({ userId: p1 }, orgId, ev.id, { method: 'free' })
      const wl = await bookingService.book({ userId: wlUser }, orgId, ev.id, { method: 'free' })
      const c = await bookingService.book({ userId: cUser }, orgId, ev.id, { method: 'free' })
      await bookingService.cancel({ userId: cUser }, c.id)
      expect((await row(c.id)).status).toBe('cancelled')
      await startedAgo(ev.id, 1)
      await attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { walkIns: [{ userId: wlUser }, { userId: cUser }] },
        manager,
      )
      expect(await row(wl.id)).toMatchObject({ status: 'attended', attendanceSource: 'walk_in' })
      expect(await row(c.id)).toMatchObject({
        status: 'attended',
        cancelledAt: null,
        attendanceSeats: ['attended'],
        attendanceSource: 'walk_in',
      })
      // источник walk_in сохраняется при повторной отметке
      await attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: c.id, status: 'no_show' }] },
        manager,
      )
      expect(await row(c.id)).toMatchObject({ status: 'no_show', attendanceSource: 'walk_in' })
    })

    it('rejects a non-member, applicant, guest, blocked and an already booked player', async () => {
      const ev = await makeEvent()
      const booked = await newPlayer()
      await bookingService.book({ userId: booked }, orgId, ev.id, { method: 'free' })
      const stranger = await newUser('stranger')
      const applicant = await newPlayer('pending')
      const guest = await newPlayer('guest')
      const blocked = await newPlayer()
      await db
        .update(organizationMembers)
        .set({ status: 'blocked' })
        .where(eq(organizationMembers.userId, blocked))
      await startedAgo(ev.id, 1)
      for (const userId of [stranger, applicant, guest, blocked]) {
        await expect(
          attendanceService.save(
            { userId: ownerId },
            orgId,
            ev.id,
            { walkIns: [{ userId }] },
            manager,
          ),
        ).rejects.toThrow(WalkInNotMemberError)
      }
      await expect(
        attendanceService.save(
          { userId: ownerId },
          orgId,
          ev.id,
          { walkIns: [{ userId: booked }] },
          manager,
        ),
      ).rejects.toThrow(AlreadyBookedError)
      expect(await db.select().from(bookings).where(eq(bookings.eventId, ev.id))).toHaveLength(1)
    })
  })

  it('two people marking at once: both saved, the last mark wins consistently', async () => {
    const ev = await makeEvent()
    const p = await newPlayer()
    const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free', seats: 2 })
    await startedAgo(ev.id, 1)
    await Promise.all([
      attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: b.id, status: 'attended' }] },
        manager,
      ),
      attendanceService.save(
        { userId: organizerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: b.id, status: 'no_show' }] },
        manager,
      ),
    ])
    const r = await row(b.id)
    const audits = await savedAudit(ev.id)
    expect(audits).toHaveLength(2)
    expect(r.attendanceMarkedByUserId).toBe(audits[1]!.userId)
    expect(r.status).toBe(r.attendanceSeats!.includes('attended') ? 'attended' : 'no_show')
    expect(r.attendanceSeats).toEqual(
      audits[1]!.userId === ownerId ? ['attended', 'attended'] : ['no_show', 'no_show'],
    )
  })

  it('the player profile no-show counter matches the marks', async () => {
    const p = await newPlayer()
    const marks = ['no_show', 'late', 'no_show', 'attended'] as const
    for (const status of marks) {
      const ev = await makeEvent()
      const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
      await startedAgo(ev.id, 2)
      await attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: b.id, status }] },
        manager,
      )
    }
    const [stats] = await reportsService.getPlayerAttendance({ userId: ownerId }, orgId, {
      from: new Date(Date.now() - 7 * 24 * HOUR),
      to: new Date(Date.now() + HOUR),
    })
    expect(stats).toMatchObject({ userId: p, noShows: 2, visits: 2 })
  })

  describe('automatic no-show (scheduler)', () => {
    it('marks unmarked bookings 24 h after start; idempotent; leaves the rest', async () => {
      const ev = await makeEvent()
      const unmarked = await newPlayer()
      const marked = await newPlayer()
      const bU = await bookingService.book({ userId: unmarked }, orgId, ev.id, {
        method: 'free',
        seats: 2,
      })
      const bM = await bookingService.book({ userId: marked }, orgId, ev.id, { method: 'free' })
      const recent = await makeEvent()
      const r1 = await newPlayer()
      const bRecent = await bookingService.book({ userId: r1 }, orgId, recent.id, {
        method: 'free',
      })
      const cancelledEv = await makeEvent()
      const bCancelledEv = await bookingService.book({ userId: r1 }, orgId, cancelledEv.id, {
        method: 'free',
      })
      // начало событий сдвигается в прошлое — до включения no-show по умолчанию; включаем раньше
      await db
        .update(organizations)
        .set({ autoNoShowSince: new Date(Date.now() - 30 * 24 * HOUR) })
        .where(eq(organizations.id, orgId))
      await startedAgo(ev.id, 2)
      await attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: bM.id, status: 'late' }] },
        manager,
      )
      await startedAgo(ev.id, 25)
      await startedAgo(recent.id, 23)
      await startedAgo(cancelledEv.id, 30)
      await db.update(events).set({ status: 'cancelled' }).where(eq(events.id, cancelledEv.id))
      const ledgerBefore = (await db.select().from(ledgerEntries)).length

      const now = new Date()
      expect(await attendanceService.autoMarkNoShows(now)).toBe(1)
      expect(await row(bU.id)).toMatchObject({
        status: 'no_show',
        attendanceSeats: ['no_show', 'no_show'],
        attendanceSource: 'auto',
        attendanceMarkedByUserId: null,
      })
      expect(await row(bM.id)).toMatchObject({ status: 'attended', attendanceSeats: ['late'] })
      expect((await row(bRecent.id)).status).toBe('confirmed')
      expect((await row(bCancelledEv.id)).status).toBe('confirmed')
      const autoAudit = (await savedAudit(ev.id)).filter((a) => sourceOf(a) === 'auto')
      expect(autoAudit).toHaveLength(1)
      expect(autoAudit[0]!.userId).toBeNull()

      // повторный и параллельный проходы ничего не меняют
      const again = await Promise.all([
        attendanceService.autoMarkNoShows(now),
        attendanceService.autoMarkNoShows(now),
      ])
      expect(again).toEqual([0, 0])
      expect((await savedAudit(ev.id)).filter((a) => sourceOf(a) === 'auto')).toHaveLength(1)
      expect((await db.select().from(ledgerEntries)).length).toBe(ledgerBefore)

      // организатор перезаписывает автоматический no-show
      await attendanceService.save(
        { userId: ownerId },
        orgId,
        ev.id,
        { marks: [{ bookingId: bU.id, status: 'attended' }] },
        manager,
      )
      expect(await row(bU.id)).toMatchObject({ status: 'attended', attendanceSource: 'manual' })
    })

    it('events stuck on unpaid split shares do not crowd out ordinary events at a small limit', async () => {
      for (let i = 0; i < 3; i++) {
        const s = await makeEvent()
        await db
          .update(events)
          .set({
            priceMode: 'split',
            price: 0,
            targetAmount: 3000,
            pricingSettledAt: new Date(),
            pricingParticipantCount: 1,
            status: 'published',
          })
          .where(eq(events.id, s.id))
        // подтверждённая запись без оплаченной доли: автоматически не отмечается никогда
        const u = await newPlayer()
        await db.insert(bookings).values({
          eventId: s.id,
          userId: u,
          organizationId: orgId,
          status: 'confirmed',
          method: 'cash',
          seats: 1,
          bookedAt: new Date(),
          confirmedAt: new Date(),
        })
        await startedAgo(s.id, 60 + i)
      }
      const ev = await makeEvent()
      const p = await newPlayer()
      const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
      await db
        .update(organizations)
        .set({ autoNoShowSince: new Date(Date.now() - 30 * 24 * HOUR) })
        .where(eq(organizations.id, orgId))
      await startedAgo(ev.id, 30)
      expect(await attendanceService.autoMarkNoShows(new Date(), 1)).toBe(1)
      expect((await row(b.id)).status).toBe('no_show')
    })

    it('processes the earliest events first', async () => {
      await db
        .update(organizations)
        .set({ autoNoShowSince: new Date(Date.now() - 30 * 24 * HOUR) })
        .where(eq(organizations.id, orgId))
      const ids: number[] = []
      for (const ago of [30, 50, 40]) {
        const e = await makeEvent()
        const u = await newPlayer()
        const bk = await bookingService.book({ userId: u }, orgId, e.id, { method: 'free' })
        await startedAgo(e.id, ago)
        ids.push(bk.id)
      }
      expect(await attendanceService.autoMarkNoShows(new Date(), 1)).toBe(1)
      expect((await row(ids[1]!)).status).toBe('no_show')
      expect((await row(ids[0]!)).status).toBe('confirmed')
      expect((await row(ids[2]!)).status).toBe('confirmed')
    })

    it('skips events before the switch-on moment and groups that disabled it', async () => {
      const ev = await makeEvent()
      const p = await newPlayer()
      const b = await bookingService.book({ userId: p }, orgId, ev.id, { method: 'free' })
      await startedAgo(ev.id, 30)
      // по умолчанию — с момента создания группы: событие началось раньше
      expect(await attendanceService.autoMarkNoShows(new Date())).toBe(0)

      await db
        .update(organizations)
        .set({ autoNoShowSince: null })
        .where(eq(organizations.id, orgId))
      expect(await attendanceService.autoMarkNoShows(new Date())).toBe(0)
      expect((await row(b.id)).status).toBe('confirmed')
    })
  })

  it('group setting autoNoShow: on by default, off clears, on restarts from now', async () => {
    expect((await organizationSettingsService.get({ userId: ownerId }, orgId)).autoNoShow).toBe(
      true,
    )
    await organizationSettingsService.update({ userId: ownerId }, orgId, { autoNoShow: false })
    const [off] = await db.select().from(organizations).where(eq(organizations.id, orgId))
    expect(off!.autoNoShowSince).toBeNull()
    expect((await organizationSettingsService.get({ userId: ownerId }, orgId)).autoNoShow).toBe(
      false,
    )
    const before = Date.now()
    const on = await organizationSettingsService.update({ userId: ownerId }, orgId, {
      autoNoShow: true,
    })
    expect(on.autoNoShow).toBe(true)
    const [onRow] = await db.select().from(organizations).where(eq(organizations.id, orgId))
    expect(onRow!.autoNoShowSince!.getTime()).toBeGreaterThanOrEqual(before - 1000)
  })
})
