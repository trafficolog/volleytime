import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'

import { eventJoinModeEnum, eventPriceModeEnum } from './event-enums'
import { playerLevelEnum } from './level-enums'
import { users } from './users'

export const orgStatusEnum = pgEnum('organization_status', ['active', 'suspended', 'archived'])
export const memberStatusDefaultEnum = pgEnum('member_status_default', ['active', 'pending'])

export const organizations = pgTable(
  'organizations',
  {
    id: serial('id').primaryKey(),
    slug: varchar('slug', { length: 64 }).notNull().unique(),
    name: text('name').notNull(),
    description: text('description'),
    city: text('city'),
    sportType: varchar('sport_type', { length: 32 }).notNull().default('volleyball'),
    ownerUserId: integer('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: orgStatusEnum('status').notNull().default('active'),
    defaultMemberStatus: memberStatusDefaultEnum('default_member_status')
      .notNull()
      .default('active'),
    defaultCurrency: varchar('default_currency', { length: 8 }).notNull().default('BYN'),
    defaultTimezone: varchar('default_timezone', { length: 64 }).notNull().default('Europe/Minsk'),
    publicPageEnabled: boolean('public_page_enabled').notNull().default(false),
    subscriptionsEnabled: boolean('subscriptions_enabled').notNull().default(true),
    // Настройки группы v3 (19.2.2): значения по умолчанию для новых событий
    maxSeatsPerBooking: smallint('max_seats_per_booking').notNull().default(3),
    defaultPriceMode: eventPriceModeEnum('default_price_mode').notNull().default('fixed'),
    defaultJoinMode: eventJoinModeEnum('default_join_mode').notNull().default('open'),
    // политика отмены (D-02): событие копирует значения при создании
    cancellationAllowed: boolean('cancellation_allowed').notNull().default(true),
    // NULL = до начала; 6 — прежний дефолт формы события (R0.7, решение оркестратора)
    cancellationDeadlineHours: integer('cancellation_deadline_hours').default(6),
    // автоматический no-show (30.2.1): события, начавшиеся с этого момента; NULL — выключен
    autoNoShowSince: timestamp('auto_no_show_since', { withTimezone: true }).defaultNow(),
    seoIndex: boolean('seo_index').notNull().default(false),
    district: text('district'),
    // уровни группы (несколько, 19.2.3); пустой массив — не указаны
    levels: playerLevelEnum('levels')
      .array()
      .notNull()
      .default(sql`'{}'`),
    // короткая ссылка группы `volleytime.by/<имя>` (21.2.16); NULL — не задана. Отдельная колонка,
    // не `slug`. Хранится строчными (CHECK), поэтому уникальность регистронезависима
    shortLink: varchar('short_link', { length: 32 }),
    // версия и признак логотипа (21.2.16): NULL — логотипа нет; байты — в organization_logos
    logoUpdatedAt: timestamp('logo_updated_at', { withTimezone: true }),
    // мягкое удаление группы (21.2.17, D-15): NULL — не удалена. Удалённая группа скрыта, запись,
    // оплата и фоновые задачи по ней заблокированы, деньги не меняются; `status` не трогается, поэтому
    // восстановление в окне (до `restore_until`) возвращает группу в прежнее состояние
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    restoreUntil: timestamp('restore_until', { withTimezone: true }),
    // безлимит событий до даты (22.3.1, ADR-22-3-1): ИСКЛЮЧАЮЩАЯ граница — начало дня после
    // последнего дня безлимита по Минску; активен, пока `> now()`. NULL — безлимита нет
    eventBalanceUnlimitedUntil: timestamp('event_balance_unlimited_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('organizations_owner_idx').on(t.ownerUserId),
    index('organizations_status_idx').on(t.status),
    uniqueIndex('organizations_short_link_uniq').on(t.shortLink),
    check(
      'organizations_short_link_format',
      sql`${t.shortLink} IS NULL OR (${t.shortLink} ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$' AND ${t.shortLink} !~ '--')`,
    ),
    check(
      'organizations_deleted_restore_chk',
      sql`(${t.deletedAt} IS NULL) = (${t.restoreUntil} IS NULL) AND (${t.restoreUntil} IS NULL OR ${t.restoreUntil} > ${t.deletedAt})`,
    ),
    check(
      'organizations_max_seats_range',
      sql`${t.maxSeatsPerBooking} >= 1 AND ${t.maxSeatsPerBooking} <= 10`,
    ),
    check(
      'organizations_cancellation_deadline_non_negative',
      sql`${t.cancellationDeadlineHours} IS NULL OR ${t.cancellationDeadlineHours} >= 0`,
    ),
  ],
)

export type Organization = typeof organizations.$inferSelect
export type NewOrganization = typeof organizations.$inferInsert
