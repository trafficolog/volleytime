import {
  accounts,
  asc,
  auditLog,
  closeDb,
  db,
  organizations,
  userDuplicateDismissals,
  userMerges,
  users,
} from '@volley-time/db'
import { grantPlatformRole } from '@volley-time/db/test-utils'
import {
  PLATFORM_ROLES,
  type PlatformRole,
  type UserDuplicatesList,
  type UserMergeSummary,
  type UserMergesList,
} from '@volley-time/shared'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

type Api = Awaited<ReturnType<typeof createTestApi>>

/**
 * Task 30.4.4 (R-11, решение Q8): склейка дублей по HTTP. Только Owner и Admin; Finance,
 * Moderator, Support, Analyst, участник группы и аноним — отказ на настоящих id без изменений
 * (IDOR). Ролевая матрица всех маршрутов — `platform-roles.integration.test`.
 */
describe('/api/platform/users merge (HTTP)', { timeout: 60_000 }, () => {
  let request: Api
  const staff = {} as Record<PlatformRole, number>
  let orgOwner: number
  let seq = 0

  const codeOf = (body: unknown) => (body as { data?: { code?: string } }).data?.code
  const pair = async () => {
    const [main, second] = await db
      .insert(users)
      .values([
        { name: `Дубль ${++seq}`, email: `dup-${seq}@vt.test`, createdAt: new Date('2026-01-01') },
        {
          name: `Дубль ${seq}`,
          telegramUserId: BigInt(920_000 + seq),
          telegramUsername: `dup_${seq}`,
        },
      ])
      .returning()
    await db
      .insert(accounts)
      .values({ userId: second!.id, providerId: 'telegram', accountId: String(920_000 + seq) })
    return [main!.id, second!.id] as const
  }
  const snapshot = async () =>
    JSON.stringify(
      await Promise.all([
        db.select().from(users).orderBy(asc(users.id)),
        db.select().from(userMerges).orderBy(asc(userMerges.id)),
        db.select().from(userDuplicateDismissals),
        db.select().from(auditLog).orderBy(asc(auditLog.id)),
      ]),
      (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
    )

  async function clean() {
    await db.delete(auditLog)
    await db.delete(userMerges)
    await db.delete(organizations)
    await db.delete(users)
  }

  beforeAll(async () => {
    request = await createTestApi()
  })
  beforeEach(async () => {
    await clean()
    for (const role of PLATFORM_ROLES) {
      const [u] = await db
        .insert(users)
        .values({ name: `Staff ${role}`, email: `merge-${role}@vt.test` })
        .returning()
      staff[role] = u!.id
      await grantPlatformRole(u!.id, role)
    }
    const [o] = await db
      .insert(users)
      .values({ name: 'Group owner', email: 'merge-group-owner@vt.test' })
      .returning()
    orgOwner = o!.id
    await db.insert(organizations).values({ name: 'G', slug: `g-${++seq}`, ownerUserId: orgOwner })
  })
  afterAll(async () => {
    await clean()
    await closeDb()
  })

  it('Owner and Admin: suggestions, merge, history and undo', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const user = staff[role]
      const [main, second] = await pair()
      const dup = await request('GET', '/api/platform/users/duplicates', { user })
      expect(dup.status).toBe(200)
      expect(
        (dup.body as UserDuplicatesList).pairs.map((p) => p.accounts.map((a) => a.id)),
      ).toContainEqual([main, second])

      const merged = await request('POST', '/api/platform/users/merge', {
        user,
        body: { primaryUserId: main, secondaryUserId: second },
      })
      expect(merged.status, merged.text).toBe(201)
      const summary = merged.body as UserMergeSummary
      expect(summary).toMatchObject({ primary: { id: main }, secondary: { id: second } })

      const list = await request('GET', '/api/platform/users/merges', { user })
      expect((list.body as UserMergesList).items.map((i) => i.id)).toContain(summary.id)

      const undo = await request('POST', `/api/platform/users/merges/${summary.id}/undo`, { user })
      expect(undo.status, undo.text).toBe(200)
      const again = await request('POST', `/api/platform/users/merges/${summary.id}/undo`, { user })
      expect(again.status).toBe(409)
      expect(codeOf(again.body)).toBe('platform.user_merge_undone')

      const dismiss = await request('POST', '/api/platform/users/duplicates/dismiss', {
        user,
        body: { userIds: [main, second] },
      })
      expect(dismiss.status, dismiss.text).toBe(200)
    }
  })

  it('IDOR: other roles, a group owner and anonymous get 401/403 on real ids; nothing changes', async () => {
    const [main, second] = await pair()
    const [m2, s2] = await pair()
    const res = await request('POST', '/api/platform/users/merge', {
      user: staff.owner,
      body: { primaryUserId: m2, secondaryUserId: s2 },
    })
    const mergeId = (res.body as UserMergeSummary).id
    const before = await snapshot()
    const calls: [string, string, unknown][] = [
      ['GET', '/api/platform/users/duplicates', undefined],
      ['POST', '/api/platform/users/duplicates/dismiss', { userIds: [main, second] }],
      ['POST', '/api/platform/users/merge', { primaryUserId: main, secondaryUserId: second }],
      ['GET', '/api/platform/users/merges', undefined],
      ['POST', `/api/platform/users/merges/${mergeId}/undo`, undefined],
    ]
    for (const [method, path, body] of calls) {
      expect((await request(method, path, { body })).status, `${method} ${path}`).toBe(401)
      for (const role of ['finance', 'moderator', 'support', 'analyst'] as const) {
        const r = await request(method, path, { user: staff[role], body })
        expect(r.status, `${method} ${path} as ${role}`).toBe(403)
        expect(codeOf(r.body)).toBe('forbidden.platform_role')
      }
      for (const user of [orgOwner, main]) {
        const r = await request(method, path, { user, body })
        expect(r.status, `${method} ${path} as ${user}`).toBe(403)
        expect(codeOf(r.body)).toBe('forbidden.root_only')
      }
    }
    expect(await snapshot()).toBe(before)
  })

  it('maps domain errors to HTTP statuses with codes and conflict details', async () => {
    const user = staff.admin
    const [main] = await pair()
    const post = (body: unknown) => request('POST', '/api/platform/users/merge', { user, body })
    const self = await post({ primaryUserId: main, secondaryUserId: main })
    expect([self.status, codeOf(self.body)]).toEqual([422, 'platform.user_merge_self'])
    const missing = await post({ primaryUserId: main, secondaryUserId: 2_147_483_000 })
    expect([missing.status, codeOf(missing.body)]).toEqual([404, 'platform.user_not_found'])
    const staffMerge = await post({ primaryUserId: main, secondaryUserId: staff.analyst })
    expect([staffMerge.status, codeOf(staffMerge.body)]).toEqual([409, 'platform.user_merge_staff'])
    const invalid = await post({ primaryUserId: main })
    expect([invalid.status, codeOf(invalid.body)]).toEqual([422, 'validation_failed'])
    // email у обеих: конфликт с причинами в ответе
    const [m3] = await pair()
    const both = await post({ primaryUserId: m3, secondaryUserId: main })
    expect(both.status).toBe(409)
    expect(both.body).toMatchObject({
      data: {
        code: 'platform.user_merge_conflict',
        conflicts: [{ reason: 'both_email', ids: [] }],
      },
    })
    const unknownUndo = await request('POST', '/api/platform/users/merges/2147483000/undo', {
      user,
    })
    expect([unknownUndo.status, codeOf(unknownUndo.body)]).toEqual([
      404,
      'platform.user_merge_not_found',
    ])
  })
})
