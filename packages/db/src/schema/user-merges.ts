import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { users } from './users'

/**
 * Склейка дублей пользователей (30.4.4, R-11). Одна строка — одна склейка второй записи
 * (`secondary_user_id`) в основную (`primary_user_id`). `snapshot` — перенесённые id и прежние
 * значения способов входа: отмена в течение 7 дней возвращает ровно их. Строки не удаляются:
 * отменённая склейка остаётся историей (`undone_at`). Активная склейка у второй записи одна.
 */
export const userMerges = pgTable(
  'user_merges',
  {
    id: serial('id').primaryKey(),
    // RESTRICT (решение владельца 2026-12-01): история и снимки склеек сохраняются, пользователя
    // со склейками жёстко удалить нельзя
    primaryUserId: integer('primary_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    secondaryUserId: integer('secondary_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    snapshot: jsonb('snapshot').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneByUserId: integer('undone_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    check('user_merges_distinct_chk', sql`${t.primaryUserId} <> ${t.secondaryUserId}`),
    uniqueIndex('user_merges_active_secondary_uniq')
      .on(t.secondaryUserId)
      .where(sql`${t.undoneAt} IS NULL`),
    index('user_merges_primary_idx').on(t.primaryUserId),
    index('user_merges_created_idx').on(t.createdAt, t.id),
  ],
)

/**
 * «Разные люди» (30.4.4): пара скрыта из подсказок дублей. Пара хранится упорядоченно
 * (`user_a_id < user_b_id`), поэтому одна строка на пару.
 */
export const userDuplicateDismissals = pgTable(
  'user_duplicate_dismissals',
  {
    userAId: integer('user_a_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userBId: integer('user_b_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userAId, t.userBId] }),
    check('user_duplicate_dismissals_order_chk', sql`${t.userAId} < ${t.userBId}`),
  ],
)

export type UserMerge = typeof userMerges.$inferSelect
export type UserDuplicateDismissal = typeof userDuplicateDismissals.$inferSelect
