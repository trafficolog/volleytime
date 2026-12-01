import {
  accounts,
  auditLog,
  bookings,
  closeDb,
  db,
  eq,
  eventInviteRequests,
  eventSeries,
  events,
  and,
  inArray,
  ledgerEntries,
  organizationMembers,
  organizationOwnershipTransfers,
  organizations,
  payments,
  seriesAutoBookings,
  sessions,
  sql,
  subscriptionPlans,
  subscriptions,
  userDuplicateDismissals,
  userMerges,
  users,
} from '@volley-time/db'
import { deleteUsersAndMerges, grantPlatformRole } from '@volley-time/db/test-utils'
import { PLATFORM_ROLES, type PlatformRole } from '@volley-time/shared'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { ForbiddenError } from '../permissions/errors'

import { PlatformUserError } from './errors'
import { platformUserMergeService as svc } from './user-merge'

/**
 * Task 30.4.4 (R-11): склейка дублей пользователей. Решения владельца 2026-12-01 (Q1–Q9) — в
 * карточке. Часы фиксированы (`now`): срок отмены не зависит от даты запуска.
 */
describe('platformUserMergeService (integration)', { timeout: 120_000 }, () => {
  const now = new Date('2026-12-01T12:00:00.000Z')
  const later = (days: number) => new Date(now.getTime() + days * 86_400_000)
  let seq = 0
  const json = (v: unknown) =>
    JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? x.toString() : x))
  const staff = {} as Record<PlatformRole, number>
  let orgOwner: number
  let orgId: number

  const newUser = async (
    label: string,
    extra: Partial<typeof users.$inferInsert> = {},
  ): Promise<number> =>
    (
      await db
        .insert(users)
        .values({ name: label, createdAt: new Date('2026-01-01T00:00:00Z'), ...extra })
        .returning()
    )[0]!.id
  const emailUser = (label: string, extra: Partial<typeof users.$inferInsert> = {}) =>
    newUser(label, { email: `u${++seq}@t.by`, emailVerified: true, ...extra })
  const tgUser = async (label: string, extra: Partial<typeof users.$inferInsert> = {}) => {
    const tg = BigInt(700_000 + ++seq)
    const id = await newUser(label, {
      telegramUserId: tg,
      telegramUsername: `tg_${seq}`,
      createdAt: new Date('2026-06-01T00:00:00Z'),
      ...extra,
    })
    await db.insert(accounts).values({ userId: id, providerId: 'telegram', accountId: String(tg) })
    return id
  }
  const join = (
    userId: number,
    role: 'owner' | 'organizer' | 'coach' | 'player' | 'assistant',
    status: 'active' | 'pending' | 'left' | 'blocked' = 'active',
    org = orgId,
  ) => db.insert(organizationMembers).values({ organizationId: org, userId, role, status })
  const newOrg = async (owner: number) => {
    const [o] = await db
      .insert(organizations)
      .values({ name: `Org ${++seq}`, slug: `org-${seq}`, ownerUserId: owner })
      .returning()
    await join(owner, 'owner', 'active', o!.id)
    return o!.id
  }
  const newEvent = async () =>
    (
      await db
        .insert(events)
        .values({
          organizationId: orgId,
          createdByUserId: orgOwner,
          title: `E${++seq}`,
          startsAt: later(3),
          endsAt: later(3.1),
          capacity: 10,
          price: 1500,
          status: 'published',
        })
        .returning()
    )[0]!.id
  const book = async (
    userId: number,
    eventId: number,
    status: 'confirmed' | 'cancelled' | 'pending_payment' = 'confirmed',
  ) =>
    (
      await db
        .insert(bookings)
        .values({ eventId, userId, organizationId: orgId, status, method: 'cash' })
        .returning()
    )[0]!.id
  const pay = async (userId: number, bookingId: number, status: 'succeeded' | 'pending') => {
    const [p] = await db
      .insert(payments)
      .values({
        organizationId: orgId,
        userId,
        bookingId,
        bookingIncarnation: 1,
        amount: 1500,
        method: 'cash',
        status,
      })
      .returning()
    if (status === 'succeeded') {
      await db.insert(ledgerEntries).values({
        organizationId: orgId,
        type: 'income',
        category: 'payment_income',
        amount: 1500,
        paymentId: p!.id,
      })
    }
    return p!.id
  }
  const newSeries = async () =>
    (
      await db
        .insert(eventSeries)
        .values({
          organizationId: orgId,
          createdByUserId: orgOwner,
          rule: {},
          template: {},
          timezone: 'Europe/Minsk',
        })
        .returning()
    )[0]!.id
  const subscribe = async (userId: number) => {
    const [plan] = await db
      .insert(subscriptionPlans)
      .values({ organizationId: orgId, name: `P${++seq}`, totalSessions: 8, price: 9000 })
      .returning()
    const [s] = await db
      .insert(subscriptions)
      .values({
        organizationId: orgId,
        userId,
        planId: plan!.id,
        totalSessions: 8,
        usedSessions: 3,
        status: 'active',
      })
      .returning()
    return s!.id
  }
  const session = (userId: number) =>
    db.insert(sessions).values({ userId, token: `tok-${userId}-${++seq}`, expiresAt: later(30) })
  const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!
  const ownersOf = async (table: 'bookings' | 'payments' | 'subscriptions', ids: number[]) => {
    const t = { bookings, payments, subscriptions }[table]
    return (await db.select({ id: t.id, userId: t.userId }).from(t).where(inArray(t.id, ids)))
      .sort((a, b) => a.id - b.id)
      .map((r) => r.userId)
  }
  const money = async () =>
    JSON.stringify(
      await Promise.all([
        db.execute(sql`SELECT id, amount, status, currency FROM payments ORDER BY id`),
        db.execute(
          sql`SELECT id, total_sessions, used_sessions, status FROM subscriptions ORDER BY id`,
        ),
        db.execute(
          sql`SELECT coalesce(sum(amount), 0)::int AS total, count(*)::int AS n FROM ledger_entries`,
        ),
      ]),
    )
  const merge = (primaryUserId: number, secondaryUserId: number, actor = staff.owner, at = now) =>
    svc.merge({ userId: actor }, { primaryUserId, secondaryUserId }, at)
  const codeOf = async (p: Promise<unknown>) => {
    try {
      await p
    } catch (e) {
      return (e as { code?: string }).code
    }
    return 'resolved'
  }

  async function clean() {
    await db.delete(auditLog)
    await db.delete(organizations)
    await deleteUsersAndMerges()
  }

  beforeEach(async () => {
    await clean()
    for (const role of PLATFORM_ROLES) {
      staff[role] = await emailUser(`staff-${role}`)
      await grantPlatformRole(staff[role], role)
    }
    orgOwner = await emailUser('org-owner')
    orgId = await newOrg(orgOwner)
  })
  afterAll(async () => {
    await clean()
    await closeDb()
  })

  describe('access (Q8: only Owner and Admin)', () => {
    it('Finance, Moderator, Support, Analyst and outsiders get ForbiddenError; nothing changes', async () => {
      const primary = await emailUser('p')
      const secondary = await tgUser('s')
      const other = await emailUser('o')
      const tg = await tgUser('t')
      const [m] = [await merge(primary, secondary)]
      const before = json(await db.select().from(users).orderBy(users.id))
      const audits = await db.$count(auditLog)
      for (const actor of [
        staff.finance,
        staff.moderator,
        staff.support,
        staff.analyst,
        orgOwner,
        999_999,
      ]) {
        const ctx = { userId: actor }
        for (const call of [
          () => svc.duplicates(ctx),
          () => svc.dismiss(ctx, { userIds: [other, tg] }),
          () => svc.merge(ctx, { primaryUserId: other, secondaryUserId: tg }, now),
          () => svc.list(ctx, now),
          () => svc.undo(ctx, m!.id, now),
        ]) {
          await expect(call(), `actor ${actor}`).rejects.toBeInstanceOf(ForbiddenError)
        }
      }
      expect(await db.$count(auditLog)).toBe(audits)
      expect(await db.$count(userDuplicateDismissals)).toBe(0)
      expect(await db.$count(userMerges)).toBe(1)
      expect(json(await db.select().from(users).orderBy(users.id))).toBe(before)
    })

    it('Owner and Admin can list, merge and undo', async () => {
      for (const actor of [staff.owner, staff.admin]) {
        const p = await emailUser(`p${actor}`)
        const s = await tgUser(`s${actor}`)
        await expect(svc.duplicates({ userId: actor })).resolves.toHaveProperty('pairs')
        const merged = await merge(p, s, actor)
        expect((await svc.list({ userId: actor }, now)).items.map((i) => i.id)).toContain(merged.id)
        await expect(svc.undo({ userId: actor }, merged.id, now)).resolves.toMatchObject({
          id: merged.id,
        })
      }
    })
  })

  describe('merge', () => {
    it('moves bookings, payments, subscriptions, memberships, ownership and sign-in in one step', async () => {
      const primary = await emailUser('Ivan')
      const secondary = await tgUser('Ivan')
      await join(primary, 'player')
      const otherOrg = await newOrg(secondary)
      const e1 = await newEvent()
      const e2 = await newEvent()
      const b1 = await book(secondary, e1)
      const b2 = await book(secondary, e2, 'pending_payment')
      const p1 = await pay(secondary, b1, 'succeeded')
      const p2 = await pay(secondary, b2, 'pending')
      const sub = await subscribe(secondary)
      const series = await newSeries()
      const [ab] = await db
        .insert(seriesAutoBookings)
        .values({ organizationId: orgId, seriesId: series, userId: secondary, method: 'cash' })
        .returning()
      const [ir] = await db
        .insert(eventInviteRequests)
        .values({ organizationId: orgId, eventId: e1, userId: secondary, status: 'approved' })
        .returning()
      await session(secondary)
      await session(primary)
      const secondaryBefore = await userRow(secondary)
      const moneyBefore = await money()

      const result = await merge(primary, secondary)

      expect(result).toMatchObject({
        primary: { id: primary },
        secondary: { id: secondary },
        canUndo: true,
        undoneAt: null,
        moved: {
          bookings: 2,
          payments: 2,
          subscriptions: 1,
          autoBookings: 1,
          inviteRequests: 1,
          memberships: 1,
          mergedMemberships: 0,
          ownedGroups: 1,
          signInMethods: 1,
        },
      })
      expect(await ownersOf('bookings', [b1, b2])).toEqual([primary, primary])
      expect(await ownersOf('payments', [p1, p2])).toEqual([primary, primary])
      expect(await ownersOf('subscriptions', [sub])).toEqual([primary])
      expect(
        (await db.select().from(seriesAutoBookings).where(eq(seriesAutoBookings.id, ab!.id)))[0]!
          .userId,
      ).toBe(primary)
      expect(
        (await db.select().from(eventInviteRequests).where(eq(eventInviteRequests.id, ir!.id)))[0]!
          .userId,
      ).toBe(primary)
      const [org] = await db.select().from(organizations).where(eq(organizations.id, otherOrg))
      expect(org!.ownerUserId).toBe(primary)
      const [ownerRow] = await db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.organizationId, otherOrg))
      expect(ownerRow).toMatchObject({ userId: primary, role: 'owner', status: 'active' })
      // Q5: суммы и статусы денег не меняются, касса не пересчитывается
      expect(await money()).toBe(moneyBefore)
      // Q1: способы входа второй записи у основной, сессии второй удалены
      const p = await userRow(primary)
      expect(p.telegramUserId).toBe(secondaryBefore.telegramUserId)
      expect(p.telegramUsername).toBe(secondaryBefore.telegramUsername)
      expect(p.email).not.toBeNull()
      const s = await userRow(secondary)
      expect(s).toMatchObject({
        telegramUserId: null,
        telegramUsername: null,
        email: null,
        mergedIntoUserId: primary,
      })
      expect(s.mergedAt).not.toBeNull()
      expect((await db.select().from(accounts).where(eq(accounts.userId, primary))).length).toBe(1)
      expect(await db.$count(sessions, eq(sessions.userId, secondary))).toBe(0)
      expect(await db.$count(sessions, eq(sessions.userId, primary))).toBe(1)
      // журнал: одна запись с id склейки, без личных данных
      const trail = await db.select().from(auditLog).where(eq(auditLog.action, 'user.merged'))
      expect(trail).toHaveLength(1)
      expect(trail[0]).toMatchObject({
        userId: staff.owner,
        entityType: 'user',
        entityId: secondary,
      })
      expect(trail[0]!.newValue).toMatchObject({
        mergeId: result.id,
        primaryUserId: primary,
        secondaryUserId: secondary,
        moved: { bookingIds: [b1, b2].sort((a, b) => a - b) },
      })
      expect(JSON.stringify(trail[0]!.newValue)).not.toContain(secondaryBefore.telegramUsername!)
    })

    it('Q2: same group — one membership with the stronger role; group ownership moves to the main account', async () => {
      const primary = await emailUser('p')
      const secondary = await tgUser('s')
      await join(primary, 'player')
      await join(secondary, 'assistant') // устаревшее assistant = coach
      const g2 = await newOrg(secondary)
      await join(primary, 'coach', 'active', g2)
      const g3 = await newOrg(primary)
      await join(secondary, 'organizer', 'active', g3)

      const result = await merge(primary, secondary)
      expect(result.moved).toMatchObject({ memberships: 0, mergedMemberships: 3, ownedGroups: 1 })
      const rows = await db
        .select()
        .from(organizationMembers)
        .where(inArray(organizationMembers.userId, [primary, secondary]))
      const at = (org: number, user: number) =>
        rows.find((r) => r.organizationId === org && r.userId === user)
      expect(at(orgId, primary)).toMatchObject({ role: 'coach', status: 'active' })
      expect(at(g2, primary)).toMatchObject({ role: 'owner', status: 'active' })
      expect(at(g3, primary)).toMatchObject({ role: 'owner', status: 'active' })
      for (const org of [orgId, g2, g3]) {
        expect(at(org, secondary)).toMatchObject({ role: 'player', status: 'left' })
      }
      expect(
        (await db.select().from(organizations).where(eq(organizations.id, g2)))[0]!.ownerUserId,
      ).toBe(primary)

      // отмена возвращает роли и владение как было
      await svc.undo({ userId: staff.owner }, result.id, now)
      const back = await db
        .select()
        .from(organizationMembers)
        .where(inArray(organizationMembers.userId, [primary, secondary]))
      const was = (org: number, user: number) =>
        back.find((r) => r.organizationId === org && r.userId === user)
      expect(was(orgId, primary)).toMatchObject({ role: 'player', status: 'active' })
      expect(was(orgId, secondary)).toMatchObject({ role: 'assistant', status: 'active' })
      expect(was(g2, primary)).toMatchObject({ role: 'coach' })
      expect(was(g2, secondary)).toMatchObject({ role: 'owner', status: 'active' })
      expect(was(g3, primary)).toMatchObject({ role: 'owner' })
      expect(was(g3, secondary)).toMatchObject({ role: 'organizer' })
      expect(
        (await db.select().from(organizations).where(eq(organizations.id, g2)))[0]!.ownerUserId,
      ).toBe(secondary)
    })

    it('Q2: the role of a membership that was left does not raise the main account', async () => {
      const primary = await emailUser('p')
      const secondary = await tgUser('s')
      await join(primary, 'player', 'active')
      await join(secondary, 'organizer', 'left')
      await merge(primary, secondary)
      const [row] = await db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, primary))
      expect(row).toMatchObject({ role: 'player', status: 'active' })
    })

    it('rejects merging an account with itself, unknown, blocked, staff and already merged accounts', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      expect(await codeOf(merge(p, p))).toBe('platform.user_merge_self')
      expect(await codeOf(merge(p, 999_999))).toBe('platform.user_not_found')
      expect(await codeOf(merge(999_999, s))).toBe('platform.user_not_found')
      const blocked = await tgUser('b', { isActive: false })
      expect(await codeOf(merge(p, blocked))).toBe('platform.user_merge_blocked')
      expect(await codeOf(merge(blocked, p))).toBe('platform.user_merge_blocked')
      // Q4: член команды платформы — ни основной, ни второй записью
      expect(await codeOf(merge(staff.analyst, s))).toBe('platform.user_merge_staff')
      expect(await codeOf(merge(p, staff.support))).toBe('platform.user_merge_staff')
      await merge(p, s)
      const third = await emailUser('x')
      expect(await codeOf(merge(third, s))).toBe('platform.user_merged')
      expect(await codeOf(merge(s, third))).toBe('platform.user_merged')
      expect(await codeOf(merge(p, s))).toBe('platform.user_merged')
      expect(await db.$count(userMerges)).toBe(1)
      await expect(
        svc.merge({ userId: staff.owner }, { primaryUserId: 'x' } as never, now),
      ).rejects.toMatchObject({ name: 'ZodError' })
    })

    it('Q3: blocked while both are booked on one event; works once the second booking is cancelled', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const e = await newEvent()
      await book(p, e)
      const sb = await book(s, e)
      const before = await money()
      const err = await merge(p, s).catch((x: unknown) => x)
      expect(err).toBeInstanceOf(PlatformUserError)
      expect(err).toMatchObject({
        code: 'platform.user_merge_conflict',
        details: { conflicts: [{ reason: 'same_event', ids: [e] }] },
      })
      expect((await userRow(s)).mergedIntoUserId).toBeNull()
      expect(await ownersOf('bookings', [sb])).toEqual([s])
      expect(await db.$count(auditLog, eq(auditLog.action, 'user.merged'))).toBe(0)
      expect(await money()).toBe(before)

      await db.update(bookings).set({ status: 'cancelled' }).where(eq(bookings.id, sb))
      const result = await merge(p, s)
      // отменённая запись второй записи остаётся у неё: у основной уже есть запись на событие
      expect(await ownersOf('bookings', [sb])).toEqual([s])
      expect(result.moved.bookings).toBe(0)
    })

    it('owner 2026-12-01 (A): money of the cancelled second booking on a shared event moves to the main account; the booking row stays as history', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const e = await newEvent()
      const pb = await book(p, e)
      const sb = await book(s, e, 'cancelled')
      const paid = await pay(s, sb, 'succeeded')
      const [refunded] = await db
        .insert(payments)
        .values({
          organizationId: orgId,
          userId: s,
          bookingId: sb,
          bookingIncarnation: 1,
          amount: 1500,
          method: 'cash',
          status: 'refunded',
          refundedAt: now,
        })
        .returning()
      const [claimed] = await db
        .insert(payments)
        .values({
          organizationId: orgId,
          userId: s,
          bookingId: sb,
          bookingIncarnation: 1,
          amount: 1500,
          method: 'cash',
          status: 'cancelled',
          claimedAt: now,
          claimMethod: 'cash',
        })
        .returning()
      const moneyIds = [paid, refunded!.id, claimed!.id]
      const before = await money()

      const result = await merge(p, s)
      // bookings_event_user_unique действует на все статусы: строка отменённой записи остаётся у второй
      expect(await ownersOf('bookings', [pb, sb])).toEqual([p, s])
      expect(await ownersOf('payments', moneyIds)).toEqual([p, p, p])
      expect(result.moved).toMatchObject({ bookings: 0, payments: 3 })
      expect(await money()).toBe(before)

      await svc.undo({ userId: staff.owner }, result.id, now)
      expect(await ownersOf('bookings', [pb, sb])).toEqual([p, s])
      expect(await ownersOf('payments', moneyIds)).toEqual([s, s, s])
      expect(await money()).toBe(before)
    })

    it('Q3: blocked by two auto-booking subscriptions of one series; lists every conflict', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s', { email: 'both@t.by' })
      const series = await newSeries()
      await db.insert(seriesAutoBookings).values([
        { organizationId: orgId, seriesId: series, userId: p, method: 'cash' },
        { organizationId: orgId, seriesId: series, userId: s, method: 'cash' },
      ])
      const e = await newEvent()
      await db.insert(eventInviteRequests).values([
        { organizationId: orgId, eventId: e, userId: p },
        { organizationId: orgId, eventId: e, userId: s },
      ])
      const err = await merge(p, s).catch((x: unknown) => x)
      expect(err).toMatchObject({ code: 'platform.user_merge_conflict' })
      const reasons = (err as { details: { conflicts: { reason: string }[] } }).details.conflicts
        .map((c) => c.reason)
        .sort()
      expect(reasons).toEqual(['both_email', 'invite_request', 'same_series'])
      expect(await db.$count(userMerges)).toBe(0)
    })

    it('blocked while the second account has a pending group ownership transfer', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const g = await newOrg(s)
      await db.insert(organizationOwnershipTransfers).values({
        organizationId: g,
        fromUserId: s,
        toUserId: orgOwner,
        tokenHash: 'a'.repeat(64),
        expiresAt: later(2),
      })
      expect(await merge(p, s).catch((x: unknown) => (x as { details?: unknown }).details)).toEqual(
        { conflicts: [{ reason: 'ownership_transfer', ids: [g] }] },
      )
    })

    it('parallel merges of one pair: exactly one succeeds', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const results = await Promise.allSettled([merge(p, s), merge(p, s), merge(s, p)])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      for (const r of results) {
        if (r.status === 'rejected') {
          expect(r.reason).toMatchObject({ code: 'platform.user_merged' })
        }
      }
      expect(await db.$count(userMerges)).toBe(1)
      expect(await db.$count(auditLog, eq(auditLog.action, 'user.merged'))).toBe(1)
    })
  })

  describe('undo', () => {
    it('returns exactly the moved rows and sign-in methods; new data stays with the main account', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const e1 = await newEvent()
      const b1 = await book(s, e1)
      const p1 = await pay(s, b1, 'succeeded')
      const sBefore = await userRow(s)
      const pBefore = await userRow(p)
      const merged = await merge(p, s)
      // после склейки основная запись записалась ещё раз — это остаётся у неё
      const e2 = await newEvent()
      const b2 = await book(p, e2)
      await session(p)
      const before = await money()

      const undone = await svc.undo({ userId: staff.admin }, merged.id, later(6.9))
      expect(undone).toMatchObject({ id: merged.id, canUndo: false })
      expect(undone.undoneAt).not.toBeNull()
      expect(await ownersOf('bookings', [b1, b2])).toEqual([s, p])
      expect(await ownersOf('payments', [p1])).toEqual([s])
      expect(await money()).toBe(before)
      expect(await userRow(s)).toMatchObject({
        telegramUserId: sBefore.telegramUserId,
        telegramUsername: sBefore.telegramUsername,
        mergedIntoUserId: null,
        mergedAt: null,
      })
      expect(await userRow(p)).toMatchObject({
        email: pBefore.email,
        telegramUserId: null,
        telegramUsername: null,
      })
      expect((await db.select().from(accounts).where(eq(accounts.userId, s))).length).toBe(1)
      // сессии не помнят способ входа: отмена закрывает все сессии основной записи
      expect(await db.$count(sessions, eq(sessions.userId, p))).toBe(0)
      const trail = await db.select().from(auditLog).where(eq(auditLog.action, 'user.merge_undone'))
      expect(trail).toHaveLength(1)
      expect(trail[0]).toMatchObject({ userId: staff.admin, entityId: s })
    })

    it('Q6: a group block of the main account after the merge is kept — undo is refused as a conflict, nothing changes', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      await join(p, 'player')
      await join(s, 'organizer')
      const merged = await merge(p, s)
      await db
        .update(organizationMembers)
        .set({ status: 'blocked' })
        .where(eq(organizationMembers.userId, p))
      const members = async () =>
        json(
          await db
            .select()
            .from(organizationMembers)
            .where(inArray(organizationMembers.userId, [p, s]))
            .orderBy(organizationMembers.id),
        )
      const before = await members()

      const err = await svc.undo({ userId: staff.owner }, merged.id, now).catch((x: unknown) => x)
      expect(err).toMatchObject({
        code: 'platform.user_merge_conflict',
        details: { conflicts: [{ reason: 'membership_changed', ids: [orgId] }] },
      })
      expect(await members()).toBe(before)
      expect((await userRow(s)).mergedIntoUserId).toBe(p)
      expect((await db.select().from(userMerges))[0]!.undoneAt).toBeNull()
    })

    it('Q6: ownership of a group that came from the second account was handed over after the merge — undo is refused', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const g = await newOrg(s)
      await join(p, 'player', 'active', g)
      const heir = await emailUser('heir')
      await join(heir, 'organizer', 'active', g)
      const merged = await merge(p, s)
      // основная передала владение группой
      await db.update(organizations).set({ ownerUserId: heir }).where(eq(organizations.id, g))
      await db
        .update(organizationMembers)
        .set({ role: 'organizer' })
        .where(eq(organizationMembers.userId, p))
      await db
        .update(organizationMembers)
        .set({ role: 'owner' })
        .where(eq(organizationMembers.userId, heir))

      const err = await svc.undo({ userId: staff.owner }, merged.id, now).catch((x: unknown) => x)
      expect(err).toMatchObject({ code: 'platform.user_merge_conflict' })
      const reasons = (err as { details: { conflicts: { reason: string; ids: number[] }[] } })
        .details.conflicts
      expect(reasons).toContainEqual({ reason: 'ownership_changed', ids: [g] })
      expect(
        (await db.select().from(organizations).where(eq(organizations.id, g)))[0]!.ownerUserId,
      ).toBe(heir)
      const owners = await db
        .select()
        .from(organizationMembers)
        .where(
          and(eq(organizationMembers.organizationId, g), eq(organizationMembers.role, 'owner')),
        )
      expect(owners.map((r) => r.userId)).toEqual([heir])
      expect((await userRow(s)).mergedIntoUserId).toBe(p)
    })

    it('owner 2026-12-01 (C): a user with merges cannot be hard-deleted', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      await merge(p, s)
      await expect(db.delete(users).where(eq(users.id, s))).rejects.toThrow()
      await expect(db.delete(users).where(eq(users.id, p))).rejects.toThrow()
      expect(await db.$count(userMerges)).toBe(1)
    })

    it('chain A→B→C: undo only in reverse order (LIFO)', async () => {
      const a = await tgUser('a')
      const b = await emailUser('b')
      const c = await newUser('c')
      const ab = await merge(b, a)
      const bc = await merge(c, b)
      expect((await userRow(c)).email).not.toBeNull()
      expect((await userRow(c)).telegramUserId).not.toBeNull()
      expect(await codeOf(svc.undo({ userId: staff.owner }, ab.id, now))).toBe(
        'platform.user_merge_not_last',
      )
      const listed = (await svc.list({ userId: staff.owner }, now)).items
      expect(listed.find((i) => i.id === ab.id)!.canUndo).toBe(false)
      expect(listed.find((i) => i.id === bc.id)!.canUndo).toBe(true)
      await svc.undo({ userId: staff.owner }, bc.id, now)
      await svc.undo({ userId: staff.owner }, ab.id, now)
      expect((await userRow(a)).telegramUserId).not.toBeNull()
      expect((await userRow(b)).email).not.toBeNull()
      expect(await userRow(c)).toMatchObject({ email: null, telegramUserId: null })
    })

    it('refuses after 7 days, twice, and for an unknown merge', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const merged = await merge(p, s)
      expect(await codeOf(svc.undo({ userId: staff.owner }, merged.id, later(7.01)))).toBe(
        'platform.user_merge_expired',
      )
      expect(await codeOf(svc.undo({ userId: staff.owner }, 999_999, now))).toBe(
        'platform.user_merge_not_found',
      )
      await svc.undo({ userId: staff.owner }, merged.id, later(7))
      expect(await codeOf(svc.undo({ userId: staff.owner }, merged.id, later(7)))).toBe(
        'platform.user_merge_undone',
      )
      expect(await db.$count(auditLog, eq(auditLog.action, 'user.merge_undone'))).toBe(1)
      // после отмены пару можно склеить снова
      await expect(merge(p, s)).resolves.toMatchObject({ canUndo: true })
    })

    it('parallel undo of one merge: exactly one succeeds', async () => {
      const p = await emailUser('p')
      const s = await tgUser('s')
      const merged = await merge(p, s)
      const results = await Promise.allSettled([
        svc.undo({ userId: staff.owner }, merged.id, now),
        svc.undo({ userId: staff.admin }, merged.id, now),
      ])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      expect(await db.$count(auditLog, eq(auditLog.action, 'user.merge_undone'))).toBe(1)
    })
  })

  describe('duplicates', () => {
    it('suggests Telegram/email pairs by name and phone; skips merged, staff, blocked and dismissed', async () => {
      const email = await emailUser('Анна Петрова', { phone: '+375 (29) 111-22-33' })
      const tg = await tgUser(' анна  петрова ')
      const phoneTg = await tgUser('Аня', { phone: '375291112233' })
      await tgUser('Кто-то другой')
      // заблокированные и члены команды в подсказки не попадают
      await tgUser('Анна Петрова', { isActive: false })
      await tgUser('staff-owner')
      // у записи с Telegram уже есть свой email: склейка упрётся в both_email — не подсказывается
      await tgUser('Анна Петрова', { email: `noise${++seq}@t.by` })

      const { pairs } = await svc.duplicates({ userId: staff.owner })
      const key = (ids: number[]) => ids.join('-')
      const byPair = new Map(pairs.map((x) => [key(x.accounts.map((a) => a.id)), x.reasons]))
      expect(byPair.get(key([email, tg]))).toEqual(['name'])
      expect(byPair.get(key([email, phoneTg]))).toEqual(['phone'])
      expect(pairs).toHaveLength(2)
      // старшая запись — первой (основная по умолчанию); телефон и Telegram id не отдаются
      expect(JSON.stringify(pairs)).not.toContain('111-22-33')
      expect(pairs[0]!.accounts[0]).not.toHaveProperty('phone')

      await svc.dismiss({ userId: staff.admin }, { userIds: [tg, email] })
      await svc.dismiss({ userId: staff.admin }, { userIds: [email, tg] }) // повтор — без ошибки
      expect(await db.$count(userDuplicateDismissals)).toBe(1)
      expect(await db.$count(auditLog, eq(auditLog.action, 'user.duplicate_dismissed'))).toBe(1)
      await merge(email, phoneTg)
      expect((await svc.duplicates({ userId: staff.owner })).pairs).toEqual([])

      expect(await codeOf(svc.dismiss({ userId: staff.owner }, { userIds: [tg, tg] }))).toBe(
        'platform.user_merge_self',
      )
      expect(await codeOf(svc.dismiss({ userId: staff.owner }, { userIds: [tg, 999_999] }))).toBe(
        'platform.user_not_found',
      )
    })
  })
})
