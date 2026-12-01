import { platformStaff, sql, userDuplicateDismissals, userMerges, users } from '@volley-time/db'
import {
  USER_MERGE_UNDO_DAYS,
  type UserDuplicateAccount,
  type UserDuplicatePair,
  type UserDuplicateReason,
  type UserDuplicatesList,
  type UserMergeConflict,
  type UserMergeMovedCounts,
  type UserMergeSummary,
  type UserMergesList,
} from '@volley-time/shared'
import { z } from 'zod'

import { AUDIT_ACTIONS } from '../audit/actions'
import { auditService } from '../audit/service'
import { assertRootAdmin } from '../permissions/root'
import { type ServiceContext, getDb, inTransaction } from '../shared/context'

import { PlatformUserError } from './errors'

type Db = ReturnType<typeof getDb>
type SQL = ReturnType<typeof sql>

const DAY_MS = 86_400_000
const UNDO_MS = USER_MERGE_UNDO_DAYS * DAY_MS
const DUPLICATES_LIMIT = 50
const MERGES_LIMIT = 50
/** Телефон сравнивается по цифрам, если их не меньше стольких (короткие номера не сравниваются). */
const MIN_PHONE_DIGITS = 7

const UserId = z.number().int().positive().max(2_147_483_647)
const MergeInput = z.object({ primaryUserId: UserId, secondaryUserId: UserId }).strict()
const DismissInput = z.object({ userIds: z.tuple([UserId, UserId]) }).strict()

type MemberRole = 'owner' | 'organizer' | 'coach' | 'player' | 'assistant'
type MemberStatus = 'pending' | 'active' | 'guest' | 'blocked' | 'left' | 'rejected'

/**
 * Членство в группе, где были обе записи (решение Q2): прежние роль и статус обеих строк и значения,
 * записанные склейкой в строку основной (`mergedRole`/`mergedStatus`). Отмена возвращает прежние
 * значения, только если строки с тех пор не менялись (Q6: новое остаётся у основной).
 */
interface MembershipMerge {
  organizationId: number
  primaryRowId: number
  primaryRole: MemberRole
  primaryStatus: MemberStatus
  mergedRole: MemberRole
  mergedStatus: MemberStatus
  secondaryRowId: number
  secondaryRole: MemberRole
  secondaryStatus: MemberStatus
}

/** Способ входа: значения полей второй записи, перешедшие к основной (только заполненные). */
interface SignInSnapshot {
  email: string | null
  emailVerified: boolean
  telegramUserId: string | null
  telegramUsername: string | null
}

/**
 * Снимок склейки (`user_merges.snapshot`): ровно то, что перенесено, — отмена возвращает это и
 * только это (решение Q6). Личные данные (email, Telegram) — только здесь, не в журнале.
 */
interface MergeSnapshot {
  bookingIds: number[]
  /**
   * Отменённые записи второй на события, где у основной своя запись: строка остаётся у второй
   * (`bookings_event_user_unique` действует на все статусы) как история, а их платежи переходят к
   * основной (решение владельца 2026-12-01, A) и входят в `paymentIds`.
   */
  keptBookingIds: number[]
  paymentIds: number[]
  subscriptionIds: number[]
  autoBookingIds: number[]
  inviteRequestIds: number[]
  membershipIds: number[]
  mergedMemberships: MembershipMerge[]
  organizationIds: number[]
  accountIds: number[]
  /** Поля способов входа второй записи, перенесённые к основной; null — поле не переносилось. */
  moved: SignInSnapshot
}

const ROLE_RANK: Record<MemberRole, number> = {
  owner: 0,
  organizer: 1,
  coach: 2,
  assistant: 2,
  player: 3,
}
/** Статус объединённого членства: лучший из двух; блокировка в группе сохраняется. */
const STATUS_RANK: Record<MemberStatus, number> = {
  blocked: 0,
  active: 1,
  guest: 2,
  pending: 3,
  left: 4,
  rejected: 5,
}
/** Роль вышедшего или отклонённого членства основную запись не повышает. */
const LIVE_STATUSES: ReadonlySet<MemberStatus> = new Set(['active', 'guest', 'pending', 'blocked'])

async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[]
}

const ids = (list: { id: number }[]) => list.map((r) => r.id).sort((a, b) => a - b)
const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value))

const notFound = (userId: number) =>
  new PlatformUserError('platform.user_not_found', `User ${userId} not found`)
const mergeNotFound = () =>
  new PlatformUserError('platform.user_merge_not_found', 'Склейка не найдена')
const selfMerge = () =>
  new PlatformUserError('platform.user_merge_self', 'Нельзя склеить учётную запись с самой собой')
const conflict = (conflicts: UserMergeConflict[], message: string) =>
  new PlatformUserError('platform.user_merge_conflict', message, { conflicts })

/** Нарушение UNIQUE (drizzle оборачивает ошибку Postgres в `cause`). */
function uniqueViolation(e: unknown): string | null {
  for (let err = e, depth = 0; err && typeof err === 'object' && depth < 3; depth++) {
    const pg = err as { code?: string; constraint_name?: string; cause?: unknown }
    if (pg.code === '23505') return pg.constraint_name ?? 'unique'
    err = pg.cause
  }
  return null
}

interface LockedUser {
  id: number
  name: string | null
  email: string | null
  emailVerified: boolean
  telegramUserId: string | null
  telegramUsername: string | null
  isActive: boolean
  mergedIntoUserId: number | null
  isStaff: boolean
}

/**
 * Обе записи под блокировкой строк в порядке id: параллельные склейки и отмены одной пары (в любом
 * направлении) выполняются по очереди, вторая видит результат первой.
 */
async function lockPair(db: Db, a: number, b: number): Promise<Map<number, LockedUser>> {
  const locked = await rows<LockedUser>(
    db,
    sql`SELECT u.id, u.name, u.email, u.email_verified AS "emailVerified",
        u.telegram_user_id::text AS "telegramUserId", u.telegram_username AS "telegramUsername",
        u.is_active AS "isActive", u.merged_into_user_id AS "mergedIntoUserId",
        EXISTS (SELECT 1 FROM ${platformStaff} ps WHERE ps.user_id = u.id) AS "isStaff"
      FROM ${users} u WHERE u.id IN (${a}, ${b}) ORDER BY u.id FOR UPDATE OF u`,
  )
  return new Map(locked.map((u) => [u.id, u]))
}

/** Конфликты, при которых склейка запрещена (решение Q3 и уникальные ограничения). */
async function findConflicts(
  db: Db,
  primary: LockedUser,
  secondary: LockedUser,
): Promise<UserMergeConflict[]> {
  const p = primary.id
  const s = secondary.id
  const [events, series, requests, collections, transfers] = await Promise.all([
    // обе записаны на событие; отменённая запись второй записи остаётся у неё и не мешает
    rows<{ id: number }>(
      db,
      sql`SELECT DISTINCT bp.event_id AS id FROM bookings bp
        JOIN bookings bs ON bs.event_id = bp.event_id AND bs.user_id = ${s}
        WHERE bp.user_id = ${p} AND bs.status <> 'cancelled'`,
    ),
    rows<{ id: number }>(
      db,
      sql`SELECT DISTINCT ap.series_id AS id FROM series_auto_bookings ap
        JOIN series_auto_bookings asec ON asec.series_id = ap.series_id AND asec.user_id = ${s}
        WHERE ap.user_id = ${p}`,
    ),
    rows<{ id: number }>(
      db,
      sql`SELECT DISTINCT rp.event_id AS id FROM event_invite_requests rp
        JOIN event_invite_requests rs ON rs.event_id = rp.event_id AND rs.user_id = ${s}
          AND rs.status = 'pending'
        WHERE rp.user_id = ${p} AND rp.status = 'pending'`,
    ),
    rows<{ id: number }>(
      db,
      sql`SELECT DISTINCT pp.collection_id AS id FROM payments pp
        JOIN payments ps ON ps.collection_id = pp.collection_id AND ps.user_id = ${s}
          AND ps.status = 'pending'
        WHERE pp.user_id = ${p} AND pp.status = 'pending' AND pp.collection_id IS NOT NULL`,
    ),
    rows<{ id: number }>(
      db,
      sql`SELECT DISTINCT organization_id AS id FROM organization_ownership_transfers
        WHERE status = 'pending' AND (from_user_id = ${s} OR to_user_id = ${s})`,
    ),
  ])
  const found: UserMergeConflict[] = []
  if (events.length) found.push({ reason: 'same_event', ids: ids(events) })
  if (series.length) found.push({ reason: 'same_series', ids: ids(series) })
  if (requests.length) found.push({ reason: 'invite_request', ids: ids(requests) })
  if (collections.length) found.push({ reason: 'collection_payment', ids: ids(collections) })
  if (transfers.length) found.push({ reason: 'ownership_transfer', ids: ids(transfers) })
  if (primary.email && secondary.email) found.push({ reason: 'both_email', ids: [] })
  if (primary.telegramUserId && secondary.telegramUserId) {
    found.push({ reason: 'both_telegram', ids: [] })
  }
  return found
}

/** Переназначить `user_id` строк второй записи основной; вернуть id перенесённых строк. */
async function relink(db: Db, table: string, from: number, to: number, extra: SQL = sql``) {
  return ids(
    await rows<{ id: number }>(
      db,
      sql`UPDATE ${sql.identifier(table)} SET user_id = ${to}
        WHERE user_id = ${from} ${extra} RETURNING id`,
    ),
  )
}

/** Вернуть строки по снимку: только те, что всё ещё у основной записи. */
async function relinkBack(db: Db, table: string, rowIds: number[], from: number, to: number) {
  if (!rowIds.length) return
  await db.execute(
    sql`UPDATE ${sql.identifier(table)} SET user_id = ${to}
      WHERE user_id = ${from} AND id IN (${sql.join(
        rowIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
  )
}

/** Членства второй записи: перенос или объединение со строкой основной (решение Q2). */
async function mergeMemberships(db: Db, p: number, s: number) {
  const pairs = await rows<Omit<MembershipMerge, 'mergedRole' | 'mergedStatus'>>(
    db,
    sql`SELECT ms.organization_id AS "organizationId",
        mp.id AS "primaryRowId", mp.role AS "primaryRole", mp.status AS "primaryStatus",
        ms.id AS "secondaryRowId", ms.role AS "secondaryRole", ms.status AS "secondaryStatus"
      FROM organization_members ms
      JOIN organization_members mp ON mp.organization_id = ms.organization_id AND mp.user_id = ${p}
      WHERE ms.user_id = ${s}
      ORDER BY ms.organization_id
      FOR UPDATE OF ms, mp`,
  )
  const merged: MembershipMerge[] = []
  for (const m of pairs) {
    const candidates = [
      { role: m.primaryRole, status: m.primaryStatus },
      { role: m.secondaryRole, status: m.secondaryStatus },
    ]
    const live = candidates.filter((c) => LIVE_STATUSES.has(c.status))
    const pool = live.length ? live : candidates
    const role = pool.reduce(
      (best, c) => (ROLE_RANK[c.role] < ROLE_RANK[best] ? c.role : best),
      pool[0]!.role,
    )
    const status = candidates.reduce(
      (best, c) => (STATUS_RANK[c.status] < STATUS_RANK[best] ? c.status : best),
      candidates[0]!.status,
    )
    // сначала строка второй записи теряет роль: единственный owner группы не задваивается
    await db.execute(
      sql`UPDATE organization_members SET role = 'player', status = 'left', updated_at = now()
        WHERE id = ${m.secondaryRowId}`,
    )
    const normalized = role === 'assistant' ? 'coach' : role
    const keep = role === m.primaryRole ? m.primaryRole : normalized
    await db.execute(
      sql`UPDATE organization_members SET role = ${keep}::member_role,
          status = ${status}::member_status, updated_at = now()
        WHERE id = ${m.primaryRowId}`,
    )
    merged.push({ ...m, mergedRole: keep, mergedStatus: status })
  }
  const mergedIds = pairs.map((m) => sql`${m.secondaryRowId}`)
  const moved = await relink(
    db,
    'organization_members',
    s,
    p,
    mergedIds.length ? sql`AND id NOT IN (${sql.join(mergedIds, sql`, `)})` : sql``,
  )
  return { moved, merged }
}

const inList = (list: number[]) =>
  sql.join(
    list.map((id) => sql`${id}`),
    sql`, `,
  )

/**
 * Что изменилось после склейки так, что отмена затёрла бы новое (Q6): строка объединённого членства
 * основной не совпадает с записанной склейкой (блокировка, смена роли, выход), строка второй уже не
 * «вышедший игрок», или группа, перешедшая от второй, сменила владельца. Найдено — отмена целиком
 * отклоняется.
 */
async function changedSinceMerge(
  db: Db,
  snap: MergeSnapshot,
  p: number,
  s: number,
): Promise<UserMergeConflict[]> {
  const found: UserMergeConflict[] = []
  if (snap.mergedMemberships.length) {
    const rowIds = snap.mergedMemberships.flatMap((m) => [m.primaryRowId, m.secondaryRowId])
    const current = await rows<{
      id: number
      userId: number
      role: MemberRole
      status: MemberStatus
    }>(
      db,
      sql`SELECT id, user_id AS "userId", role, status FROM organization_members
        WHERE id IN (${inList(rowIds)}) FOR UPDATE`,
    )
    const byId = new Map(current.map((r) => [r.id, r]))
    const orgs = snap.mergedMemberships
      .filter((m) => {
        const pr = byId.get(m.primaryRowId)
        const sr = byId.get(m.secondaryRowId)
        return (
          !pr ||
          !sr ||
          pr.userId !== p ||
          pr.role !== m.mergedRole ||
          pr.status !== m.mergedStatus ||
          sr.userId !== s ||
          sr.role !== 'player' ||
          sr.status !== 'left'
        )
      })
      .map((m) => m.organizationId)
    if (orgs.length)
      found.push({ reason: 'membership_changed', ids: [...orgs].sort((a, b) => a - b) })
  }
  if (snap.organizationIds.length) {
    const handedOver = await rows<{ id: number }>(
      db,
      sql`SELECT id FROM organizations
        WHERE id IN (${inList(snap.organizationIds)}) AND owner_user_id <> ${p}
        ORDER BY id FOR UPDATE`,
    )
    if (handedOver.length) found.push({ reason: 'ownership_changed', ids: ids(handedOver) })
  }
  return found
}

function countsOf(snapshot: MergeSnapshot): UserMergeMovedCounts {
  return {
    bookings: snapshot.bookingIds.length,
    payments: snapshot.paymentIds.length,
    subscriptions: snapshot.subscriptionIds.length,
    autoBookings: snapshot.autoBookingIds.length,
    inviteRequests: snapshot.inviteRequestIds.length,
    memberships: snapshot.membershipIds.length,
    mergedMemberships: snapshot.mergedMemberships.length,
    ownedGroups: snapshot.organizationIds.length,
    signInMethods: snapshot.accountIds.length,
  }
}

/** Журнал: id строк и признаки способов входа, без email и Telegram. */
function auditMoved(snapshot: MergeSnapshot) {
  return {
    bookingIds: snapshot.bookingIds,
    paymentIds: snapshot.paymentIds,
    subscriptionIds: snapshot.subscriptionIds,
    autoBookingIds: snapshot.autoBookingIds,
    inviteRequestIds: snapshot.inviteRequestIds,
    membershipIds: snapshot.membershipIds,
    mergedMembershipIds: snapshot.mergedMemberships.map((m) => [m.primaryRowId, m.secondaryRowId]),
    organizationIds: snapshot.organizationIds,
    accountIds: snapshot.accountIds,
    email: snapshot.moved.email !== null,
    telegram: snapshot.moved.telegramUserId !== null,
  }
}

interface MergeRow {
  id: number
  primaryUserId: number
  primaryName: string | null
  primaryMergedInto: number | null
  secondaryUserId: number
  secondaryName: string | null
  authorUserId: number | null
  authorName: string | null
  snapshot: MergeSnapshot
  createdAt: Date | string
  undoneAt: Date | string | null
}

const MERGE_COLUMNS = sql`m.id, m.primary_user_id AS "primaryUserId", pu.name AS "primaryName",
  pu.merged_into_user_id AS "primaryMergedInto", m.secondary_user_id AS "secondaryUserId",
  su.name AS "secondaryName", m.author_user_id AS "authorUserId", au.name AS "authorName",
  m.snapshot, m.created_at AS "createdAt", m.undone_at AS "undoneAt"`
const MERGE_FROM = sql`${userMerges} m
  JOIN ${users} pu ON pu.id = m.primary_user_id
  JOIN ${users} su ON su.id = m.secondary_user_id
  LEFT JOIN ${users} au ON au.id = m.author_user_id`

function toSummary(r: MergeRow, now: Date): UserMergeSummary {
  const createdAt = toDate(r.createdAt)
  const undoUntil = new Date(createdAt.getTime() + UNDO_MS)
  return {
    id: r.id,
    primary: { id: r.primaryUserId, name: r.primaryName ?? '' },
    secondary: { id: r.secondaryUserId, name: r.secondaryName ?? '' },
    author: r.authorUserId === null ? null : { id: r.authorUserId, name: r.authorName ?? '' },
    createdAt: createdAt.toISOString(),
    undoUntil: undoUntil.toISOString(),
    undoneAt: r.undoneAt === null ? null : toDate(r.undoneAt).toISOString(),
    canUndo: r.undoneAt === null && r.primaryMergedInto === null && now <= undoUntil,
    moved: countsOf(r.snapshot),
  }
}

async function readMerge(db: Db, id: number, now: Date): Promise<UserMergeSummary> {
  const [row] = await rows<MergeRow>(
    db,
    sql`SELECT ${MERGE_COLUMNS} FROM ${MERGE_FROM} WHERE m.id = ${id}`,
  )
  if (!row) throw mergeNotFound()
  return toSummary(row, now)
}

/** Кандидат в подсказке: активная, не склеенная, не член команды платформы. */
const CANDIDATE = (alias: string) =>
  sql.raw(`${alias}.is_active AND ${alias}.merged_into_user_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM platform_staff ps WHERE ps.user_id = ${alias}.id)`)
const NAME_KEY = (alias: string) =>
  sql.raw(`NULLIF(lower(regexp_replace(btrim(coalesce(${alias}.name, '')), '\\s+', ' ', 'g')), '')`)
const PHONE_KEY = (alias: string) =>
  sql.raw(`NULLIF(regexp_replace(coalesce(${alias}.phone, ''), '\\D', '', 'g'), '')`)

/**
 * Склейка дублей пользователей (Root Admin, 30.4.4, R-11). Один человек вошёл через Telegram и
 * через email — две записи. Администратор (Owner или Admin, политика `usersManage`, решение Q8)
 * видит подсказки пар, скрывает пару («Разные люди»), склеивает вторую запись в основную и в
 * течение 7 дней отменяет склейку.
 *
 * Склейка — одна транзакция: записи, платежи, абонементы, подписки на автозапись, запросы
 * приглашений, членства и владение группами второй записи переходят к основной (меняется только
 * `user_id`, суммы и статусы — нет, Q5); способы входа (email, Telegram, `accounts`) — тоже (Q1);
 * сессии второй записи удаляются; вторая запись помечается `merged_into_user_id` и войти ею нельзя
 * (Q7). Поля-авторы (`*_by_user_id`), журнал, уведомления и обращения в поддержку не переносятся:
 * это история, строка второй записи остаётся.
 */
export const platformUserMergeService = {
  /**
   * Подсказки пар: запись с Telegram без email и запись с email без Telegram, похожие по имени или
   * телефону. Пары, где у обеих есть email или Telegram, не подсказываются: склейка упрётся в
   * `both_email`/`both_telegram` (решение владельца 2026-12-01, B).
   */
  async duplicates(ctx: ServiceContext): Promise<UserDuplicatesList> {
    await assertRootAdmin(ctx, 'usersManage')
    const db = getDb(ctx)
    const found = await rows<{
      aId: number
      bId: number
      byName: boolean
      byPhone: boolean
    }>(
      db,
      sql`WITH t AS (
          SELECT u.id, u.created_at, ${NAME_KEY('u')} AS name_key, ${PHONE_KEY('u')} AS phone_key
          FROM ${users} u
          WHERE u.telegram_user_id IS NOT NULL AND u.email IS NULL AND ${CANDIDATE('u')}
        ), e AS (
          SELECT u.id, u.created_at, ${NAME_KEY('u')} AS name_key, ${PHONE_KEY('u')} AS phone_key
          FROM ${users} u
          WHERE u.telegram_user_id IS NULL AND u.email IS NOT NULL AND ${CANDIDATE('u')}
        ), pairs AS (
          SELECT t.id AS t_id, e.id AS e_id, t.created_at AS t_created, e.created_at AS e_created,
            (t.name_key = e.name_key) AS by_name,
            (length(t.phone_key) >= ${MIN_PHONE_DIGITS} AND t.phone_key = e.phone_key) AS by_phone
          FROM t JOIN e ON t.id <> e.id AND (
            t.name_key = e.name_key
            OR (length(t.phone_key) >= ${MIN_PHONE_DIGITS} AND t.phone_key = e.phone_key))
        )
        SELECT
          CASE WHEN (t_created, t_id) < (e_created, e_id) THEN t_id ELSE e_id END AS "aId",
          CASE WHEN (t_created, t_id) < (e_created, e_id) THEN e_id ELSE t_id END AS "bId",
          coalesce(by_name, false) AS "byName", coalesce(by_phone, false) AS "byPhone"
        FROM pairs
        WHERE NOT EXISTS (SELECT 1 FROM ${userDuplicateDismissals} d
          WHERE d.user_a_id = least(t_id, e_id) AND d.user_b_id = greatest(t_id, e_id))
        ORDER BY greatest(t_created, e_created) DESC, least(t_id, e_id), greatest(t_id, e_id)
        LIMIT ${DUPLICATES_LIMIT}`,
    )
    if (!found.length) return { pairs: [] }
    const accountIds = [...new Set(found.flatMap((f) => [f.aId, f.bId]))]
    const accounts = await rows<{
      id: number
      name: string | null
      email: string | null
      telegramUsername: string | null
      telegramLinked: boolean
      createdAt: Date | string
      groups: number
      bookings: number
    }>(
      db,
      sql`SELECT u.id, u.name, u.email, u.telegram_username AS "telegramUsername",
          (u.telegram_user_id IS NOT NULL) AS "telegramLinked", u.created_at AS "createdAt",
          (SELECT count(*)::int FROM organization_members m
            WHERE m.user_id = u.id AND m.status = 'active') AS groups,
          (SELECT count(*)::int FROM bookings b
            WHERE b.user_id = u.id AND b.status <> 'cancelled') AS bookings
        FROM ${users} u WHERE u.id IN (${sql.join(
          accountIds.map((id) => sql`${id}`),
          sql`, `,
        )})`,
    )
    const byId = new Map<number, UserDuplicateAccount>(
      accounts.map((a) => [
        a.id,
        {
          id: a.id,
          name: a.name ?? '',
          email: a.email,
          telegramUsername: a.telegramUsername,
          telegramLinked: a.telegramLinked,
          createdAt: toDate(a.createdAt).toISOString(),
          groups: a.groups,
          bookings: a.bookings,
        },
      ]),
    )
    const pairs: UserDuplicatePair[] = found.map((f) => {
      const reasons: UserDuplicateReason[] = []
      if (f.byName) reasons.push('name')
      if (f.byPhone) reasons.push('phone')
      return { accounts: [byId.get(f.aId)!, byId.get(f.bId)!], reasons }
    })
    return { pairs }
  },

  /** «Разные люди»: пара больше не предлагается. Повтор — без ошибки и без второй записи журнала. */
  async dismiss(ctx: ServiceContext, input: unknown): Promise<{ dismissed: true }> {
    await assertRootAdmin(ctx, 'usersManage')
    const { userIds } = DismissInput.parse(input)
    const [a, b] = [Math.min(...userIds), Math.max(...userIds)]
    if (a === b) throw selfMerge()
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const found = await rows<{ id: number }>(
        db,
        sql`SELECT id FROM ${users} WHERE id IN (${a}, ${b})`,
      )
      for (const id of [a, b]) if (!found.some((u) => u.id === id)) throw notFound(id)
      const inserted = await rows<{ a: number }>(
        db,
        sql`INSERT INTO ${userDuplicateDismissals} (user_a_id, user_b_id, author_user_id)
          VALUES (${a}, ${b}, ${ctx.userId}) ON CONFLICT DO NOTHING RETURNING user_a_id AS a`,
      )
      if (inserted.length) {
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.USER_DUPLICATE_DISMISSED,
          entityType: 'user',
          entityId: a,
          newValue: { userIds: [a, b] },
        })
      }
      return { dismissed: true as const }
    })
  },

  /** Склейка второй записи в основную — одна транзакция, запись журнала `user.merged`. */
  async merge(
    ctx: ServiceContext,
    input: unknown,
    now: Date = new Date(),
  ): Promise<UserMergeSummary> {
    await assertRootAdmin(ctx, 'usersManage')
    const { primaryUserId: p, secondaryUserId: s } = MergeInput.parse(input)
    if (p === s) throw selfMerge()
    try {
      return await inTransaction(ctx, async (tx) => {
        const db = getDb(tx)
        const locked = await lockPair(db, p, s)
        const primary = locked.get(p)
        const secondary = locked.get(s)
        if (!primary) throw notFound(p)
        if (!secondary) throw notFound(s)
        if (primary.mergedIntoUserId !== null || secondary.mergedIntoUserId !== null) {
          throw new PlatformUserError('platform.user_merged', 'Учётная запись уже склеена с другой')
        }
        if (primary.isStaff || secondary.isStaff) {
          throw new PlatformUserError(
            'platform.user_merge_staff',
            'Члена команды платформы склеивать нельзя',
          )
        }
        if (!primary.isActive || !secondary.isActive) {
          throw new PlatformUserError(
            'platform.user_merge_blocked',
            'Заблокированную учётную запись склеивать нельзя: сначала разблокируйте',
          )
        }
        const conflicts = await findConflicts(db, primary, secondary)
        if (conflicts.length) {
          throw conflict(conflicts, 'Склейка невозможна: сначала разрешите конфликты')
        }

        // отменённые записи второй записи на события, где у основной своя запись, остаются у неё
        const keptBookings = ids(
          await rows<{ id: number }>(
            db,
            sql`SELECT bs.id FROM bookings bs
              JOIN bookings bp ON bp.event_id = bs.event_id AND bp.user_id = ${p}
              WHERE bs.user_id = ${s}`,
          ),
        )
        const notKept = (column: string) =>
          keptBookings.length
            ? sql`AND ${sql.identifier(column)} NOT IN (${sql.join(
                keptBookings.map((id) => sql`${id}`),
                sql`, `,
              )})`
            : sql``

        const bookingIds = await relink(db, 'bookings', s, p, notKept('id'))
        // деньги не остаются у склеенной записи: платежи её отменённых записей — тоже к основной (A)
        const paymentIds = await relink(db, 'payments', s, p)
        const subscriptionIds = await relink(db, 'subscriptions', s, p)
        const autoBookingIds = await relink(db, 'series_auto_bookings', s, p)
        const inviteRequestIds = await relink(db, 'event_invite_requests', s, p)
        const memberships = await mergeMemberships(db, p, s)
        const organizationIds = ids(
          await rows<{ id: number }>(
            db,
            sql`UPDATE organizations SET owner_user_id = ${p}, updated_at = now()
              WHERE owner_user_id = ${s} RETURNING id`,
          ),
        )
        const accountIds = await relink(db, 'accounts', s, p)

        // способы входа: только поля, которых у основной нет (обе заполненными — конфликт выше)
        const moved: SignInSnapshot = {
          email: primary.email === null ? secondary.email : null,
          emailVerified: primary.email === null ? secondary.emailVerified : false,
          telegramUserId: primary.telegramUserId === null ? secondary.telegramUserId : null,
          telegramUsername:
            primary.telegramUserId === null && primary.telegramUsername === null
              ? secondary.telegramUsername
              : null,
        }
        await db.execute(
          sql`UPDATE ${users} SET email = NULL, email_verified = false, telegram_user_id = NULL,
              telegram_username = NULL, merged_into_user_id = ${p}, merged_at = ${now.toISOString()}::timestamptz,
              updated_at = now()
            WHERE id = ${s}`,
        )
        await db.execute(
          sql`UPDATE ${users} SET
              email = coalesce(email, ${moved.email}),
              email_verified = CASE WHEN ${moved.email}::text IS NOT NULL
                THEN ${moved.emailVerified} ELSE email_verified END,
              telegram_user_id = coalesce(telegram_user_id, ${moved.telegramUserId}::bigint),
              telegram_username = coalesce(telegram_username, ${moved.telegramUsername}),
              updated_at = now()
            WHERE id = ${p}`,
        )
        await db.execute(sql`DELETE FROM sessions WHERE user_id = ${s}`)

        const snapshot: MergeSnapshot = {
          bookingIds,
          keptBookingIds: keptBookings,
          paymentIds,
          subscriptionIds,
          autoBookingIds,
          inviteRequestIds,
          membershipIds: memberships.moved,
          mergedMemberships: memberships.merged,
          organizationIds,
          accountIds,
          moved,
        }
        const [created] = await rows<{ id: number }>(
          db,
          sql`INSERT INTO ${userMerges}
              (primary_user_id, secondary_user_id, author_user_id, snapshot, created_at)
            VALUES (${p}, ${s}, ${ctx.userId}, ${JSON.stringify(snapshot)}::jsonb, ${now.toISOString()}::timestamptz)
            RETURNING id`,
        )
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.USER_MERGED,
          entityType: 'user',
          entityId: s,
          newValue: {
            mergeId: created!.id,
            primaryUserId: p,
            secondaryUserId: s,
            moved: auditMoved(snapshot),
          },
        })
        return readMerge(db, created!.id, now)
      })
    } catch (e) {
      // гонка с параллельной записью или склейкой: уникальное ограничение — конфликт, не 500
      const constraint = uniqueViolation(e)
      if (constraint === 'user_merges_active_secondary_uniq') {
        throw new PlatformUserError('platform.user_merged', 'Учётная запись уже склеена с другой')
      }
      if (constraint) {
        throw conflict([], 'Склейка невозможна: данные записей изменились, повторите')
      }
      throw e
    }
  },

  /** Последние склейки (новые сверху) со сроком и возможностью отмены. */
  async list(ctx: ServiceContext, now: Date = new Date()): Promise<UserMergesList> {
    await assertRootAdmin(ctx, 'usersManage')
    const found = await rows<MergeRow>(
      getDb(ctx),
      sql`SELECT ${MERGE_COLUMNS} FROM ${MERGE_FROM}
        ORDER BY m.created_at DESC, m.id DESC LIMIT ${MERGES_LIMIT}`,
    )
    return { items: found.map((r) => toSummary(r, now)) }
  },

  /**
   * Отмена склейки (решение Q6): в течение 7 дней, один раз, в обратном порядке цепочки (Q7).
   * Возвращает ровно перенесённое по снимку; новые данные остаются у основной записи. Сессии не
   * помнят способ входа, поэтому закрываются все сессии основной записи.
   */
  async undo(
    ctx: ServiceContext,
    mergeId: number,
    now: Date = new Date(),
  ): Promise<UserMergeSummary> {
    await assertRootAdmin(ctx, 'usersManage')
    try {
      return await inTransaction(ctx, async (tx) => {
        const db = getDb(tx)
        const [m] = await rows<{
          id: number
          primaryUserId: number
          secondaryUserId: number
          snapshot: MergeSnapshot
          createdAt: Date | string
          undoneAt: Date | string | null
        }>(
          db,
          sql`SELECT id, primary_user_id AS "primaryUserId", secondary_user_id AS "secondaryUserId",
              snapshot, created_at AS "createdAt", undone_at AS "undoneAt"
            FROM ${userMerges} WHERE id = ${mergeId} FOR UPDATE`,
        )
        if (!m) throw mergeNotFound()
        if (m.undoneAt !== null) {
          throw new PlatformUserError('platform.user_merge_undone', 'Склейка уже отменена')
        }
        if (now.getTime() - toDate(m.createdAt).getTime() > UNDO_MS) {
          throw new PlatformUserError(
            'platform.user_merge_expired',
            `Отменить склейку можно в течение ${USER_MERGE_UNDO_DAYS} дней`,
          )
        }
        const p = m.primaryUserId
        const s = m.secondaryUserId
        const locked = await lockPair(db, p, s)
        if (locked.get(p)?.mergedIntoUserId != null) {
          throw new PlatformUserError(
            'platform.user_merge_not_last',
            'Сначала отмените более позднюю склейку основной записи',
          )
        }
        const snap = m.snapshot
        const changed = await changedSinceMerge(db, snap, p, s)
        if (changed.length) {
          throw conflict(
            changed,
            'Отмена невозможна: членство или владение группой изменились после склейки',
          )
        }

        // способы входа: основная отдаёт перенесённые поля, вторая получает их обратно
        await db.execute(
          sql`UPDATE ${users} SET
              email = CASE WHEN email = ${snap.moved.email} THEN NULL ELSE email END,
              email_verified = CASE WHEN email = ${snap.moved.email} THEN false
                ELSE email_verified END,
              telegram_user_id = CASE WHEN telegram_user_id = ${snap.moved.telegramUserId}::bigint
                THEN NULL ELSE telegram_user_id END,
              telegram_username = CASE WHEN telegram_username = ${snap.moved.telegramUsername}
                THEN NULL ELSE telegram_username END,
              updated_at = now()
            WHERE id = ${p}`,
        )
        await db.execute(
          sql`UPDATE ${users} SET email = ${snap.moved.email},
              email_verified = ${snap.moved.emailVerified},
              telegram_user_id = ${snap.moved.telegramUserId}::bigint,
              telegram_username = ${snap.moved.telegramUsername},
              merged_into_user_id = NULL, merged_at = NULL, updated_at = now()
            WHERE id = ${s}`,
        )
        await relinkBack(db, 'accounts', snap.accountIds, p, s)
        await relinkBack(db, 'bookings', snap.bookingIds, p, s)
        await relinkBack(db, 'payments', snap.paymentIds, p, s)
        await relinkBack(db, 'subscriptions', snap.subscriptionIds, p, s)
        await relinkBack(db, 'series_auto_bookings', snap.autoBookingIds, p, s)
        await relinkBack(db, 'event_invite_requests', snap.inviteRequestIds, p, s)
        await relinkBack(db, 'organization_members', snap.membershipIds, p, s)
        // объединённые членства (не менялись — проверено выше): сначала основная возвращает прежнюю
        // роль (owner не задваивается)
        for (const mm of snap.mergedMemberships) {
          await db.execute(
            sql`UPDATE organization_members SET role = ${mm.primaryRole}::member_role,
                status = ${mm.primaryStatus}::member_status, updated_at = now()
              WHERE id = ${mm.primaryRowId}`,
          )
        }
        for (const mm of snap.mergedMemberships) {
          await db.execute(
            sql`UPDATE organization_members SET role = ${mm.secondaryRole}::member_role,
                status = ${mm.secondaryStatus}::member_status, updated_at = now()
              WHERE id = ${mm.secondaryRowId}`,
          )
        }
        if (snap.organizationIds.length) {
          await db.execute(
            sql`UPDATE organizations SET owner_user_id = ${s}, updated_at = now()
              WHERE owner_user_id = ${p} AND id IN (${sql.join(
                snap.organizationIds.map((id) => sql`${id}`),
                sql`, `,
              )})`,
          )
        }
        await db.execute(sql`DELETE FROM sessions WHERE user_id = ${p}`)
        await db.execute(
          sql`UPDATE ${userMerges} SET undone_at = ${now.toISOString()}::timestamptz, undone_by_user_id = ${ctx.userId}
            WHERE id = ${m.id}`,
        )
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.USER_MERGE_UNDONE,
          entityType: 'user',
          entityId: s,
          newValue: { mergeId: m.id, primaryUserId: p, secondaryUserId: s },
        })
        return readMerge(db, m.id, now)
      })
    } catch (e) {
      if (uniqueViolation(e)) {
        throw conflict([], 'Отмена невозможна: данные записей изменились после склейки')
      }
      throw e
    }
  },
}
