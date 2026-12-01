import { eventService, memberService, organizationService } from '@volley-time/core'
import {
  closeDb,
  db,
  eq,
  organizationMembers,
  organizations,
  payments,
  users,
} from '@volley-time/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

/** TEMP: «Я оплатил» × режим «Играю» (30.1.3 × 30.2.2) для владельца, организатора и тренера. */
describe('payment claim in play mode (temporary)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  const HOUR = 3600_000
  const play = { 'x-vt-mode': 'play' }
  let ownerId: number
  let organizerId: number
  let coachId: number
  let playerId: number
  let orgId: number
  let eventId: number
  const bookings: Record<string, number> = {}
  const base = (id: number) => `/api/organizations/${orgId}/bookings/${id}`
  const paymentOf = async (id: number) =>
    (await db.select().from(payments).where(eq(payments.bookingId, id)))[0]!

  async function newUser(tag: string) {
    const [u] = await db
      .insert(users)
      .values({ email: `play-${tag}-${Math.random()}@t.by`, name: tag })
      .returning()
    return u!.id
  }
  const book = async (user: number) => {
    const res = await request('POST', `/api/organizations/${orgId}/events/${eventId}/bookings`, {
      user,
      body: { method: 'transfer' },
    })
    expect(res.status, res.text.slice(0, 200)).toBe(200)
    return (res.body as { booking: { id: number } }).booking.id
  }
  const claim = (user: number, id: number, headers?: Record<string, string>) =>
    request('POST', `${base(id)}/payment-claim`, { user, body: { method: 'transfer' }, headers })
  const withdraw = (user: number, id: number, headers?: Record<string, string>) =>
    request('DELETE', `${base(id)}/payment-claim`, { user, headers })
  const read = (user: number, id: number, headers?: Record<string, string>) =>
    request('GET', `${base(id)}/payment-claim`, { user, headers })
  const decide = (
    user: number,
    id: number,
    decision = 'confirm',
    headers?: Record<string, string>,
  ) => request('POST', `${base(id)}/payment-confirm`, { user, body: { decision }, headers })

  beforeAll(async () => {
    request = await createTestApi()
  })
  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  beforeEach(async () => {
    await db.delete(organizations)
    await db.delete(users)
    ownerId = await newUser('owner')
    organizerId = await newUser('organizer')
    coachId = await newUser('coach')
    playerId = await newUser('player')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Play' })).id
    const add = (userId: number, extra: Record<string, unknown> = {}) =>
      memberService.add({ userId: ownerId }, { organizationId: orgId, userId, ...extra } as never)
    await add(organizerId, { role: 'organizer' })
    await add(coachId, { role: 'coach' })
    await add(playerId)
    await db
      .update(organizationMembers)
      .set({ canAcceptPayment: true })
      .where(eq(organizationMembers.userId, coachId))
    eventId = (
      await eventService.create({ userId: ownerId }, orgId, {
        title: 'Игра',
        startsAt: new Date(Date.now() + 24 * HOUR),
        endsAt: new Date(Date.now() + 26 * HOUR),
        capacity: 10,
        price: 1500,
        coachUserIds: [coachId],
      })
    ).id
    bookings.owner = await book(ownerId)
    bookings.organizer = await book(organizerId)
    bookings.player = await book(playerId)
  })

  it('(a) owner and organizer in play mode claim, read and withdraw their own booking', async () => {
    for (const [name, user] of [
      ['owner', ownerId],
      ['organizer', organizerId],
    ] as const) {
      const id = bookings[name]!
      const c = await claim(user, id, play)
      expect(c.status, `${name} claim: ${c.text.slice(0, 200)}`).toBe(200)
      expect((c.body as { claim: { state: string } }).claim.state).toBe('claimed')
      const r = await read(user, id, play)
      expect(r.status, `${name} read`).toBe(200)
      expect((r.body as { claim: { state: string } }).claim.state).toBe('claimed')
      const w = await withdraw(user, id, play)
      expect(w.status, `${name} withdraw: ${w.text.slice(0, 200)}`).toBe(200)
      expect((w.body as { claim: { state: string } }).claim.state).toBe('unpaid')
      expect((await paymentOf(id)).claimedAt).toBeNull()
    }
  })

  it('(b) in play mode owner/organizer/coach cannot confirm or reject own or foreign claim', async () => {
    await claim(ownerId, bookings.owner!, play)
    await claim(playerId, bookings.player!)
    await claim(organizerId, bookings.organizer!, play)
    for (const [user, id] of [
      [ownerId, bookings.owner!], // свой
      [ownerId, bookings.player!], // чужой
      [organizerId, bookings.organizer!],
      [organizerId, bookings.player!],
      [coachId, bookings.player!], // тренер с флагом
      [coachId, bookings.owner!],
    ] as const) {
      for (const decision of ['confirm', 'reject']) {
        const res = await decide(user, id, decision, play)
        expect(res.status, `user ${user} booking ${id} ${decision}`).toBe(403)
      }
    }
    // и чтение чужого заявления в play — не раскрывается
    const rd = await read(coachId, bookings.player!, play)
    expect([403, 404], `coach read foreign in play: ${rd.status}`).toContain(rd.status)
    for (const id of Object.values(bookings)) expect((await paymentOf(id)).status).toBe('pending')
  })

  it('(c) without the header owner, organizer and flagged coach confirm', async () => {
    await claim(playerId, bookings.player!)
    expect((await decide(ownerId, bookings.player!)).status).toBe(200)
    await claim(ownerId, bookings.owner!, play)
    expect((await decide(organizerId, bookings.owner!)).status).toBe(200)
    await claim(organizerId, bookings.organizer!, play)
    expect((await decide(coachId, bookings.organizer!)).status).toBe(200)
    // своё заявление владелец без заголовка подтверждает сам (как до 30.1.3)
    for (const id of Object.values(bookings)) expect((await paymentOf(id)).status).toBe('succeeded')
  })

  it('(c2) owner confirms own claim without the header', async () => {
    await claim(ownerId, bookings.owner!, play)
    expect((await decide(ownerId, bookings.owner!)).status).toBe(200)
  })

  it('(d) flagged coach: confirm without header 200, with play 403', async () => {
    await claim(playerId, bookings.player!)
    expect((await decide(coachId, bookings.player!, 'confirm', play)).status).toBe(403)
    expect((await decide(coachId, bookings.player!)).status).toBe(200)
  })
})
