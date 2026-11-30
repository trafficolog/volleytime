import { createHash, randomBytes } from 'node:crypto'

import {
  and,
  eq,
  isNull,
  platformStaff,
  supportTicketLinks,
  supportTicketMessages,
  supportTickets,
  users,
  type DbOrTx,
} from '@volley-time/db'
import {
  PLATFORM_POLICIES,
  SUPPORT_LINK_TTL_DAYS,
  formatSupportTicketNumber,
  type PlatformRole,
  type SupportUndeliveredReason,
} from '@volley-time/shared'

import { DeliveryError } from '../notifier/delivery-error'
import { notifierService, webUrl } from '../notifier/service'
import { renderMessage, type NotificationType, type TemplateParams } from '../notifier/templates'

/**
 * Доставка обращений и ответов поддержки (29.1.2, P-23). Задачи ставятся в журнал `scheduled_jobs`
 * в транзакции бизнес-операции (`support/notify.ts`) и уходят планировщиком после коммита.
 * Автору — в бот; нет Telegram или бот заблокирован — письмо со ссылкой на переписку, если есть
 * адрес; иначе обращение помечается «не доставлено» (R-12). Команде поддержки — только в бот.
 */

/** Уведомления автору обращения. */
export const SUPPORT_AUTHOR_TYPES = [
  'support_ticket_received',
  'support_reply',
  'support_status_changed',
  'support_autoclose_warning',
  'support_closed',
] as const satisfies readonly NotificationType[]
/** Уведомления команде поддержки. */
export const SUPPORT_STAFF_TYPES = [
  'support_staff_new_ticket',
  'support_staff_user_reply',
] as const satisfies readonly NotificationType[]

type SupportAuthorType = (typeof SUPPORT_AUTHOR_TYPES)[number]

const AUTHOR = new Set<string>(SUPPORT_AUTHOR_TYPES)
const STAFF = new Set<string>(SUPPORT_STAFF_TYPES)

export const isSupportNotification = (kind: string): boolean => AUTHOR.has(kind) || STAFF.has(kind)

/** Данные задачи журнала: только идентификаторы, текст читается из БД при отправке. */
export interface SupportJobParams {
  ticketId: number
  messageId?: number
  ticketStatus?: string
  autoclose?: boolean
}

export interface SupportEmail {
  to: string
  subject: string
  text: string
}
type EmailSender = (message: SupportEmail) => Promise<void>

/**
 * Отправка письма: web подключает драйвер `EMAIL_DRIVER` (console/memory; реальная отправка —
 * Unisender, LEG-29, отдельная задача). Не настроено — email-канала нет.
 */
let emailSender: EmailSender | null = null
export function setSupportEmailSender(sender: EmailSender | null): void {
  emailSender = sender
}

/**
 * Письмо с живым одноразовым токеном нельзя отдавать драйверу `console` в production: оно попало бы
 * в журнал процесса (29.1.2, решение владельца 2026-11-30). Реальный SMTP — отдельная задача.
 */
const emailUnsafeInProduction = (): boolean =>
  process.env.NODE_ENV === 'production' && (process.env.EMAIL_DRIVER ?? 'console') === 'console'

const DAY_MS = 86_400_000
/** Токен ссылки: 32 случайных байта в base64url. */
export const SUPPORT_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
export const hashSupportToken = (token: string) => createHash('sha256').update(token).digest('hex')

export interface SupportDeliveryOutcome {
  status: 'done' | 'skipped'
  lastError: string | null
}

/** Отметить «не доставлено» у обращения и, для ответа поддержки, у сообщения. */
export async function markSupportUndelivered(
  db: DbOrTx,
  params: SupportJobParams,
  reason: SupportUndeliveredReason,
  now: Date,
): Promise<void> {
  await db
    .update(supportTickets)
    .set({ undeliveredAt: now, undeliveredReason: reason })
    .where(eq(supportTickets.id, params.ticketId))
  if (params.messageId)
    await db
      .update(supportTicketMessages)
      .set({ deliveryStatus: 'undelivered', deliveryError: reason })
      .where(eq(supportTicketMessages.id, params.messageId))
}

async function markDelivered(
  db: DbOrTx,
  params: SupportJobParams,
  status: 'sent' | 'emailed',
): Promise<void> {
  await db
    .update(supportTickets)
    .set({ undeliveredAt: null, undeliveredReason: null })
    .where(eq(supportTickets.id, params.ticketId))
  if (params.messageId)
    await db
      .update(supportTicketMessages)
      .set({ deliveryStatus: status, deliveryError: null })
      .where(eq(supportTicketMessages.id, params.messageId))
}

/** Новая ссылка обращения: прежние неиспользованные отзываются, в БД — только хэш. */
async function issueLink(
  db: DbOrTx,
  ticketId: number,
  now: Date,
): Promise<{ token: string; tokenHash: string }> {
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashSupportToken(token)
  await db
    .update(supportTicketLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(supportTicketLinks.ticketId, ticketId),
        isNull(supportTicketLinks.usedAt),
        isNull(supportTicketLinks.revokedAt),
      ),
    )
  await db.insert(supportTicketLinks).values({
    ticketId,
    tokenHash,
    expiresAt: new Date(now.getTime() + SUPPORT_LINK_TTL_DAYS * DAY_MS),
    createdAt: now,
  })
  return { token, tokenHash }
}

const EMAIL_HEADLINE: Record<SupportAuthorType, string> = {
  support_ticket_received: 'Мы получили ваше обращение и ответим в рабочее время.',
  support_reply: 'Поддержка ответила на ваше обращение:',
  support_status_changed: 'Статус вашего обращения изменился.',
  support_autoclose_warning:
    'Закроем обращение через сутки, если вопрос решён. Если нет — откройте переписку.',
  support_closed: 'Ваше обращение закрыто.',
}

function renderEmail(
  type: SupportAuthorType,
  number: string,
  topic: string,
  replyText: string | undefined,
  link: string,
): Omit<SupportEmail, 'to'> {
  const lines = [EMAIL_HEADLINE[type]]
  if (type === 'support_reply' && replyText) lines.push('', replyText)
  lines.push(
    '',
    `Переписка: ${link}`,
    `Ссылка действует ${SUPPORT_LINK_TTL_DAYS} дней и открывается один раз. Не пересылайте её.`,
  )
  return { subject: `Поддержка Volley Time · ${number} · ${topic}`, text: lines.join('\n') }
}

async function staffEligible(db: DbOrTx, userId: number) {
  const [row] = await db
    .select({ role: platformStaff.role, isActive: users.isActive, tg: users.telegramUserId })
    .from(platformStaff)
    .innerJoin(users, eq(users.id, platformStaff.userId))
    .where(eq(platformStaff.userId, userId))
  if (!row || !row.isActive) return null
  if (!(PLATFORM_POLICIES.support as readonly PlatformRole[]).includes(row.role)) return null
  return row
}

/**
 * Одна задача поддержки из журнала. Возвращает итог для журнала; сбой Telegram, кроме блокировки,
 * и сбой письма — исключение (журнал повторяет с backoff, лимит Bot API откладывает).
 */
export async function deliverSupportJob(
  db: DbOrTx,
  kind: string,
  userId: number,
  params: SupportJobParams,
  now: () => Date,
): Promise<SupportDeliveryOutcome> {
  const [t] = await db.select().from(supportTickets).where(eq(supportTickets.id, params.ticketId))
  if (!t) return { status: 'skipped', lastError: 'stale' }
  const number = formatSupportTicketNumber(t.number)
  let replyText: string | undefined
  if (params.messageId) {
    const [m] = await db
      .select({ body: supportTicketMessages.body, kind: supportTicketMessages.kind })
      .from(supportTicketMessages)
      .where(eq(supportTicketMessages.id, params.messageId))
    // текст уходит только у ответа поддержки: заметки и сообщения пользователя — никогда
    if (m?.kind === 'support') replyText = m.body
  }
  const base = webUrl()
  const template: TemplateParams = {
    ticketId: t.id,
    ticketNumber: number,
    ticketTopic: t.topic,
    replyText,
    ticketStatus: params.ticketStatus,
    autoclose: params.autoclose,
  }

  if (STAFF.has(kind)) {
    const staff = await staffEligible(db, userId)
    if (!staff) return { status: 'skipped', lastError: 'staff_inactive' }
    if (!staff.tg) return { status: 'skipped', lastError: 'no_telegram' }
    template.miniAppUrl = base ? `${base}/root/support/${t.id}` : undefined
    try {
      await notifierService.sendToChat(
        String(staff.tg),
        renderMessage(kind as NotificationType, template),
      )
    } catch (e) {
      if (e instanceof DeliveryError && e.kind === 'blocked') {
        await db.update(users).set({ botBlockedAt: now() }).where(eq(users.id, userId))
        return { status: 'skipped', lastError: 'bot_blocked' }
      }
      throw e
    }
    return { status: 'done', lastError: null }
  }

  const type = kind as SupportAuthorType
  const [author] = t.authorUserId
    ? await db
        .select({
          isActive: users.isActive,
          tg: users.telegramUserId,
          email: users.email,
          blockedAt: users.botBlockedAt,
        })
        .from(users)
        .where(eq(users.id, t.authorUserId))
    : []
  // отключённому автору ничего не доставляется (бот, письмо); «не доставлено» не ставится
  if (author && !author.isActive) return { status: 'skipped', lastError: 'author_inactive' }
  let blocked = false
  if (author?.tg) {
    template.miniAppUrl = base ? `${base}/m/support/${t.id}` : undefined
    try {
      await notifierService.sendToChat(String(author.tg), renderMessage(type, template))
      if (author.blockedAt)
        await db.update(users).set({ botBlockedAt: null }).where(eq(users.id, t.authorUserId!))
      await markDelivered(db, params, 'sent')
      return { status: 'done', lastError: null }
    } catch (e) {
      if (!(e instanceof DeliveryError && e.kind === 'blocked')) throw e
      blocked = true
      await db.update(users).set({ botBlockedAt: now() }).where(eq(users.id, t.authorUserId!))
    }
  }
  const to = author ? author.email : t.authorEmail
  const reason: SupportUndeliveredReason = blocked ? 'bot_blocked' : 'no_channel'
  if (to && emailSender && base) {
    if (emailUnsafeInProduction()) {
      // письмо не отправляется и не логируется, ссылка не выпускается; причина — в журнале задач
      await markSupportUndelivered(db, params, reason, now())
      return { status: 'skipped', lastError: 'email_unavailable_in_production' }
    }
    const { token, tokenHash } = await issueLink(db, t.id, now())
    try {
      await emailSender({
        to,
        ...renderEmail(type, number, t.topic, replyText, `${base}/support/t/${token}`),
      })
    } catch (e) {
      // письмо не ушло: ссылка не должна остаться живой; повтор выпустит новую
      await db
        .update(supportTicketLinks)
        .set({ revokedAt: now() })
        .where(eq(supportTicketLinks.tokenHash, tokenHash))
      throw e
    }
    await markDelivered(db, params, 'emailed')
    return { status: 'done', lastError: null }
  }
  await markSupportUndelivered(db, params, reason, now())
  return { status: 'skipped', lastError: reason }
}

/** Исчерпаны повторы: для уведомления автору — «не доставлено» с причиной `failed`. */
export async function supportJobFailed(
  db: DbOrTx,
  kind: string,
  params: SupportJobParams,
  now: Date,
): Promise<void> {
  if (AUTHOR.has(kind)) await markSupportUndelivered(db, params, 'failed', now)
}
