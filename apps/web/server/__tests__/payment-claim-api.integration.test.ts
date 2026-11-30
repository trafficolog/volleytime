import { eventService, memberService, organizationService } from '@volley-time/core'
import {
  closeDb,
  db,
  eq,
  inArray,
  ledgerEntries,
  organizationMembers,
  organizations,
  payments,
  users,
} from '@volley-time/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

type ClaimBody = {
  claim: {
    bookingId: number
    state: string
    claimMethod: string | null
    amount: number
    currency: string
    seats: number
  }
}

/**
 * Task 30.2.2 (P-20): «Я оплатил» по HTTP — игрок заявляет и снимает отметку только своей записи;
 * подтверждает или отклоняет владелец, организатор и тренер события с флагом оплаты; IDOR.
 */
describe('payment claim API (HTTP integration, 30.2.2)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  const HOUR = 3600_000
  let ownerId: number
  let organizerId: number
  let coachId: number
  let coachNoFlagId: number
  let player2Id: number
  let playerId: number
  let otherOwnerId: number
  let orgId: number
  let otherOrgId: number
  let otherEventId: number
  let bookingId: number
  let otherEventBookingId: number
  let foreignBookingId: number
  const base = (id: number, org = orgId) => `/api/organizations/${org}/bookings/${id}`
  const claim = (user: number, id: number, body: unknown = { method: 'transfer' }, org = orgId) =>
    request('POST', `${base(id, org)}/payment-claim`, { user, body })
  const decide = (
    user: number,
    id: number,
    decision = 'confirm',
    org = orgId,
    headers?: Record<string, string>,
  ) => request('POST', `${base(id, org)}/payment-confirm`, { user, body: { decision }, headers })
  const paymentOf = async (id: number) =>
    (await db.select().from(payments).where(eq(payments.bookingId, id)))[0]!

  async function newUser(tag: string) {
    const [u] = await db
      .insert(users)
      .values({ email: `claim-api-${tag}-${Math.random()}@t.by`, name: `Name ${tag}` })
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
    coachNoFlagId = await newUser('coach-noflag')
    playerId = await newUser('player')
    player2Id = await newUser('player2')
    otherOwnerId = await newUser('other-owner')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Claim HTTP' })).id
    otherOrgId = (await organizationService.create({ userId: otherOwnerId }, { name: 'Other' })).id
    const add = (userId: number, extra: Record<string, unknown> = {}) =>
      memberService.add({ userId: ownerId }, {
        organizationId: orgId,
        userId,
        ...extra,
      } as never)
    await add(organizerId, { role: 'organizer' })
    await add(coachId, { role: 'coach' })
    await add(coachNoFlagId, { role: 'coach' })
    await add(playerId)
    await add(player2Id)
    await db
      .update(organizationMembers)
      .set({ canAcceptPayment: true })
      .where(inArray(organizationMembers.userId, [coachId]))
    const coachedEventId = (
      await eventService.create(
        { userId: ownerId },
        orgId,
        mkEvent('Тренировка', [coachId, coachNoFlagId]),
      )
    ).id
    otherEventId = (await eventService.create({ userId: ownerId }, orgId, mkEvent('Игра'))).id
    const foreignEventId = (
      await eventService.create({ userId: otherOwnerId }, otherOrgId, mkEvent('Чужая'))
    ).id
    await memberService.add(
      { userId: otherOwnerId },
      { organizationId: otherOrgId, userId: playerId },
    )
    const book = async (org: number, eventId: number) => {
      const res = await request('POST', `/api/organizations/${org}/events/${eventId}/bookings`, {
        user: playerId,
        body: { method: 'transfer' },
      })
      expect(res.status, res.text.slice(0, 200)).toBe(200)
      return (res.body as { booking: { id: number } }).booking.id
    }
    bookingId = await book(orgId, coachedEventId)
    otherEventBookingId = await book(orgId, otherEventId)
    foreignBookingId = await book(otherOrgId, foreignEventId)
  })

  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  it('player claims, reads and withdraws own booking; amounts in minor units', async () => {
    const res = await claim(playerId, bookingId)
    expect(res.status, res.text.slice(0, 200)).toBe(200)
    expect((res.body as ClaimBody).claim).toMatchObject({
      bookingId,
      state: 'claimed',
      claimMethod: 'transfer',
      amount: 1500,
      currency: 'BYN',
      seats: 1,
    })
    const read = await request('GET', `${base(bookingId)}/payment-claim`, { user: playerId })
    expect(read.status).toBe(200)
    expect((read.body as ClaimBody).claim.state).toBe('claimed')
    const del = await request('DELETE', `${base(bookingId)}/payment-claim`, { user: playerId })
    expect(del.status).toBe(200)
    expect((del.body as ClaimBody).claim).toMatchObject({ state: 'unpaid', claimMethod: null })
  })

  it('invalid method is 422; the other player gets 404 and changes nothing', async () => {
    const bad = await claim(playerId, bookingId, { method: 'online' })
    expect(bad.status).toBe(422)
    const foreign = await claim(player2Id, bookingId)
    expect(foreign.status).toBe(404)
    expect(
      (await request('DELETE', `${base(bookingId)}/payment-claim`, { user: player2Id })).status,
    ).toBe(404)
    expect(
      (await request('GET', `${base(bookingId)}/payment-claim`, { user: player2Id })).status,
    ).toBe(404)
    expect((await paymentOf(bookingId)).claimedAt).toBeNull()
  })

  it('owner, organizer and the flagged event coach confirm; second confirm is 409', async () => {
    await claim(playerId, bookingId)
    const res = await decide(coachId, bookingId)
    expect(res.status, res.text.slice(0, 200)).toBe(200)
    expect((res.body as ClaimBody).claim.state).toBe('confirmed')
    const again = await decide(ownerId, bookingId)
    expect(again.status).toBe(409)
    expect(again.text).toContain('payment.not_pending')
    const p = await paymentOf(bookingId)
    expect(p).toMatchObject({ status: 'succeeded', confirmedByUserId: coachId })
    const incomes = await db.select().from(ledgerEntries).where(eq(ledgerEntries.paymentId, p.id))
    expect(incomes).toHaveLength(1)
    expect(incomes[0]!.createdByUserId).toBe(coachId)

    await claim(playerId, otherEventBookingId)
    expect((await decide(organizerId, otherEventBookingId, 'reject')).status).toBe(200)
    expect((await paymentOf(otherEventBookingId)).status).toBe('pending')
    expect((await decide(organizerId, otherEventBookingId, 'reject')).status).toBe(409)
  })

  it('coach without the flag, coach of another event, player and play mode get 403 without money', async () => {
    await claim(playerId, bookingId)
    await claim(playerId, otherEventBookingId)
    for (const [user, id] of [
      [coachNoFlagId, bookingId],
      [coachId, otherEventBookingId],
      [player2Id, bookingId],
      [playerId, bookingId],
    ] as const) {
      const res = await decide(user, id)
      expect(res.status, `user ${user}`).toBe(403)
      expect(res.text).not.toMatch(/amount|1500/)
    }
    expect(
      (await decide(ownerId, bookingId, 'confirm', orgId, { 'x-vt-mode': 'play' })).status,
    ).toBe(403)
    const coachRead = await request('GET', `${base(bookingId)}/payment-claim`, {
      user: coachNoFlagId,
    })
    expect(coachRead.status).toBe(403)
    expect(coachRead.text).not.toMatch(/amount|claimed|1500/)
    expect((await paymentOf(bookingId)).status).toBe('pending')
  })

  it('bad decision is 422', async () => {
    await claim(playerId, bookingId)
    const res = await decide(ownerId, bookingId, 'maybe')
    expect(res.status).toBe(422)
  })

  it('IDOR: a booking of another group through own group is 404 and changes nothing', async () => {
    expect((await claim(playerId, foreignBookingId)).status).toBe(404)
    expect((await decide(ownerId, foreignBookingId)).status).toBe(404)
    // владелец чужой группы не подтверждает запись этой группы через свою
    await claim(playerId, bookingId)
    expect((await decide(otherOwnerId, bookingId, 'confirm', otherOrgId)).status).toBe(404)
    expect((await decide(otherOwnerId, bookingId)).status).toBe(403)
    expect((await paymentOf(foreignBookingId)).claimedAt).toBeNull()
    expect((await paymentOf(bookingId)).status).toBe('pending')
  })

  it('ledger history carries the source column', async () => {
    await claim(playerId, bookingId)
    await decide(ownerId, bookingId)
    const res = await request('GET', `/api/organizations/${orgId}/ledger`, { user: ownerId })
    expect(res.status, res.text.slice(0, 200)).toBe(200)
    expect(res.text).toContain('"source":"confirmation"')
  })
})
