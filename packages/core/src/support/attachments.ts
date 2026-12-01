import { randomUUID } from 'node:crypto'

import {
  and,
  asc,
  bookings,
  desc,
  eq,
  events,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  or,
  organizationMembers,
  organizations,
  sql,
  subscriptionPlans,
  subscriptions,
  supportAttachments,
  type DbOrTx,
} from '@volley-time/db'
import {
  SUPPORT_ATTACHMENT_MAX_BYTES,
  SUPPORT_ATTACHMENT_TYPES,
  SUPPORT_ATTACHMENTS_PER_MESSAGE,
  SUPPORT_CONTEXT_DAYS,
  SUPPORT_CONTEXT_PLATFORMS,
  type SupportAttachmentType,
  type SupportAttachmentView,
  type SupportAuthorRole,
  type SupportContextOptions,
  type SupportTicketContext,
  type SupportUploadTicket,
} from '@volley-time/shared'
import { z } from 'zod'

import { getDb, systemContext, type ServiceContext } from '../shared/context'

import {
  SupportAttachmentInvalidError,
  SupportAttachmentNotUploadedError,
  SupportAttachmentsLimitError,
  SupportAttachmentsUnavailableError,
  SupportAttachmentTooLargeError,
  SupportAttachmentTypeMismatchError,
  SupportAttachmentTypeUnsupportedError,
  SupportContextInvalidError,
} from './errors'
import { getSupportStorage } from './storage'

/**
 * Вложения и контекст обращения (29.1.3, P-24). Клиент получает короткую подписанную PUT-ссылку и
 * кладёт файл в приватный бакет; при отправке сообщения сервер проверяет свою загрузку (размер —
 * HEAD, сигнатура первых байт — ranged GET) и только потом привязывает её к сообщению. Вложение
 * видно там же, где его сообщение. Непривязанные загрузки старше часа удаляет планировщик.
 */

const DAY_MS = 86_400_000
const INT4_MAX = 2_147_483_647
/** PUT-ссылка действует 5 минут, GET-ссылка — 10 минут. */
const PUT_TTL_S = 300
const GET_TTL_S = 600
/** Непривязанная загрузка живёт час; не больше 10 таких загрузок на пользователя. */
export const SUPPORT_UPLOAD_TTL_MS = 3600_000
const PENDING_PER_USER = 10
const SNIFF_BYTES = 16
const CLEANUP_BATCH = 200
const OPTIONS_LIMIT = 50
const SCREEN_MAX = 200

const EXT: Record<SupportAttachmentType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/heic': 'heic',
}
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])

/** Тип изображения по первым байтам; не PNG, JPEG или HEIF — `null`. */
export function sniffImageType(b: Uint8Array): SupportAttachmentType | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, k) => b[i + k] === x)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (b.length >= 12 && at(4, 0x66, 0x74, 0x79, 0x70)) {
    const brand = String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!)
    if (HEIF_BRANDS.has(brand)) return 'image/heic'
  }
  return null
}

/**
 * Экран для контекста: только путь маршрута — без схемы, хоста, query и hash; сегменты, похожие
 * на токены (24+ символа base64url), заменяются на `:token`.
 */
export function sanitizeScreen(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let path = value.trim()
  if (!path) return null
  path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '')
  path = path.split(/[?#]/, 1)[0]!
  path = path
    .split('/')
    .map((s) => (/^[A-Za-z0-9_-]{24,}$/.test(s) ? ':token' : s))
    .join('/')
  if (!path.startsWith('/')) path = `/${path}`
  return path.slice(0, SCREEN_MAX)
}

const UploadInput = z
  .object({
    contentType: z.string().trim().toLowerCase().max(100),
    size: z.number().int().positive().max(INT4_MAX),
  })
  .strict()

/** Список id вложений сообщения (не больше 3 — проверка ниже, с понятной ошибкой). */
export const AttachmentIds = z.array(z.number().int().positive().max(INT4_MAX)).max(20).optional()

export const ContextInput = z
  .object({
    eventId: z.number().int().positive().max(INT4_MAX).optional(),
    subscriptionId: z.number().int().positive().max(INT4_MAX).optional(),
    screen: z.string().max(2000).optional(),
    appVersion: z.string().trim().max(40).optional(),
    platform: z.enum(SUPPORT_CONTEXT_PLATFORMS).optional(),
  })
  .strict()
  .optional()

function storageOrThrow() {
  const storage = getSupportStorage()
  if (!storage) throw new SupportAttachmentsUnavailableError()
  return storage
}

export const supportAttachmentService = {
  /**
   * Подписанная PUT-ссылка на загрузку (`POST /support/uploads`). Тип и размер проверяются до
   * загрузки и входят в подпись. Любой вошедший пользователь: автор обращения или команда.
   */
  async requestUpload(
    ctx: ServiceContext,
    input: unknown,
    opts: { now?: Date } = {},
  ): Promise<SupportUploadTicket> {
    const data = UploadInput.parse(input ?? {})
    const now = opts.now ?? new Date()
    const storage = storageOrThrow()
    if (!(SUPPORT_ATTACHMENT_TYPES as readonly string[]).includes(data.contentType))
      throw new SupportAttachmentTypeUnsupportedError()
    if (data.size > SUPPORT_ATTACHMENT_MAX_BYTES) throw new SupportAttachmentTooLargeError()
    const db = getDb(ctx)
    const [pending] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(supportAttachments)
      .where(
        and(
          eq(supportAttachments.uploaderUserId, ctx.userId),
          isNull(supportAttachments.messageId),
          gt(supportAttachments.createdAt, new Date(now.getTime() - SUPPORT_UPLOAD_TTL_MS)),
        ),
      )
    if ((pending?.n ?? 0) >= PENDING_PER_USER) throw new SupportAttachmentsLimitError()
    const objectKey = `support/${randomUUID()}`
    const [row] = await db
      .insert(supportAttachments)
      .values({
        objectKey,
        uploaderUserId: ctx.userId,
        contentType: data.contentType,
        sizeBytes: data.size,
        createdAt: now,
      })
      .returning({ id: supportAttachments.id })
    const put = storage.presignPut(objectKey, {
      contentType: data.contentType,
      size: data.size,
      expiresIn: PUT_TTL_S,
    })
    return {
      id: row!.id,
      method: 'PUT',
      uploadUrl: put.url,
      headers: put.headers,
      expiresAt: new Date(now.getTime() + PUT_TTL_S * 1000).toISOString(),
    }
  },
}

/** Нормализовать список вложений сообщения: без повторов, не больше 3. */
export function attachmentIds(ids: number[] | undefined): number[] {
  const list = ids ?? []
  if (list.length > SUPPORT_ATTACHMENTS_PER_MESSAGE) throw new SupportAttachmentsLimitError()
  if (new Set(list).size !== list.length) throw new SupportAttachmentInvalidError()
  return list
}

/**
 * Проверка своих загрузок до привязки (вне транзакции: запросы к хранилищу). Чужая, неизвестная,
 * привязанная или просроченная загрузка — `attachment_invalid`; нет объекта или другой размер —
 * `attachment_not_uploaded`; сигнатура не совпала с типом — объект и строка удаляются,
 * `attachment_type_mismatch`.
 */
export async function verifyUploads(userId: number, ids: number[], now: Date): Promise<void> {
  if (ids.length === 0) return
  const storage = storageOrThrow()
  const db = getDb({ userId })
  const rows = await db
    .select()
    .from(supportAttachments)
    .where(
      and(
        inArray(supportAttachments.id, ids),
        eq(supportAttachments.uploaderUserId, userId),
        isNull(supportAttachments.messageId),
        gt(supportAttachments.createdAt, new Date(now.getTime() - SUPPORT_UPLOAD_TTL_MS)),
      ),
    )
  if (rows.length !== ids.length) throw new SupportAttachmentInvalidError()
  for (const row of rows) {
    const head = await storage.head(row.objectKey)
    if (!head || head.size !== row.sizeBytes) throw new SupportAttachmentNotUploadedError()
    const start = await storage.readStart(row.objectKey, SNIFF_BYTES)
    if (!start) throw new SupportAttachmentNotUploadedError()
    if (sniffImageType(start) !== row.contentType) {
      await storage.remove(row.objectKey)
      await db
        .delete(supportAttachments)
        .where(and(eq(supportAttachments.id, row.id), isNull(supportAttachments.messageId)))
      throw new SupportAttachmentTypeMismatchError()
    }
  }
}

/** Привязать проверенные загрузки к сообщению в транзакции сообщения; гонка — `attachment_invalid`. */
export async function claimUploads(
  db: DbOrTx,
  userId: number,
  ids: number[],
  target: { ticketId: number; messageId: number },
  now: Date,
): Promise<void> {
  if (ids.length === 0) return
  const claimed = await db
    .update(supportAttachments)
    .set({ ticketId: target.ticketId, messageId: target.messageId, attachedAt: now })
    .where(
      and(
        inArray(supportAttachments.id, ids),
        eq(supportAttachments.uploaderUserId, userId),
        isNull(supportAttachments.messageId),
      ),
    )
    .returning({ id: supportAttachments.id })
  if (claimed.length !== ids.length) throw new SupportAttachmentInvalidError()
}

/** Вложения сообщений с короткими GET-ссылками; без хранилища — `url: null`. */
export async function attachmentViews(
  db: DbOrTx,
  messageIds: number[],
): Promise<Map<number, SupportAttachmentView[]>> {
  const byMessage = new Map<number, SupportAttachmentView[]>()
  if (messageIds.length === 0) return byMessage
  const storage = getSupportStorage()
  const rows = await db
    .select()
    .from(supportAttachments)
    .where(inArray(supportAttachments.messageId, messageIds))
    .orderBy(asc(supportAttachments.id))
  for (const row of rows) {
    const contentType = row.contentType as SupportAttachmentType
    const view: SupportAttachmentView = {
      id: row.id,
      contentType,
      size: row.sizeBytes,
      url:
        storage?.presignGet(row.objectKey, {
          contentType,
          filename: `support-${row.id}.${EXT[contentType]}`,
          expiresIn: GET_TTL_S,
        }) ?? null,
    }
    const list = byMessage.get(row.messageId!) ?? []
    list.push(view)
    byMessage.set(row.messageId!, list)
  }
  return byMessage
}

/**
 * Очистка непривязанных загрузок старше часа (шаг планировщика `support.uploads_cleanup`):
 * сначала объект, затем строка — только если она всё ещё не привязана. Повторный проход ничего
 * не делает; ошибка хранилища оставляет строку до следующего прохода. Без хранилища — пропуск.
 */
export async function cleanupSupportUploads(now: Date = new Date()): Promise<{ removed: number }> {
  const storage = getSupportStorage()
  if (!storage) return { removed: 0 }
  const db = getDb(systemContext())
  const due = await db
    .select({ id: supportAttachments.id, objectKey: supportAttachments.objectKey })
    .from(supportAttachments)
    .where(
      and(
        isNull(supportAttachments.messageId),
        lte(supportAttachments.createdAt, new Date(now.getTime() - SUPPORT_UPLOAD_TTL_MS)),
      ),
    )
    .orderBy(asc(supportAttachments.id))
    .limit(CLEANUP_BATCH)
  let removed = 0
  for (const row of due) {
    try {
      await storage.remove(row.objectKey)
    } catch (e) {
      console.error('[support] upload cleanup: storage error', (e as Error).message)
      continue
    }
    const gone = await db
      .delete(supportAttachments)
      .where(and(eq(supportAttachments.id, row.id), isNull(supportAttachments.messageId)))
      .returning({ id: supportAttachments.id })
    removed += gone.length
  }
  return { removed }
}

const STAFF_ROLES = ['owner', 'organizer', 'coach'] as const

async function eventOptions(db: DbOrTx, userId: number, now: Date, eventId?: number) {
  const from = new Date(now.getTime() - SUPPORT_CONTEXT_DAYS * DAY_MS)
  const to = new Date(now.getTime() + SUPPORT_CONTEXT_DAYS * DAY_MS)
  const booked = db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.eventId, events.id), eq(bookings.userId, userId)))
  const manages = db
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, events.organizationId),
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.status, 'active'),
        inArray(organizationMembers.role, [...STAFF_ROLES]),
      ),
    )
  const rows = await db
    .select({
      id: events.id,
      title: events.title,
      startsAt: events.startsAt,
      orgId: organizations.id,
      orgName: organizations.name,
    })
    .from(events)
    .innerJoin(organizations, eq(organizations.id, events.organizationId))
    .where(
      and(
        gte(events.startsAt, from),
        lte(events.startsAt, to),
        isNull(organizations.deletedAt),
        eventId !== undefined ? eq(events.id, eventId) : undefined,
        or(sql`EXISTS (${booked})`, sql`EXISTS (${manages})`),
      ),
    )
    .orderBy(desc(events.startsAt), desc(events.id))
    .limit(OPTIONS_LIMIT)
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    startsAt: r.startsAt.toISOString(),
    organization: { id: r.orgId, name: r.orgName },
  }))
}

async function subscriptionOptions(db: DbOrTx, userId: number, now: Date, subscriptionId?: number) {
  const from = new Date(now.getTime() - SUPPORT_CONTEXT_DAYS * DAY_MS)
  const rows = await db
    .select({
      id: subscriptions.id,
      planName: subscriptionPlans.name,
      status: subscriptions.status,
      orgId: organizations.id,
      orgName: organizations.name,
    })
    .from(subscriptions)
    .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, subscriptions.planId))
    .innerJoin(organizations, eq(organizations.id, subscriptions.organizationId))
    .where(
      and(
        eq(subscriptions.userId, userId),
        isNull(organizations.deletedAt),
        subscriptionId !== undefined ? eq(subscriptions.id, subscriptionId) : undefined,
        or(
          gte(subscriptions.purchasedAt, from),
          inArray(subscriptions.status, ['active', 'pending']),
        ),
      ),
    )
    .orderBy(desc(subscriptions.purchasedAt), desc(subscriptions.id))
    .limit(OPTIONS_LIMIT)
  return rows.map((r) => ({
    id: r.id,
    planName: r.planName,
    status: r.status,
    organization: { id: r.orgId, name: r.orgName },
  }))
}

export const supportContextService = {
  /**
   * Варианты «К чему относится» (`GET /support/context`): события, где у пользователя есть запись,
   * и события групп, где он владелец, организатор или тренер, ±30 дней от сейчас; его абонементы,
   * купленные за 30 дней или действующие. Без сумм и реквизитов.
   */
  async options(ctx: ServiceContext, opts: { now?: Date } = {}): Promise<SupportContextOptions> {
    const now = opts.now ?? new Date()
    const db = getDb(ctx)
    return {
      events: await eventOptions(db, ctx.userId, now),
      subscriptions: await subscriptionOptions(db, ctx.userId, now),
    }
  },
}

/**
 * Снимок контекста при создании обращения. Роль и группа — с сервера; событие и абонемент — только
 * из вариантов пользователя, иначе `context_invalid`.
 */
export async function buildSupportContext(
  db: DbOrTx,
  userId: number,
  input: z.infer<typeof ContextInput>,
  base: { role: SupportAuthorRole; organization: { id: number; name: string } | null },
  now: Date,
): Promise<SupportTicketContext> {
  const c = input ?? {}
  let event: SupportTicketContext['event'] = null
  let subscription: SupportTicketContext['subscription'] = null
  if (c.eventId !== undefined) {
    ;[event = null] = await eventOptions(db, userId, now, c.eventId)
    if (!event) throw new SupportContextInvalidError()
  }
  if (c.subscriptionId !== undefined) {
    ;[subscription = null] = await subscriptionOptions(db, userId, now, c.subscriptionId)
    if (!subscription) throw new SupportContextInvalidError()
  }
  return {
    role: base.role,
    organization: base.organization,
    event,
    subscription,
    screen: sanitizeScreen(c.screen),
    appVersion: c.appVersion || null,
    platform: c.platform ?? null,
    capturedAt: now.toISOString(),
  }
}
