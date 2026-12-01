import {
  alias,
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  organizationMembers,
  organizations,
  platformStaff,
  sql,
  supportTicketLinks,
  supportTicketMessages,
  supportTickets,
  users,
  type DbOrTx,
  type SupportTicketRow,
} from '@volley-time/db'
import {
  PLATFORM_POLICIES,
  SUPPORT_AUTOCLOSE_DAYS,
  SUPPORT_AUTOCLOSE_WARN_DAYS,
  SUPPORT_FIRST_RESPONSE_HOURS,
  SUPPORT_MESSAGE_MAX,
  SUPPORT_REOPEN_DAYS,
  SUPPORT_TICKET_CHANNELS,
  SUPPORT_TICKET_STATUSES,
  SUPPORT_TOPIC_MAX,
  addSupportHours,
  formatSupportTicketNumber,
  supportDueState,
  type PlatformRole,
  type PlatformSupportAssigneeList,
  type PlatformSupportTicketDetail,
  type PlatformSupportTicketList,
  type PlatformSupportTicketRow,
  type SupportAuthorRole,
  type SupportMessageKind,
  type SupportMessageView,
  type SupportTicketContext,
  type SupportTicketDetail,
  type SupportTicketList,
  type SupportTicketStatus,
  type SupportTicketView,
  type SupportUndeliveredReason,
} from '@volley-time/shared'
import { z } from 'zod'

type SQL = ReturnType<typeof sql>

import { AUDIT_ACTIONS } from '../audit/actions'
import { auditService } from '../audit/service'
import { normalizeRole } from '../permissions/policies'
import { assertRootAdmin } from '../permissions/root'
import { getDb, inTransaction, systemContext, type ServiceContext } from '../shared/context'

import {
  AttachmentIds,
  ContextInput,
  attachmentIds,
  attachmentViews,
  buildSupportContext,
  claimUploads,
  verifyUploads,
} from './attachments'
import { SUPPORT_TOKEN_RE, hashSupportToken } from './delivery'
import {
  SupportAssigneeInvalidError,
  SupportLinkInvalidError,
  SupportOrganizationUnavailableError,
  SupportTicketClosedError,
  SupportTicketNotFoundError,
  SupportTicketSolvedError,
} from './errors'
import { notifySupportAuthor, notifySupportTeam } from './notify'

/**
 * Обращения в поддержку (29.1.1, P-22). Пользователь видит свои обращения; владелец группы —
 * обращения своей группы (только чтение). Команда платформы (политика `support`: Owner, Admin,
 * Support) ведёт очередь. Внутренние заметки и имена сотрудников в API пользователя не попадают.
 * Срок первого ответа — 4 рабочих часа (`addSupportHours`), считается при создании и хранится.
 * Каждая смена статуса, исполнителя и темы пишется в журнал (R-07). Уведомления (29.1.2) ставятся
 * в журнал `scheduled_jobs` в той же транзакции (`./notify`), отправка — планировщиком после коммита.
 */

export interface SupportClock {
  /** Момент операции (тесты сроков); по умолчанию — сейчас. */
  now?: Date
}

const DAY_MS = 86_400_000
const INT4_MAX = 2_147_483_647
const LIST_LIMIT = 100
const QUEUE_LIMIT = 200
const AUTOCLOSE_MESSAGE = 'Обращение закрыто автоматически: 3 дня без ответа пользователя'
/** Сообщения, видимые пользователю: внутренние заметки — никогда. */
const USER_VISIBLE_KINDS: SupportMessageKind[] = ['user', 'support', 'system']

const Body = z.string().trim().min(1).max(SUPPORT_MESSAGE_MAX)
const ClientKey = z.string().trim().min(1).max(64).optional()

const CreateInput = z
  .object({
    topic: z.string().trim().min(1).max(SUPPORT_TOPIC_MAX),
    body: Body,
    channel: z.enum(SUPPORT_TICKET_CHANNELS),
    organizationId: z.number().int().positive().max(INT4_MAX).nullable().optional(),
    clientKey: ClientKey,
    /** Загрузки автора (29.1.3): до 3, проверяются до привязки. */
    attachments: AttachmentIds,
    /** Контекст из приложения (29.1.3): экран, версия, платформа, событие, абонемент. */
    context: ContextInput,
  })
  .strict()

const MessageInput = z
  .object({ body: Body, clientKey: ClientKey, attachments: AttachmentIds })
  .strict()

const ListQuery = z.object({
  mine: z.string().optional(),
  org: z.coerce.number().int().positive().max(INT4_MAX).optional(),
})

const ReplyInput = z
  .object({
    kind: z.enum(['support', 'internal']),
    body: Body,
    clientKey: ClientKey,
    attachments: AttachmentIds,
  })
  .strict()

const UpdateInput = z
  .object({
    status: z.enum(SUPPORT_TICKET_STATUSES).optional(),
    assigneeUserId: z.number().int().positive().max(INT4_MAX).nullable().optional(),
    topic: z.string().trim().min(1).max(SUPPORT_TOPIC_MAX).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Нечего менять' })

const QueueQuery = z.object({
  status: z.enum(['open', 'all', ...SUPPORT_TICKET_STATUSES]).default('open'),
  assignee: z.union([z.enum(['me', 'none']), z.coerce.number().int().positive()]).optional(),
  q: z.string().trim().max(100).optional(),
  /** Только «не доставлено» (29.1.2, R-12). */
  undelivered: z.enum(['1', 'true']).optional(),
})

const author = alias(users, 'support_author')
const assignee = alias(users, 'support_assignee')

const ticketSelect = {
  t: supportTickets,
  orgName: organizations.name,
  authorName: author.name,
  authorEmail: author.email,
  authorTelegram: author.telegramUsername,
  assigneeName: assignee.name,
}

type LoadedTicket = {
  t: SupportTicketRow
  orgName: string | null
  authorName: string | null
  authorEmail: string | null
  authorTelegram: string | null
  assigneeName: string | null
}

function loadTickets(db: DbOrTx, where: SQL | undefined) {
  return db
    .select(ticketSelect)
    .from(supportTickets)
    .leftJoin(organizations, eq(organizations.id, supportTickets.organizationId))
    .leftJoin(author, eq(author.id, supportTickets.authorUserId))
    .leftJoin(assignee, eq(assignee.id, supportTickets.assigneeUserId))
    .where(where)
}

function validId(id: number): void {
  if (!Number.isInteger(id) || id <= 0 || id > INT4_MAX) throw new SupportTicketNotFoundError()
}

async function lockTicket(db: DbOrTx, id: number, authorUserId?: number) {
  validId(id)
  const cond = eq(supportTickets.id, id)
  const [t] = await db
    .select()
    .from(supportTickets)
    .where(
      authorUserId === undefined ? cond : and(cond, eq(supportTickets.authorUserId, authorUserId)),
    )
    .for('update')
  if (!t) throw new SupportTicketNotFoundError()
  return t
}

async function isActiveOwner(db: DbOrTx, userId: number, organizationId: number) {
  const [m] = await db
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, organizationId),
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.role, 'owner'),
        eq(organizationMembers.status, 'active'),
      ),
    )
  return Boolean(m)
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)
const displayName = (name: string | null) => name?.trim() || 'Пользователь'

function canReopen(t: SupportTicketRow, now: Date) {
  return (
    t.status === 'solved' &&
    t.solvedAt !== null &&
    now.getTime() - t.solvedAt.getTime() <= SUPPORT_REOPEN_DAYS * DAY_MS
  )
}

function userView(row: LoadedTicket, viewerId: number | null, now: Date): SupportTicketView {
  const t = row.t
  const mine = viewerId !== null && t.authorUserId === viewerId
  return {
    id: t.id,
    number: formatSupportTicketNumber(t.number),
    topic: t.topic,
    channel: t.channel,
    status: t.status,
    authorRole: t.authorRole as SupportAuthorRole,
    organization:
      t.organizationId !== null ? { id: t.organizationId, name: row.orgName ?? '' } : null,
    mine,
    canReopen: mine && canReopen(t, now),
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    solvedAt: iso(t.solvedAt),
  }
}

function platformRow(row: LoadedTicket, now: Date): PlatformSupportTicketRow {
  const t = row.t
  return {
    id: t.id,
    number: formatSupportTicketNumber(t.number),
    topic: t.topic,
    channel: t.channel,
    status: t.status,
    authorRole: t.authorRole as SupportAuthorRole,
    organization:
      t.organizationId !== null ? { id: t.organizationId, name: row.orgName ?? '' } : null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    solvedAt: iso(t.solvedAt),
    author: {
      id: t.authorUserId,
      name: t.authorUserId !== null ? displayName(row.authorName) : (t.authorName ?? 'Гость'),
      email: t.authorUserId !== null ? row.authorEmail : t.authorEmail,
      telegramUsername: row.authorTelegram,
    },
    assignee:
      t.assigneeUserId !== null
        ? { id: t.assigneeUserId, name: displayName(row.assigneeName) }
        : null,
    firstResponseDueAt: t.firstResponseDueAt.toISOString(),
    firstRespondedAt: iso(t.firstRespondedAt),
    dueState: supportDueState(
      { dueAt: t.firstResponseDueAt, respondedAt: t.firstRespondedAt },
      now,
    ),
    autocloseWarnedAt: iso(t.autocloseWarnedAt),
    lastMessageAt: t.lastMessageAt.toISOString(),
    undelivered:
      t.undeliveredAt && t.undeliveredReason
        ? {
            at: t.undeliveredAt.toISOString(),
            reason: t.undeliveredReason as SupportUndeliveredReason,
          }
        : null,
  }
}

async function loadMessages(
  db: DbOrTx,
  ticketId: number,
  audience: 'user' | 'staff',
): Promise<SupportMessageView[]> {
  const rows = await db
    .select({ m: supportTicketMessages, name: users.name })
    .from(supportTicketMessages)
    .leftJoin(users, eq(users.id, supportTicketMessages.authorUserId))
    .where(
      audience === 'user'
        ? and(
            eq(supportTicketMessages.ticketId, ticketId),
            inArray(supportTicketMessages.kind, USER_VISIBLE_KINDS),
          )
        : eq(supportTicketMessages.ticketId, ticketId),
    )
    .orderBy(asc(supportTicketMessages.id))
  // вложения — только у сообщений, видимых этой аудитории (внутренние заметки пользователю нет)
  const files = await attachmentViews(
    db,
    rows.map(({ m }) => m.id),
  )
  return rows.map(({ m, name }) => ({
    id: m.id,
    kind: m.kind,
    body: m.body,
    // пользователю не показываются имена сотрудников: только автор сообщения пользователя
    author:
      m.authorUserId !== null && (audience === 'staff' || m.kind === 'user')
        ? { id: m.authorUserId, name: displayName(name) }
        : null,
    attachments: files.get(m.id) ?? [],
    createdAt: m.createdAt.toISOString(),
  }))
}

/** Повтор сообщения с тем же `clientKey`: вложения уже привязаны, проверка не нужна. */
async function repeatedMessage(db: DbOrTx, ticketId: number, clientKey: string | undefined) {
  if (!Number.isInteger(ticketId) || ticketId <= 0 || ticketId > INT4_MAX) return false
  return existingMessage(db, ticketId, clientKey)
}

/** Повторная отправка формы с тем же `clientKey` не проверяет вложения второй раз. */
async function ticketByClientKey(db: DbOrTx, userId: number, clientKey: string | undefined) {
  if (!clientKey) return null
  const [t] = await db
    .select({ id: supportTickets.id })
    .from(supportTickets)
    .where(and(eq(supportTickets.authorUserId, userId), eq(supportTickets.clientKey, clientKey)))
  return t ?? null
}

/**
 * Контекст обращения (29.1.3) видит автор (и по ссылке из письма, `viewerId === null`) и команда;
 * владелец группы — нет: в контексте события и абонементы автора.
 */
function userContext(t: SupportTicketRow, viewerId: number | null): SupportTicketContext | null {
  const visible = viewerId === null || t.authorUserId === viewerId
  return visible ? ((t.context as SupportTicketContext | null) ?? null) : null
}

async function userDetail(
  db: DbOrTx,
  id: number,
  viewerId: number | null,
  now: Date,
): Promise<SupportTicketDetail> {
  const [row] = await loadTickets(db, eq(supportTickets.id, id))
  if (!row) throw new SupportTicketNotFoundError()
  return {
    ...userView(row, viewerId, now),
    context: userContext(row.t, viewerId),
    messages: await loadMessages(db, id, 'user'),
  }
}

async function staffDetail(
  db: DbOrTx,
  id: number,
  now: Date,
): Promise<PlatformSupportTicketDetail> {
  validId(id)
  const [row] = await loadTickets(db, eq(supportTickets.id, id))
  if (!row) throw new SupportTicketNotFoundError()
  return {
    ...platformRow(row, now),
    context: (row.t.context as SupportTicketContext | null) ?? null,
    messages: await loadMessages(db, id, 'staff'),
  }
}

async function recordStatus(
  ctx: ServiceContext,
  t: SupportTicketRow,
  to: SupportTicketStatus,
  extra: Record<string, unknown> = {},
) {
  await auditService.record(ctx, {
    action: AUDIT_ACTIONS.SUPPORT_TICKET_STATUS_CHANGED,
    entityType: 'support_ticket',
    entityId: t.id,
    oldValue: { status: t.status },
    newValue: { number: formatSupportTicketNumber(t.number), from: t.status, to, ...extra },
  })
}

/** Поля, которые меняет переход статуса (решено, есть ответ, возврат из них). */
function statusFields(from: SupportTicketStatus, to: SupportTicketStatus, now: Date) {
  const set: Partial<typeof supportTickets.$inferInsert> = { status: to }
  if (to === 'solved') set.solvedAt = now
  else if (from === 'solved') set.solvedAt = null
  if (to === 'answered') {
    set.answeredAt = now
    set.autocloseWarnedAt = null
  } else if (from === 'answered') {
    set.answeredAt = null
    set.autocloseWarnedAt = null
  }
  return set
}

async function existingMessage(db: DbOrTx, ticketId: number, clientKey: string | undefined) {
  if (!clientKey) return false
  const [m] = await db
    .select({ id: supportTicketMessages.id })
    .from(supportTicketMessages)
    .where(
      and(
        eq(supportTicketMessages.ticketId, ticketId),
        eq(supportTicketMessages.clientKey, clientKey),
      ),
    )
  return Boolean(m)
}

export const supportService = {
  /** Создать обращение (вошедший автор). Тот же `clientKey` автора возвращает прежнее обращение. */
  async create(
    ctx: ServiceContext,
    input: unknown,
    opts: SupportClock = {},
  ): Promise<SupportTicketDetail> {
    const data = CreateInput.parse(input ?? {})
    const now = opts.now ?? new Date()
    const files = attachmentIds(data.attachments)
    if (files.length > 0 && !(await ticketByClientKey(getDb(ctx), ctx.userId, data.clientKey)))
      await verifyUploads(ctx.userId, files, now)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const byKey = async () => {
        const t = await ticketByClientKey(db, ctx.userId, data.clientKey)
        return t ? userDetail(db, t.id, ctx.userId, now) : null
      }
      const repeated = await byKey()
      if (repeated) return repeated
      let authorRole: SupportAuthorRole = 'player'
      let organization: { id: number; name: string } | null = null
      const organizationId = data.organizationId ?? null
      if (organizationId !== null) {
        const [m] = await db
          .select({ role: organizationMembers.role, name: organizations.name })
          .from(organizationMembers)
          .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
          .where(
            and(
              eq(organizationMembers.organizationId, organizationId),
              eq(organizationMembers.userId, ctx.userId),
              eq(organizationMembers.status, 'active'),
            ),
          )
        if (!m) throw new SupportOrganizationUnavailableError()
        authorRole = normalizeRole(m.role) as SupportAuthorRole
        organization = { id: organizationId, name: m.name }
      }
      const context = await buildSupportContext(
        db,
        ctx.userId,
        data.context,
        { role: authorRole, organization },
        now,
      )
      const [t] = await db
        .insert(supportTickets)
        .values({
          authorUserId: ctx.userId,
          authorRole,
          organizationId,
          topic: data.topic,
          channel: data.channel,
          clientKey: data.clientKey ?? null,
          context,
          firstResponseDueAt: addSupportHours(now, SUPPORT_FIRST_RESPONSE_HOURS),
          lastMessageAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [supportTickets.authorUserId, supportTickets.clientKey] })
        .returning()
      if (!t) {
        // параллельная повторная отправка с тем же ключом уже создала обращение
        const again = await byKey()
        if (again) return again
        throw new SupportTicketNotFoundError()
      }
      const [first] = await db
        .insert(supportTicketMessages)
        .values({
          ticketId: t.id,
          kind: 'user',
          authorUserId: ctx.userId,
          body: data.body,
          createdAt: now,
        })
        .returning({ id: supportTicketMessages.id })
      await claimUploads(db, ctx.userId, files, { ticketId: t.id, messageId: first!.id }, now)
      await notifySupportAuthor(db, t, 'support_ticket_received', 'created', now)
      await notifySupportTeam(db, t, 'support_staff_new_ticket', 'created', now)
      await auditService.record(tx, {
        action: AUDIT_ACTIONS.SUPPORT_TICKET_CREATED,
        entityType: 'support_ticket',
        entityId: t.id,
        newValue: {
          number: formatSupportTicketNumber(t.number),
          channel: t.channel,
          organizationId,
          authorRole,
        },
      })
      return userDetail(db, t.id, ctx.userId, now)
    })
  },

  /** Свои обращения (`mine`) или обращения группы (`org`, только владелец группы). */
  async list(
    ctx: ServiceContext,
    query: unknown,
    opts: SupportClock = {},
  ): Promise<SupportTicketList> {
    const q = ListQuery.parse(query ?? {})
    const now = opts.now ?? new Date()
    const db = getDb(ctx)
    let where: SQL
    if (q.org !== undefined) {
      if (!(await isActiveOwner(db, ctx.userId, q.org)))
        throw new SupportOrganizationUnavailableError()
      where = eq(supportTickets.organizationId, q.org)
    } else {
      where = eq(supportTickets.authorUserId, ctx.userId)
    }
    const rows = await loadTickets(db, where)
      .orderBy(desc(supportTickets.lastMessageAt), desc(supportTickets.id))
      .limit(LIST_LIMIT)
    return { items: rows.map((r) => userView(r, ctx.userId, now)) }
  },

  /** Обращение и его сообщения без внутренних заметок: автор или владелец группы, иначе 404. */
  async get(
    ctx: ServiceContext,
    id: number,
    opts: SupportClock = {},
  ): Promise<SupportTicketDetail> {
    validId(id)
    const now = opts.now ?? new Date()
    const db = getDb(ctx)
    const [row] = await loadTickets(db, eq(supportTickets.id, id))
    if (!row) throw new SupportTicketNotFoundError()
    const visible =
      row.t.authorUserId === ctx.userId ||
      (row.t.organizationId !== null && (await isActiveOwner(db, ctx.userId, row.t.organizationId)))
    if (!visible) throw new SupportTicketNotFoundError()
    return {
      ...userView(row, ctx.userId, now),
      context: userContext(row.t, ctx.userId),
      messages: await loadMessages(db, id, 'user'),
    }
  },

  /**
   * Сообщение автора. «Есть ответ» → «в работе»; «решено» возвращается в «в работе» в течение 7
   * дней, позже — 409 `support.ticket_closed`. Тот же `clientKey` не создаёт второе сообщение.
   */
  async postMessage(
    ctx: ServiceContext,
    id: number,
    input: unknown,
    opts: SupportClock = {},
  ): Promise<SupportTicketDetail> {
    const data = MessageInput.parse(input ?? {})
    const now = opts.now ?? new Date()
    const files = attachmentIds(data.attachments)
    if (files.length > 0 && !(await repeatedMessage(getDb(ctx), id, data.clientKey)))
      await verifyUploads(ctx.userId, files, now)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const t = await lockTicket(db, id, ctx.userId)
      if (await existingMessage(db, t.id, data.clientKey))
        return userDetail(db, t.id, ctx.userId, now)
      if (t.status === 'solved' && !canReopen(t, now)) throw new SupportTicketClosedError()
      const [m] = await db
        .insert(supportTicketMessages)
        .values({
          ticketId: t.id,
          kind: 'user',
          authorUserId: ctx.userId,
          body: data.body,
          clientKey: data.clientKey ?? null,
          createdAt: now,
        })
        .returning({ id: supportTicketMessages.id })
      await claimUploads(db, ctx.userId, files, { ticketId: t.id, messageId: m!.id }, now)
      await notifySupportTeam(db, t, 'support_staff_user_reply', `message:${m!.id}`, now)
      const next: SupportTicketStatus =
        t.status === 'solved' || t.status === 'answered' ? 'in_progress' : t.status
      await db
        .update(supportTickets)
        .set({ ...statusFields(t.status, next, now), lastMessageAt: now, updatedAt: now })
        .where(eq(supportTickets.id, t.id))
      if (next !== t.status) await recordStatus(tx, t, next)
      return userDetail(db, t.id, ctx.userId, now)
    })
  },

  /** Автор закрывает обращение сам; повторный вызов ничего не меняет. Своё действие не уведомляет. */
  async solve(
    ctx: ServiceContext,
    id: number,
    opts: SupportClock = {},
  ): Promise<SupportTicketDetail> {
    const now = opts.now ?? new Date()
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const t = await lockTicket(db, id, ctx.userId)
      if (t.status !== 'solved') {
        await db
          .update(supportTickets)
          .set({ ...statusFields(t.status, 'solved', now), updatedAt: now })
          .where(eq(supportTickets.id, t.id))
        await recordStatus(tx, t, 'solved')
      }
      return userDetail(db, t.id, ctx.userId, now)
    })
  },

  /**
   * Кнопка бота «Вопрос решён» (29.1.2): автор по Telegram id нажавшего. Id обращения из
   * `callback_data` не доверяем — чужое, несуществующее обращение или неизвестный Telegram id
   * дают `not_found` без изменений. Повтор — `solved`.
   */
  async solveFromBot(
    telegramId: string,
    ticketId: number,
    opts: SupportClock = {},
  ): Promise<'solved' | 'not_found'> {
    if (!/^\d{1,15}$/.test(telegramId)) return 'not_found'
    const [u] = await getDb(systemContext())
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.telegramUserId, BigInt(telegramId)), eq(users.isActive, true)))
    if (!u) return 'not_found'
    try {
      await supportService.solve({ userId: u.id }, ticketId, opts)
      return 'solved'
    } catch (e) {
      if (e instanceof SupportTicketNotFoundError) return 'not_found'
      throw e
    }
  },
}

export const supportLinkService = {
  /**
   * Переписка по ссылке из письма (`GET /api/support/t/{token}`, 29.1.2): только чтение, без
   * внутренних заметок и имён сотрудников. Первое открытие гасит ссылку атомарным UPDATE, поэтому
   * параллельные открытия получат переписку один раз. Неизвестная, истёкшая, использованная и
   * отозванная ссылка — одинаковый 404 `support.link_invalid`.
   */
  async open(token: string, opts: SupportClock = {}): Promise<SupportTicketDetail> {
    if (!SUPPORT_TOKEN_RE.test(token)) throw new SupportLinkInvalidError()
    const now = opts.now ?? new Date()
    const db = getDb(systemContext())
    const [link] = await db
      .update(supportTicketLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(supportTicketLinks.tokenHash, hashSupportToken(token)),
          isNull(supportTicketLinks.usedAt),
          isNull(supportTicketLinks.revokedAt),
          gt(supportTicketLinks.expiresAt, now),
        ),
      )
      .returning({ ticketId: supportTicketLinks.ticketId })
    if (!link) throw new SupportLinkInvalidError()
    return userDetail(db, link.ticketId, null, now)
  },
}

async function assertAssignable(db: DbOrTx, userId: number) {
  const [row] = await db
    .select({ role: platformStaff.role })
    .from(platformStaff)
    .innerJoin(users, eq(users.id, platformStaff.userId))
    .where(and(eq(platformStaff.userId, userId), eq(users.isActive, true)))
  if (!row || !(PLATFORM_POLICIES.support as readonly PlatformRole[]).includes(row.role))
    throw new SupportAssigneeInvalidError()
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`)
}

export const platformSupportService = {
  /**
   * Кому можно передать обращение (29.3.6): активные члены команды с политикой `support`, как в
   * проверке `assertAssignable`. Только id и имя: контактов и ролей нет.
   */
  async assignees(ctx: ServiceContext): Promise<PlatformSupportAssigneeList> {
    await assertRootAdmin(ctx, 'support')
    const roles = PLATFORM_POLICIES.support as readonly PlatformRole[]
    const rows = await getDb(ctx)
      .select({ id: users.id, name: users.name })
      .from(platformStaff)
      .innerJoin(users, eq(users.id, platformStaff.userId))
      .where(and(inArray(platformStaff.role, [...roles]), eq(users.isActive, true)))
      .orderBy(asc(users.name), asc(users.id))
    return { items: rows.map((r) => ({ id: r.id, name: displayName(r.name) })) }
  },

  /**
   * Очередь (R-12): открытые по умолчанию, сначала ближайший срок. Поиск — по номеру и теме;
   * по контактам не ищет (Analyst без контактов, решение владельца 2026-11-25).
   */
  async queue(
    ctx: ServiceContext,
    query: unknown,
    opts: SupportClock = {},
  ): Promise<PlatformSupportTicketList> {
    await assertRootAdmin(ctx, 'support')
    const q = QueueQuery.parse(query ?? {})
    const now = opts.now ?? new Date()
    const filters: (SQL | undefined)[] = []
    if (q.status === 'open') filters.push(ne(supportTickets.status, 'solved'))
    else if (q.status !== 'all') filters.push(eq(supportTickets.status, q.status))
    if (q.assignee === 'me') filters.push(eq(supportTickets.assigneeUserId, ctx.userId))
    else if (q.assignee === 'none') filters.push(isNull(supportTickets.assigneeUserId))
    else if (typeof q.assignee === 'number')
      filters.push(eq(supportTickets.assigneeUserId, q.assignee))
    if (q.undelivered) filters.push(isNotNull(supportTickets.undeliveredAt))
    if (q.q) {
      const number = /^(?:S-?)?(\d{1,9})$/i.exec(q.q)
      filters.push(
        number
          ? eq(supportTickets.number, Number(number[1]))
          : sql`${supportTickets.topic} ILIKE ${`%${escapeLike(q.q)}%`}`,
      )
    }
    const rows = await loadTickets(getDb(ctx), and(...filters))
      .orderBy(
        sql`${supportTickets.status} = 'solved'`,
        asc(supportTickets.firstResponseDueAt),
        asc(supportTickets.id),
      )
      .limit(QUEUE_LIMIT)
    return { items: rows.map((r) => platformRow(r, now)) }
  },

  /** Карточка обращения со всеми сообщениями, включая внутренние заметки. */
  async get(
    ctx: ServiceContext,
    id: number,
    opts: SupportClock = {},
  ): Promise<PlatformSupportTicketDetail> {
    await assertRootAdmin(ctx, 'support')
    return staffDetail(getDb(ctx), id, opts.now ?? new Date())
  },

  /**
   * Ответ поддержки (`support`) или внутренняя заметка (`internal`). Ответ переводит обращение в
   * «есть ответ», фиксирует первый ответ и, если исполнителя нет, назначает отвечающего. Строка
   * блокируется: два одновременных ответа сохраняются оба, переход и назначение — один раз.
   */
  async reply(
    ctx: ServiceContext,
    id: number,
    input: unknown,
    opts: SupportClock = {},
  ): Promise<PlatformSupportTicketDetail> {
    await assertRootAdmin(ctx, 'support')
    const data = ReplyInput.parse(input ?? {})
    const now = opts.now ?? new Date()
    const files = attachmentIds(data.attachments)
    if (files.length > 0 && !(await repeatedMessage(getDb(ctx), id, data.clientKey)))
      await verifyUploads(ctx.userId, files, now)
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const t = await lockTicket(db, id)
      if (await existingMessage(db, t.id, data.clientKey)) return staffDetail(db, t.id, now)
      if (data.kind === 'support' && t.status === 'solved') throw new SupportTicketSolvedError()
      const [m] = await db
        .insert(supportTicketMessages)
        .values({
          ticketId: t.id,
          kind: data.kind,
          authorUserId: ctx.userId,
          body: data.body,
          clientKey: data.clientKey ?? null,
          // ответ поддержки ждёт доставки автору; внутренняя заметка не уведомляет никого
          deliveryStatus: data.kind === 'support' ? 'pending' : null,
          createdAt: now,
        })
        .returning({ id: supportTicketMessages.id })
      await claimUploads(db, ctx.userId, files, { ticketId: t.id, messageId: m!.id }, now)
      if (data.kind === 'support') {
        await notifySupportAuthor(db, t, 'support_reply', `message:${m!.id}`, now, {
          messageId: m!.id,
        })
        const set: Partial<typeof supportTickets.$inferInsert> = {
          ...statusFields(t.status, 'answered', now),
          // повторный ответ в «есть ответ» продлевает срок автозакрытия
          answeredAt: now,
          autocloseWarnedAt: null,
          firstRespondedAt: t.firstRespondedAt ?? now,
          lastMessageAt: now,
          updatedAt: now,
        }
        if (t.assigneeUserId === null) set.assigneeUserId = ctx.userId
        await db.update(supportTickets).set(set).where(eq(supportTickets.id, t.id))
        if (t.assigneeUserId === null)
          await auditService.record(tx, {
            action: AUDIT_ACTIONS.SUPPORT_TICKET_ASSIGNED,
            entityType: 'support_ticket',
            entityId: t.id,
            newValue: { number: formatSupportTicketNumber(t.number), from: null, to: ctx.userId },
          })
        if (t.status !== 'answered') await recordStatus(tx, t, 'answered')
      } else {
        await db.update(supportTickets).set({ updatedAt: now }).where(eq(supportTickets.id, t.id))
      }
      return staffDetail(db, t.id, now)
    })
  },

  /**
   * Статус, исполнитель, тема. Исполнитель — член команды с доступом к поддержке. Назначение
   * «нового» обращения берёт его в работу. Каждое изменение — запись журнала «было → стало».
   */
  async update(
    ctx: ServiceContext,
    id: number,
    input: unknown,
    opts: SupportClock = {},
  ): Promise<PlatformSupportTicketDetail> {
    await assertRootAdmin(ctx, 'support')
    const data = UpdateInput.parse(input ?? {})
    const now = opts.now ?? new Date()
    return inTransaction(ctx, async (tx) => {
      const db = getDb(tx)
      const t = await lockTicket(db, id)
      const number = formatSupportTicketNumber(t.number)
      const set: Partial<typeof supportTickets.$inferInsert> = {}
      let status = data.status ?? t.status
      if (data.assigneeUserId !== undefined && data.assigneeUserId !== t.assigneeUserId) {
        if (data.assigneeUserId !== null) await assertAssignable(db, data.assigneeUserId)
        set.assigneeUserId = data.assigneeUserId
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.SUPPORT_TICKET_ASSIGNED,
          entityType: 'support_ticket',
          entityId: t.id,
          oldValue: { assigneeUserId: t.assigneeUserId },
          newValue: { number, from: t.assigneeUserId, to: data.assigneeUserId },
        })
        if (data.status === undefined && t.status === 'new' && data.assigneeUserId !== null)
          status = 'in_progress'
      }
      if (status !== t.status) {
        Object.assign(set, statusFields(t.status, status, now))
        await recordStatus(tx, t, status)
        // строка заблокирована: одинаковые параллельные изменения дают одно уведомление
        await notifySupportAuthor(
          db,
          t,
          status === 'solved' ? 'support_closed' : 'support_status_changed',
          `status:${status}:${now.getTime()}`,
          now,
          { ticketStatus: status },
        )
      }
      if (data.topic !== undefined && data.topic !== t.topic) {
        set.topic = data.topic
        await auditService.record(tx, {
          action: AUDIT_ACTIONS.SUPPORT_TICKET_TOPIC_CHANGED,
          entityType: 'support_ticket',
          entityId: t.id,
          oldValue: { topic: t.topic },
          newValue: { number, from: t.topic, to: data.topic },
        })
      }
      if (Object.keys(set).length > 0)
        await db
          .update(supportTickets)
          .set({ ...set, updatedAt: now })
          .where(eq(supportTickets.id, t.id))
      return staffDetail(db, t.id, now)
    })
  },
}

/**
 * Автозакрытие (планировщик): «есть ответ» без реакции 2 дня — отметка `autoclose_warned_at` и
 * «Закроем через сутки» автору (29.1.2) в одной транзакции; ещё через сутки после отметки —
 * «решено» с системным сообщением, записью журнала и уведомлением автору. Обе операции выбирают строки по состоянию на `now` и
 * идемпотентны: повторный и параллельный проходы не ставят вторую отметку и не закрывают дважды.
 */
export async function runSupportAutoClose(
  now: Date = new Date(),
): Promise<{ warned: number[]; solved: number[] }> {
  const ctx = systemContext()
  const warned = await inTransaction(ctx, async (tx) => {
    const txDb = getDb(tx)
    const rows = await txDb
      .update(supportTickets)
      .set({ autocloseWarnedAt: now })
      .where(
        and(
          eq(supportTickets.status, 'answered'),
          isNull(supportTickets.autocloseWarnedAt),
          lte(
            supportTickets.answeredAt,
            new Date(now.getTime() - SUPPORT_AUTOCLOSE_WARN_DAYS * DAY_MS),
          ),
        ),
      )
      .returning()
    for (const t of rows)
      await notifySupportAuthor(
        txDb,
        t,
        'support_autoclose_warning',
        `warned:${now.getTime()}`,
        now,
      )
    return rows
  })
  const solved = await inTransaction(ctx, async (tx) => {
    const txDb = getDb(tx)
    const due = await txDb
      .select()
      .from(supportTickets)
      .where(
        and(
          eq(supportTickets.status, 'answered'),
          lte(supportTickets.answeredAt, new Date(now.getTime() - SUPPORT_AUTOCLOSE_DAYS * DAY_MS)),
          lte(
            supportTickets.autocloseWarnedAt,
            new Date(
              now.getTime() - (SUPPORT_AUTOCLOSE_DAYS - SUPPORT_AUTOCLOSE_WARN_DAYS) * DAY_MS,
            ),
          ),
        ),
      )
      .for('update', { skipLocked: true })
    for (const t of due) {
      await txDb
        .update(supportTickets)
        .set({ ...statusFields(t.status, 'solved', now), updatedAt: now })
        .where(eq(supportTickets.id, t.id))
      await txDb.insert(supportTicketMessages).values({
        ticketId: t.id,
        kind: 'system',
        body: AUTOCLOSE_MESSAGE,
        createdAt: now,
      })
      await recordStatus(tx, t, 'solved', { reason: 'autoclose' })
      await notifySupportAuthor(txDb, t, 'support_closed', `autoclose:${now.getTime()}`, now, {
        ticketStatus: 'solved',
        autoclose: true,
      })
    }
    return due.map((t) => t.id)
  })
  return {
    warned: warned.map((r) => r.id).sort((a, b) => a - b),
    solved: solved.sort((a, b) => a - b),
  }
}
