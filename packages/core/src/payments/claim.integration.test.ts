import {
  and,
  auditLog,
  bookings,
  closeDb,
  db,
  eq,
  events,
  inArray,
  ledgerEntries,
  organizationMembers,
  organizations,
  payments,
  sql,
  users,
} from '@volley-time/db'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isAttendanceMarkable } from '../bookings/markable'
import { bookingService, toCoachRosterRow } from '../bookings/service'
import { eventPricingService } from '../events/pricing-service'
import { eventService } from '../events/service'
import { ledgerService } from '../ledger/service'
import { memberService } from '../members/service'
import { organizationService } from '../organizations/service'

import { paymentClaimService } from './claim'
import { paymentService } from './service'

/**
 * Task 30.2.2 (P-20): «Я оплатил» — заявление игрока, снятие, подтверждение организатором или
 * тренером с флагом (и отказ), операция кассы с источником; граничные случаи денег.
 */
describe('payment claim (integration, 30.2.2)', { timeout: 60_000 }, () => {
  const HOUR = 3600_000
  let ownerId: number
  let organizerId: number
  let coachId: number
  let coachNoFlagId: number
  let otherCoachId: number
  let playerId: number
  let player2Id: number
  let orgId: number
  let eventId: number

  async function newUser(tag: string) {
    const [u] = await db
      .insert(users)
      .values({ email: `claim-${tag}-${Math.random()}@t.by`, name: `Name ${tag}` })
      .returning()
    return u!.id
  }
  const mkEvent = (extra: Record<string, unknown> = {}) =>
    eventService.create({ userId: ownerId }, orgId, {
      title: 'Игра',
      startsAt: new Date(Date.now() + 48 * HOUR),
      endsAt: new Date(Date.now() + 50 * HOUR),
      capacity: 10,
      price: 1500,
      ...extra,
    } as never)
  const book = (userId: number, evId = eventId, input: Record<string, unknown> = {}) =>
    bookingService.book({ userId }, orgId, evId, { method: 'transfer', ...input } as never)
  const livePayments = async (bookingId: number) =>
    db.select().from(payments).where(eq(payments.bookingId, bookingId)).orderBy(payments.id)
  const incomesOf = async (paymentIds: number[]) =>
    paymentIds.length
      ? db
          .select()
          .from(ledgerEntries)
          .where(
            and(inArray(ledgerEntries.paymentId, paymentIds), eq(ledgerEntries.type, 'income')),
          )
          .orderBy(ledgerEntries.id)
      : []
  const audits = (action: string) =>
    db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(auditLog.id)
  const as = (userId: number) => ({ userId })

  beforeEach(async () => {
    await db.delete(organizations)
    await db.delete(users)
    ownerId = await newUser('owner')
    organizerId = await newUser('organizer')
    coachId = await newUser('coach')
    coachNoFlagId = await newUser('coach-noflag')
    otherCoachId = await newUser('coach-other')
    playerId = await newUser('player')
    player2Id = await newUser('player2')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Claims' })).id
    const add = (userId: number, extra: Record<string, unknown> = {}) =>
      memberService.add({ userId: ownerId }, { organizationId: orgId, userId, ...extra } as never)
    await add(organizerId, { role: 'organizer' })
    await add(coachId, { role: 'coach' })
    await add(coachNoFlagId, { role: 'coach' })
    await add(otherCoachId, { role: 'coach' })
    await add(playerId)
    await add(player2Id)
    await db
      .update(organizationMembers)
      .set({ canAcceptPayment: true })
      .where(inArray(organizationMembers.userId, [coachId, otherCoachId]))
    eventId = (await mkEvent({ coachUserIds: [coachId, coachNoFlagId] })).id
  })

  afterEach(() => vi.unstubAllEnvs())

  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  it('player claims by transfer: claimed, payment still pending, nothing in the cashbox', async () => {
    const b = await book(playerId)
    const state = await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    expect(state).toMatchObject({
      bookingId: b.id,
      state: 'claimed',
      claimMethod: 'transfer',
      amount: 1500,
      currency: 'BYN',
      seats: 1,
    })
    expect(state.claimedAt).toBeInstanceOf(Date)
    const [p] = await livePayments(b.id)
    expect(p).toMatchObject({ status: 'pending', claimMethod: 'transfer' })
    expect(await incomesOf([p!.id])).toHaveLength(0)
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, b.id))
    expect(booking!.status).toBe('pending_payment')
    expect(await audits('payment.claimed')).toHaveLength(1)
    // «ждёт подтверждения» — ещё не оплата: запись не отмечается (30.2.1)
    expect(
      isAttendanceMarkable({ status: booking!.status, paymentStatus: p!.status }, 'fixed'),
    ).toBe(false)
  })

  it('repeated claim is idempotent; a new method replaces the old one', async () => {
    const b = await book(playerId)
    const first = await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    const again = await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    expect(again.claimedAt).toEqual(first.claimedAt)
    expect(await audits('payment.claimed')).toHaveLength(1)
    const cash = await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'cash' })
    expect(cash).toMatchObject({ state: 'claimed', claimMethod: 'cash' })
    expect(await audits('payment.claimed')).toHaveLength(2)
  })

  it('rejects an invalid method and a foreign booking (404, nothing changes)', async () => {
    const b = await book(playerId)
    await expect(
      paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'online' } as never),
    ).rejects.toThrow()
    await expect(
      paymentClaimService.claim(as(player2Id), orgId, b.id, { method: 'cash' }),
    ).rejects.toMatchObject({ code: 'booking.not_found' })
    const otherOrg = (await organizationService.create({ userId: ownerId }, { name: 'Other' })).id
    await expect(
      paymentClaimService.claim(as(playerId), otherOrg, b.id, { method: 'cash' }),
    ).rejects.toMatchObject({ code: 'booking.not_found' })
    const [p] = await livePayments(b.id)
    expect(p!.claimedAt).toBeNull()
  })

  it('player withdraws the claim; withdraw is idempotent; foreign player cannot', async () => {
    const b = await book(playerId)
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    await expect(paymentClaimService.withdraw(as(player2Id), orgId, b.id)).rejects.toMatchObject({
      code: 'booking.not_found',
    })
    const state = await paymentClaimService.withdraw(as(playerId), orgId, b.id)
    expect(state).toMatchObject({ state: 'unpaid', claimMethod: null, claimedAt: null })
    expect((await paymentClaimService.withdraw(as(playerId), orgId, b.id)).state).toBe('unpaid')
    expect(await audits('payment.claim_withdrawn')).toHaveLength(1)
  })

  it('confirm after a claim: income by the confirmer, source and method from the claim', async () => {
    const b = await book(playerId, eventId, { method: 'cash' })
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    const state = await paymentClaimService.decide(as(organizerId), orgId, b.id, {
      decision: 'confirm',
    })
    expect(state).toMatchObject({ state: 'confirmed' })
    const [p] = await livePayments(b.id)
    expect(p).toMatchObject({ status: 'succeeded', confirmedByUserId: organizerId })
    const incomes = await incomesOf([p!.id])
    expect(incomes).toHaveLength(1)
    expect(incomes[0]).toMatchObject({ amount: 1500, createdByUserId: organizerId })
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, b.id))
    expect(booking!.status).toBe('confirmed')
    const [row] = await ledgerService.listHistory(as(ownerId), orgId)
    expect(row).toMatchObject({
      source: 'confirmation',
      method: 'transfer',
      event: { id: eventId },
      payer: { name: 'Name player' },
      author: { name: 'Name organizer' },
    })
    expect(await audits('payment.claim_confirmed')).toHaveLength(1)
    // подтверждённое нельзя снять и нельзя подтвердить ещё раз
    await expect(paymentClaimService.withdraw(as(playerId), orgId, b.id)).rejects.toMatchObject({
      code: 'payment.not_pending',
    })
    await expect(
      paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'confirm' }),
    ).rejects.toMatchObject({ code: 'payment.not_pending' })
    expect(await incomesOf([p!.id])).toHaveLength(1)
  })

  it('cash confirmed without a claim is «на зале»; manual entries are «вручную»', async () => {
    const b = await book(playerId, eventId, { method: 'cash' })
    await paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'confirm' })
    await ledgerService.addExpense(as(ownerId), orgId, {
      category: 'rent',
      amount: 4200,
      description: 'Аренда',
    })
    const rows = await ledgerService.listHistory(as(ownerId), orgId)
    expect(rows.map((r) => r.source).sort()).toEqual(['at_venue', 'manual'])
  })

  it('two people confirm concurrently: exactly one income, cashbox = confirmed sum', async () => {
    for (let run = 0; run < 3; run++) {
      const ev = await mkEvent({ coachUserIds: [coachId] })
      const b = await book(playerId, ev.id)
      await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
      const results = await Promise.allSettled(
        [ownerId, organizerId, coachId].map((u) =>
          paymentClaimService.decide(as(u), orgId, b.id, { decision: 'confirm' }),
        ),
      )
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      for (const r of results.filter((x) => x.status === 'rejected') as PromiseRejectedResult[])
        expect(r.reason).toMatchObject({ code: 'payment.not_pending' })
      const ps = await livePayments(b.id)
      expect(await incomesOf(ps.map((p) => p.id))).toHaveLength(1)
    }
    const incomes = await db
      .select()
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.organizationId, orgId), eq(ledgerEntries.type, 'income')))
    const paid = await db
      .select()
      .from(payments)
      .where(and(eq(payments.organizationId, orgId), eq(payments.status, 'succeeded')))
    const total = (rows: { amount: number }[]) => rows.reduce((a, r) => a + r.amount, 0)
    expect(total(incomes)).toBe(total(paid))
    expect(total(paid)).toBe(3 * 1500)
  })

  it('confirm vs reject concurrently: serialized, one income, a late reject is 409', async () => {
    for (let run = 0; run < 3; run++) {
      const ev = await mkEvent()
      const b = await book(playerId, ev.id)
      await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
      const [confirm, reject] = await Promise.allSettled([
        paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'confirm' }),
        paymentClaimService.decide(as(organizerId), orgId, b.id, { decision: 'reject' }),
      ])
      // подтверждение не требует заявления: после отказа оно всё равно проходит (наличные на игре)
      expect(confirm!.status).toBe('fulfilled')
      if (reject!.status === 'rejected')
        expect(reject.reason).toMatchObject({ code: 'payment.not_pending' })
      const [p] = await livePayments(b.id)
      expect(p!.status).toBe('succeeded')
      expect(await incomesOf([p!.id])).toHaveLength(1)
    }
  })

  it('reject keeps the booking and the pending payment; player can claim again', async () => {
    const b = await book(playerId)
    await expect(
      paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'reject' }),
    ).rejects.toMatchObject({ code: 'payment.claim_not_found' })
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    const rejected = await paymentClaimService.decide(as(coachId), orgId, b.id, {
      decision: 'reject',
    })
    expect(rejected).toMatchObject({ state: 'rejected', claimMethod: 'transfer' })
    const [p] = await livePayments(b.id)
    expect(p).toMatchObject({ status: 'pending', claimRejectedByUserId: coachId })
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, b.id))
    expect(booking!.status).toBe('pending_payment')
    await expect(
      paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'reject' }),
    ).rejects.toMatchObject({ code: 'payment.claim_not_found' })
    expect(await audits('payment.claim_rejected')).toHaveLength(1)
    const again = await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'cash' })
    expect(again).toMatchObject({ state: 'claimed', claimMethod: 'cash' })
    const [p2] = await livePayments(b.id)
    expect(p2!.claimRejectedAt).toBeNull()
  })

  it('roles: coach without the flag, coach of another event, player → forbidden', async () => {
    const b = await book(playerId)
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    for (const u of [coachNoFlagId, otherCoachId, player2Id, playerId]) {
      for (const decision of ['confirm', 'reject'] as const)
        await expect(
          paymentClaimService.decide(as(u), orgId, b.id, { decision }),
        ).rejects.toMatchObject({ code: expect.stringMatching(/^forbidden\./) })
    }
    // режим «Играю»: управляющий с правами игрока
    const [ownerMember] = await db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, ownerId))
    await expect(
      paymentClaimService.decide(
        { userId: ownerId, member: { ...ownerMember!, role: 'player', canAcceptPayment: false } },
        orgId,
        b.id,
        { decision: 'confirm' },
      ),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^forbidden\./) })
    const [p] = await livePayments(b.id)
    expect(p!.status).toBe('pending')
    // тренер без флага не видит ни статуса, ни суммы
    await expect(paymentClaimService.read(as(coachNoFlagId), orgId, b.id)).rejects.toMatchObject({
      code: expect.stringMatching(/^forbidden\./),
    })
    expect((await paymentClaimService.read(as(coachId), orgId, b.id)).state).toBe('claimed')
  })

  it('cancelled booking or event: claim and confirm are refused, nothing reaches the cashbox', async () => {
    const b = await book(playerId)
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    await bookingService.cancel(as(playerId), b.id)
    await expect(
      paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'confirm' }),
    ).rejects.toMatchObject({ code: 'booking.not_payable' })
    await expect(
      paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' }),
    ).rejects.toMatchObject({ code: 'booking.not_payable' })

    const ev = await mkEvent()
    const b2 = await book(player2Id, ev.id)
    await paymentClaimService.claim(as(player2Id), orgId, b2.id, { method: 'transfer' })
    await eventService.cancel(as(ownerId), ev.id)
    await expect(
      paymentClaimService.decide(as(ownerId), orgId, b2.id, { decision: 'confirm' }),
    ).rejects.toMatchObject({ code: 'booking.not_payable' })
    const ps = [...(await livePayments(b.id)), ...(await livePayments(b2.id))]
    expect(ps.every((p) => p.status === 'cancelled')).toBe(true)
    expect(await incomesOf(ps.map((p) => p.id))).toHaveLength(0)
  })

  it('free bookings need no claim', async () => {
    const free = await mkEvent({ price: 0 })
    const b = await bookingService.book(as(playerId), orgId, free.id, { method: 'free' })
    await expect(
      paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'cash' }),
    ).rejects.toMatchObject({ code: 'booking.payment_not_required' })
    expect((await paymentClaimService.read(as(playerId), orgId, b.id)).state).toBe('not_required')
    await expect(
      paymentClaimService.decide(as(ownerId), orgId, b.id, { decision: 'confirm' }),
    ).rejects.toMatchObject({ code: 'booking.payment_not_required' })
  })

  it('several seats: claim covers every unpaid seat, confirm books one income per seat', async () => {
    vi.stubEnv('EVENT_MULTI_SEAT_ENABLED', 'true')
    await db.update(organizations).set({ maxSeatsPerBooking: 5 }).where(eq(organizations.id, orgId))
    const b = await book(playerId, eventId, { seats: 3 })
    const state = await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    expect(state).toMatchObject({ state: 'claimed', seats: 3, amount: 4500 })
    expect((await livePayments(b.id)).every((p) => p.claimMethod === 'transfer')).toBe(true)
    await paymentClaimService.decide(as(coachId), orgId, b.id, { decision: 'confirm' })
    const ps = await livePayments(b.id)
    expect(ps.every((p) => p.status === 'succeeded')).toBe(true)
    const incomes = await incomesOf(ps.map((p) => p.id))
    expect(incomes.map((i) => i.amount)).toEqual([1500, 1500, 1500])
    expect(incomes.every((i) => i.createdByUserId === coachId)).toBe(true)
  })

  it('split: nothing to claim before settlement; the settled share is claimed and confirmed', async () => {
    vi.stubEnv('EVENT_SPLIT_PRICING_ENABLED', 'true')
    const ev = await mkEvent({ price: 0, priceMode: 'split', targetAmount: 10000 })
    const b1 = await book(playerId, ev.id)
    const b2 = await book(player2Id, ev.id)
    await bookingService.book(as(ownerId), orgId, ev.id, { method: 'cash' })
    await expect(
      paymentClaimService.claim(as(playerId), orgId, b1.id, { method: 'transfer' }),
    ).rejects.toMatchObject({ code: 'booking.payment_not_required' })
    await eventPricingService.settle(as(ownerId), orgId, ev.id)
    const s1 = await paymentClaimService.claim(as(playerId), orgId, b1.id, { method: 'transfer' })
    const s2 = await paymentClaimService.read(as(player2Id), orgId, b2.id)
    // 10000 / 3: доли 3334 + 3333 + 3333 (D-01)
    expect([s1.amount, s2.amount].every((a) => a === 3333 || a === 3334)).toBe(true)
    const [p] = await livePayments(b1.id)
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, b1.id))
    // «ждёт подтверждения» на split — доля не оплачена, запись не отмечается (30.2.1)
    expect(
      isAttendanceMarkable({ status: booking!.status, paymentStatus: p!.status }, 'split'),
    ).toBe(false)
    await paymentClaimService.decide(as(ownerId), orgId, b1.id, { decision: 'confirm' })
    expect((await incomesOf([p!.id]))[0]!.amount).toBe(s1.amount)
    const [after] = await livePayments(b1.id)
    expect(after!.status).toBe('succeeded')
  })

  it('read: owner of the booking and managers; amounts are minor units', async () => {
    const b = await book(playerId)
    expect(await paymentClaimService.read(as(playerId), orgId, b.id)).toMatchObject({
      state: 'unpaid',
      amount: 1500,
      currency: 'BYN',
    })
    expect((await paymentClaimService.read(as(organizerId), orgId, b.id)).state).toBe('unpaid')
    await expect(paymentClaimService.read(as(player2Id), orgId, b.id)).rejects.toMatchObject({
      code: 'booking.not_found',
    })
    const [ev] = await db.select().from(events).where(eq(events.id, eventId))
    expect(ev!.status).toBe('published')
  })

  it('confirm through the old payments route keeps the claim as the cashbox source', async () => {
    const b = await book(playerId)
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'cash' })
    const [p] = await livePayments(b.id)
    await paymentService.confirm(as(ownerId), p!.id, { orgId })
    const [row] = await ledgerService.listHistory(as(ownerId), orgId)
    expect(row).toMatchObject({ source: 'at_venue', method: 'cash' })
  })

  it('claim method colours only the confirmation row: a refund keeps the payment method', async () => {
    const b = await book(playerId, eventId, { method: 'cash' })
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    await paymentClaimService.decide(as(organizerId), orgId, b.id, { decision: 'confirm' })
    const [p] = await livePayments(b.id)
    await paymentService.refund(as(ownerId), p!.id, 'Возврат')
    const rows = await ledgerService.listHistory(as(ownerId), orgId)
    const refund = rows.find((r) => r.category === 'refund')
    const income = rows.find((r) => r.category === 'payment_income')
    expect(income).toMatchObject({ source: 'confirmation', method: 'transfer' })
    expect(refund).toMatchObject({ source: 'refund', method: 'cash' })
  })

  it('online payments are «система», not a player confirmation', async () => {
    const b = await book(playerId)
    const [p] = await livePayments(b.id)
    await db.update(payments).set({ method: 'online' }).where(eq(payments.id, p!.id))
    await paymentService.confirm(as(ownerId), p!.id, { orgId })
    const [row] = await ledgerService.listHistory(as(ownerId), orgId)
    expect(row).toMatchObject({ source: 'system', method: 'online' })
  })

  it('the right to confirm is rechecked under the event lock (flag revoked while waiting)', async () => {
    const b = await book(playerId)
    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    // как в запросе API: участник прочитан до блокировки и устарел
    const [stale] = await db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, coachId))
    expect(stale!.canAcceptPayment).toBe(true)
    let waiting!: Promise<unknown>
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${eventId})`)
      waiting = paymentClaimService
        .decide({ userId: coachId, member: stale }, orgId, b.id, { decision: 'confirm' })
        .then(
          () => 'confirmed',
          (e: { code?: string }) => e.code,
        )
      await new Promise((r) => setTimeout(r, 400))
      await tx
        .update(organizationMembers)
        .set({ canAcceptPayment: false })
        .where(eq(organizationMembers.userId, coachId))
    })
    expect(await waiting).toBe('forbidden.accept_payment')
    const [p] = await livePayments(b.id)
    expect(p!.status).toBe('pending')
    expect(await incomesOf([p!.id])).toHaveLength(0)
  })

  it('pending list and roster carry the active claim; the coach roster row has none', async () => {
    const b = await book(playerId)
    const rowOf = async () => {
      const rosterRow = (await bookingService.listByEvent(as(ownerId), orgId, eventId)).find(
        (r) => r.id === b.id,
      )!
      const pendingRow = (await paymentService.listPending(as(ownerId), orgId)).find(
        (r) => r.bookingId === b.id,
      )!
      return { rosterRow, pendingRow }
    }
    let { rosterRow, pendingRow } = await rowOf()
    expect(rosterRow.paymentClaim).toBeNull()
    expect(pendingRow.claim).toBeNull()

    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'transfer' })
    ;({ rosterRow, pendingRow } = await rowOf())
    expect(rosterRow.paymentClaim).toMatchObject({
      method: 'transfer',
      amount: 1500,
      currency: 'BYN',
    })
    expect(rosterRow.paymentClaim!.claimedAt).toBeInstanceOf(Date)
    expect(pendingRow.claim).toMatchObject({ method: 'transfer', amount: 1500, currency: 'BYN' })
    // тренер без флага: в строке состава нет ни заявления, ни других денег
    expect(Object.keys(toCoachRosterRow(rosterRow))).not.toContain('paymentClaim')

    await paymentClaimService.decide(as(organizerId), orgId, b.id, { decision: 'reject' })
    ;({ rosterRow, pendingRow } = await rowOf())
    expect(rosterRow.paymentClaim).toBeNull()
    expect(pendingRow.claim).toBeNull()

    await paymentClaimService.claim(as(playerId), orgId, b.id, { method: 'cash' })
    await paymentClaimService.withdraw(as(playerId), orgId, b.id)
    ;({ rosterRow, pendingRow } = await rowOf())
    expect(rosterRow.paymentClaim).toBeNull()
    expect(pendingRow.claim).toBeNull()
  })
})
