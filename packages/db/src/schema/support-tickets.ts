import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgEnum,
  pgSequence,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'

import { organizations } from './organizations'
import { users } from './users'

/** Статусы обращения (29.1.1, P-22): новое → в работе → есть ответ → решено. */
export const supportTicketStatusEnum = pgEnum('support_ticket_status', [
  'new',
  'in_progress',
  'answered',
  'solved',
])
export const supportTicketChannelEnum = pgEnum('support_ticket_channel', [
  'mini_app',
  'cabinet',
  'bot',
  'help_site',
])
export const supportMessageKindEnum = pgEnum('support_message_kind', [
  'user',
  'support',
  'internal',
  'system',
])

/**
 * Итог доставки сообщения поддержки пользователю (29.1.2, P-23): ждёт, в бот, письмом, не доставлено.
 * Значения enum не удаляются (правило 6 ADR v3).
 */
export const supportDeliveryStatusEnum = pgEnum('support_delivery_status', [
  'pending',
  'sent',
  'emailed',
  'undelivered',
])

/** Номер обращения `S-NNNN` — отдельная последовательность, не id строки. */
export const supportTicketNumberSeq = pgSequence('support_ticket_number_seq', { startWith: 1 })

/**
 * Обращение в поддержку (29.1.1, P-22). Автор — вошедший пользователь; `author_email` /
 * `author_name` — задел для автора без входа (H-03, 29.1.2; решение владельца 2026-11-30).
 * Срок первого ответа считается при создании и хранится (`first_response_due_at`).
 */
export const supportTickets = pgTable(
  'support_tickets',
  {
    id: serial('id').primaryKey(),
    number: integer('number')
      .notNull()
      .default(sql`nextval('support_ticket_number_seq')`),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorEmail: varchar('author_email', { length: 254 }),
    authorName: varchar('author_name', { length: 120 }),
    authorRole: varchar('author_role', { length: 16 }).notNull(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    topic: varchar('topic', { length: 120 }).notNull(),
    channel: supportTicketChannelEnum('channel').notNull(),
    status: supportTicketStatusEnum('status').notNull().default('new'),
    assigneeUserId: integer('assignee_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Ключ повторной отправки формы: тот же ключ автора возвращает уже созданное обращение. */
    clientKey: varchar('client_key', { length: 64 }),
    firstResponseDueAt: timestamp('first_response_due_at', { withTimezone: true }).notNull(),
    firstRespondedAt: timestamp('first_responded_at', { withTimezone: true }),
    /** Последний переход в «есть ответ»: от него считается автозакрытие. */
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    autocloseWarnedAt: timestamp('autoclose_warned_at', { withTimezone: true }),
    solvedAt: timestamp('solved_at', { withTimezone: true }),
    /**
     * «Не доставлено» (29.1.2, R-12): последнее уведомление автору не дошло ни в бот, ни письмом.
     * Причина — `no_channel` (нет Telegram и email), `bot_blocked` (бот заблокирован, email нет),
     * `failed` (исчерпаны повторы). Успешная доставка снимает отметку.
     */
    undeliveredAt: timestamp('undelivered_at', { withTimezone: true }),
    undeliveredReason: varchar('undelivered_reason', { length: 32 }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('support_tickets_number_uq').on(t.number),
    uniqueIndex('support_tickets_author_client_key_uq').on(t.authorUserId, t.clientKey),
    index('support_tickets_author_idx').on(t.authorUserId, t.createdAt),
    index('support_tickets_org_idx').on(t.organizationId, t.createdAt),
    index('support_tickets_queue_idx').on(t.status, t.firstResponseDueAt),
    check(
      'support_tickets_author_role_chk',
      sql`${t.authorRole} IN ('owner', 'organizer', 'coach', 'player', 'visitor')`,
    ),
    check('support_tickets_number_chk', sql`${t.number} > 0`),
    index('support_tickets_undelivered_idx')
      .on(t.undeliveredAt)
      .where(sql`${t.undeliveredAt} IS NOT NULL`),
    check(
      'support_tickets_undelivered_chk',
      sql`(${t.undeliveredAt} IS NULL) = (${t.undeliveredReason} IS NULL)
        AND (${t.undeliveredReason} IS NULL OR ${t.undeliveredReason} IN ('no_channel', 'bot_blocked', 'failed'))`,
    ),
  ],
)

/** Сообщение обращения: пользователь, ответ поддержки, внутренняя заметка, системное. */
export const supportTicketMessages = pgTable(
  'support_ticket_messages',
  {
    id: serial('id').primaryKey(),
    ticketId: integer('ticket_id')
      .notNull()
      .references(() => supportTickets.id, { onDelete: 'cascade' }),
    kind: supportMessageKindEnum('kind').notNull(),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    clientKey: varchar('client_key', { length: 64 }),
    /** Доставка ответа поддержки автору (29.1.2); у прочих сообщений — NULL. */
    deliveryStatus: supportDeliveryStatusEnum('delivery_status'),
    deliveryError: varchar('delivery_error', { length: 32 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('support_ticket_messages_ticket_idx').on(t.ticketId, t.id),
    uniqueIndex('support_ticket_messages_client_key_uq').on(t.ticketId, t.clientKey),
    check('support_ticket_messages_body_chk', sql`length(${t.body}) BETWEEN 1 AND 4000`),
  ],
)

/**
 * Одноразовая ссылка на переписку из письма (29.1.2, P-23): хранится только SHA-256 токена. Ссылка
 * действует 30 дней, гасится первым открытием (`used_at`), новая ссылка обращения отзывает прежние
 * неиспользованные (`revoked_at`).
 */
export const supportTicketLinks = pgTable(
  'support_ticket_links',
  {
    id: serial('id').primaryKey(),
    ticketId: integer('ticket_id')
      .notNull()
      .references(() => supportTickets.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('support_ticket_links_token_hash_uq').on(t.tokenHash),
    index('support_ticket_links_ticket_idx').on(t.ticketId),
  ],
)

export type SupportTicketRow = typeof supportTickets.$inferSelect
export type SupportTicketMessageRow = typeof supportTicketMessages.$inferSelect
