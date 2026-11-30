import { eventService, memberService, organizationService } from '@volley-time/core'
import { closeDb, db, eq, organizationMembers, organizations, users } from '@volley-time/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

type Membership = { organizationId: number; modes: string[]; lastMode: string | null }
type CoachEvent = Record<string, unknown> & { id: number; organizationId: number; taken: number }

/**
 * Task 30.1.3 (M-25): последний режим Mini App на членстве и «Мои тренировки» тренера.
 * Режим меняется только у своего действующего членства и только на режим своей роли (IDOR, роли);
 * список тренера — только события, где пользователь тренер, без сумм.
 */
describe('member mode and coach events API (HTTP integration, 30.1.3)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  let ownerId: number
  let organizerId: number
  let coachId: number
  let playerId: number
  let applicantId: number
  let otherOwnerId: number
  let orgId: number
  let otherOrgId: number
  let coachedEventId: number
  let otherEventId: number
  let foreignCoachedEventId: number
  const future = (h: number) => new Date(Date.now() + h * 3600_000)
  const mkEvent = (title: string, h: number, coachUserIds?: number[]) => ({
    title,
    startsAt: future(h),
    endsAt: future(h + 2),
    capacity: 14,
    price: 1500,
    ...(coachUserIds ? { coachUserIds } : {}),
  })
  const setMode = (user: number | undefined, groupId: number, body: unknown) =>
    request('PATCH', `/api/me/memberships/${groupId}`, { user, body })
  const memberships = async (user: number) =>
    ((await request('GET', '/api/me/memberships', { user })).body as { memberships: Membership[] })
      .memberships
  const coachEvents = (user: number | undefined, query = '') =>
    request('GET', `/api/me/coach/events${query}`, { user })
  const ids = (body: unknown) => (body as { events: CoachEvent[] }).events.map((e) => e.id)

  async function newUser(tag: string) {
    const [u] = await db
      .insert(users)
      .values({ email: `mm-${tag}-${Math.random()}@t.by`, name: `Name ${tag}` })
      .returning()
    return u!.id
  }

  beforeAll(async () => {
    request = await createTestApi()
  })

  beforeEach(async () => {
    await db.delete(organizations)
    await db.delete(users)
    ownerId = await newUser('owner')
    organizerId = await newUser('organizer')
    coachId = await newUser('coach')
    playerId = await newUser('player')
    applicantId = await newUser('applicant')
    otherOwnerId = await newUser('other-owner')
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Mode HTTP' })).id
    otherOrgId = (await organizationService.create({ userId: otherOwnerId }, { name: 'Other' })).id
    const add = (userId: number, extra: Record<string, unknown> = {}) =>
      memberService.add({ userId: ownerId }, { organizationId: orgId, userId, ...extra })
    await add(organizerId, { role: 'organizer' })
    await add(coachId, { role: 'coach' })
    await add(playerId)
    await add(applicantId, { status: 'pending' })
    coachedEventId = (
      await eventService.create({ userId: ownerId }, orgId, mkEvent('Основа', 3, [coachId]))
    ).id
    otherEventId = (await eventService.create({ userId: ownerId }, orgId, mkEvent('Игра', 5))).id
    await memberService.add(
      { userId: otherOwnerId },
      { organizationId: otherOrgId, userId: coachId, role: 'coach' },
    )
    foreignCoachedEventId = (
      await eventService.create(
        { userId: otherOwnerId },
        otherOrgId,
        mkEvent('Чужая', 4, [coachId]),
      )
    ).id
    const res = await request(
      'POST',
      `/api/organizations/${orgId}/events/${coachedEventId}/bookings`,
      { user: playerId, body: { method: 'cash' } },
    )
    expect(res.status).toBe(200)
  })

  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  describe('PATCH /api/me/memberships/{groupId}', () => {
    it('remembers the last mode per group and GET returns it', async () => {
      expect((await memberships(organizerId))[0]).toMatchObject({
        organizationId: orgId,
        lastMode: null,
      })
      const res = await setMode(organizerId, orgId, { lastMode: 'play' })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ organizationId: orgId, lastMode: 'play' })
      expect((await memberships(organizerId))[0]!.lastMode).toBe('play')
      expect((await setMode(organizerId, orgId, { lastMode: 'manage' })).status).toBe(200)
      expect((await memberships(organizerId))[0]!.lastMode).toBe('manage')
      expect((await setMode(coachId, orgId, { lastMode: 'coach' })).status).toBe(200)
      const coachRows = await memberships(coachId)
      expect(coachRows.find((m) => m.organizationId === orgId)!.lastMode).toBe('coach')
      // режим запоминается на группу: в другой группе тренера он не меняется
      expect(coachRows.find((m) => m.organizationId === otherOrgId)!.lastMode).toBeNull()
      expect((await setMode(ownerId, orgId, { lastMode: 'manage' })).status).toBe(200)
    })

    it('accepts only a mode of my role in this group', async () => {
      const denied: [number, string][] = [
        [playerId, 'manage'],
        [playerId, 'coach'],
        [coachId, 'manage'],
        [organizerId, 'coach'],
        [ownerId, 'coach'],
      ]
      for (const [user, lastMode] of denied) {
        const res = await setMode(user, orgId, { lastMode })
        expect(res.status, `${user} → ${lastMode}`).toBe(422)
      }
      const bad = [{ lastMode: 'admin' }, { lastMode: null }, {}, { lastMode: 'play', x: 1 }]
      for (const body of bad) expect((await setMode(organizerId, orgId, body)).status).toBe(422)
      // игроку доступен только «Играю»
      expect((await setMode(playerId, orgId, { lastMode: 'play' })).status).toBe(200)
      expect((await memberships(organizerId))[0]!.lastMode).toBeNull()
    })

    it('changes only my own active membership (IDOR)', async () => {
      // не участник группы, заявка и несуществующая группа — 404 без раскрытия группы
      expect((await setMode(organizerId, otherOrgId, { lastMode: 'play' })).status).toBe(404)
      expect((await setMode(applicantId, orgId, { lastMode: 'play' })).status).toBe(404)
      expect((await setMode(organizerId, 999_999_999, { lastMode: 'play' })).status).toBe(404)
      expect((await setMode(organizerId, 0, { lastMode: 'play' })).status).toBe(400)
      expect((await setMode(undefined, orgId, { lastMode: 'play' })).status).toBe(401)
      await setMode(organizerId, orgId, { lastMode: 'play' })
      const rows = await db
        .select({ userId: organizationMembers.userId, lastMode: organizationMembers.lastMode })
        .from(organizationMembers)
        .where(eq(organizationMembers.organizationId, orgId))
      for (const r of rows) expect(r.lastMode).toBe(r.userId === organizerId ? 'play' : null)
    })
  })

  describe('GET /api/me/coach/events', () => {
    it('lists only upcoming events where I coach, in my active groups, without sums', async () => {
      const res = await coachEvents(coachId)
      expect(res.status).toBe(200)
      expect(ids(res.body)).toEqual([coachedEventId, foreignCoachedEventId])
      expect((res.body as { events: CoachEvent[] }).events[0]).toMatchObject({
        id: coachedEventId,
        organizationId: orgId,
        title: 'Основа',
        capacity: 14,
        taken: 1,
      })
      const json = JSON.stringify(res.body)
      for (const field of ['price', 'amount', 'currency', 'priceMode']) {
        expect(json).not.toContain(`"${field}"`)
      }
      const inOrg = await coachEvents(coachId, `?organizationId=${orgId}`)
      expect(ids(inOrg.body)).toEqual([coachedEventId])
      expect(ids(res.body)).not.toContain(otherEventId)
    })

    it('drops events of groups where I am no longer active and respects from=', async () => {
      await db
        .update(organizationMembers)
        .set({ status: 'blocked' })
        .where(eq(organizationMembers.organizationId, otherOrgId))
      expect(ids((await coachEvents(coachId)).body)).toEqual([coachedEventId])
      const later = encodeURIComponent(new Date(Date.now() + 30 * 86_400_000).toISOString())
      expect(ids((await coachEvents(coachId, `?from=${later}`)).body)).toEqual([])
      expect((await coachEvents(coachId, '?from=nope')).status).toBe(422)
    })

    it('is empty for a player and requires a session', async () => {
      expect(ids((await coachEvents(playerId)).body)).toEqual([])
      expect((await coachEvents(undefined)).status).toBe(401)
    })
  })
})
