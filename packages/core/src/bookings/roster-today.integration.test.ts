import { closeDb, db, eq, organizationMembers, organizations, users } from '@volley-time/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { eventService } from '../events/service'
import { organizationService } from '../organizations/service'

import { bookingService, toCoachRosterRow } from './service'

/**
 * 30.2.3 (M-26): строки состава события несут уровень и амплуа игрока из членства этой группы.
 * Это не деньги: поля есть и у строки тренера без права на оплату, набор ключей зафиксирован.
 */
describe('event roster rows: level and position (PostgreSQL, 30.2.3)', () => {
  let ownerId: number
  let playerId: number
  let bareId: number
  let orgId: number
  let otherOrgId: number
  let eventId: number

  beforeEach(async () => {
    await db.delete(organizations)
    await db.delete(users)
    const people = await db
      .insert(users)
      .values([
        { email: 'rt-owner@test.by' },
        { email: 'rt-player@test.by' },
        { email: 'rt-bare@test.by' },
      ])
      .returning()
    ownerId = people[0]!.id
    playerId = people[1]!.id
    bareId = people[2]!.id
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Today A' })).id
    otherOrgId = (await organizationService.create({ userId: ownerId }, { name: 'Today B' })).id
    await db.insert(organizationMembers).values([
      {
        userId: playerId,
        organizationId: orgId,
        role: 'player',
        status: 'active',
        level: 'v2',
        position: 'setter',
      },
      { userId: bareId, organizationId: orgId, role: 'player', status: 'active' },
      // чужая группа: уровень и амплуа оттуда в этот состав не попадают
      {
        userId: bareId,
        organizationId: otherOrgId,
        role: 'player',
        status: 'active',
        level: 'v1',
        position: 'libero',
      },
    ])
    eventId = (
      await eventService.create({ userId: ownerId }, orgId, {
        title: 'Today',
        startsAt: new Date(Date.now() + 86400000),
        endsAt: new Date(Date.now() + 90000000),
        capacity: 5,
        priceMode: 'fixed',
        price: 1000,
      })
    ).id
    await bookingService.book({ userId: playerId }, orgId, eventId, { method: 'cash' })
    await bookingService.book({ userId: bareId }, orgId, eventId, { method: 'cash' })
  })

  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })

  it('manager rows carry level and position from this group, null when unset', async () => {
    const rows = await bookingService.listByEvent({ userId: ownerId }, orgId, eventId)
    const player = rows.find((r) => r.user.id === playerId)!
    const bare = rows.find((r) => r.user.id === bareId)!
    expect(player).toMatchObject({ level: 'v2', position: 'setter' })
    expect(bare).toMatchObject({ level: null, position: null })
  })

  it('a member without a membership row in the group gets null (no throw)', async () => {
    await db.delete(organizationMembers).where(eq(organizationMembers.userId, playerId))
    const rows = await bookingService.listByEvent({ userId: ownerId }, orgId, eventId)
    expect(rows.find((r) => r.user.id === playerId)).toMatchObject({ level: null, position: null })
  })

  it('coach row keeps the exact money-free key set, now with level and position', async () => {
    const rows = await bookingService.listByEvent({ userId: ownerId }, orgId, eventId)
    const coachRow = toCoachRosterRow(rows.find((r) => r.user.id === playerId)!)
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
    expect(coachRow).toMatchObject({ level: 'v2', position: 'setter' })
  })
})
