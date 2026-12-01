import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core'

import { users } from './users'

/** Статусы статьи базы знаний (29.4.1, H-01). Значения enum не удаляются (правило 6 ADR v3). */
export const kbArticleStatusEnum = pgEnum('kb_article_status', ['draft', 'published', 'archived'])

/** Раздел базы знаний (29.4.1): адрес раздела не меняется после создания. */
export const kbSections = pgTable(
  'kb_sections',
  {
    id: serial('id').primaryKey(),
    slug: varchar('slug', { length: 120 }).notNull(),
    title: varchar('title', { length: 120 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('kb_sections_slug_unique').on(t.slug),
    check('kb_sections_slug_chk', sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
  ],
)

/**
 * Статья базы знаний (29.4.1, H-01): один раздел, одна или несколько ролей читателя, текст в
 * Markdown. `version` — оптимистичная блокировка редактора и номер последней версии
 * (`kb_article_versions`). `preview_token` — ссылка предпросмотра черновика. Темы обращений —
 * для подсказок H-04. Прежние адреса — `kb_article_redirects` (301).
 */
export const kbArticles = pgTable(
  'kb_articles',
  {
    id: serial('id').primaryKey(),
    slug: varchar('slug', { length: 120 }).notNull(),
    sectionId: integer('section_id')
      .notNull()
      .references(() => kbSections.id, { onDelete: 'restrict' }),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body').notNull(),
    roles: text('roles').array().notNull(),
    supportTopics: text('support_topics')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: kbArticleStatusEnum('status').notNull().default('draft'),
    readingMinutes: integer('reading_minutes').notNull(),
    previewToken: varchar('preview_token', { length: 64 }).notNull(),
    version: integer('version').notNull().default(1),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('kb_articles_slug_unique').on(t.slug),
    uniqueIndex('kb_articles_preview_token_unique').on(t.previewToken),
    index('kb_articles_section_status_idx').on(t.sectionId, t.status),
    check('kb_articles_slug_chk', sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check(
      'kb_articles_roles_chk',
      sql`cardinality(${t.roles}) >= 1 AND ${t.roles} <@ ARRAY['player', 'coach', 'organizer']::text[]`,
    ),
    check('kb_articles_reading_chk', sql`${t.readingMinutes} >= 1`),
    check('kb_articles_version_chk', sql`${t.version} >= 1`),
  ],
)

/**
 * Прежний адрес статьи (29.4.1): смена slug оставляет строку, сайт помощи отвечает 301 на текущий
 * адрес. Адрес не может быть одновременно текущим у другой статьи — проверяет сервис под lock'ом.
 */
export const kbArticleRedirects = pgTable(
  'kb_article_redirects',
  {
    slug: varchar('slug', { length: 120 }).primaryKey(),
    articleId: integer('article_id')
      .notNull()
      .references(() => kbArticles.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('kb_article_redirects_article_idx').on(t.articleId)],
)

/** Версия статьи (29.4.1): снимок после создания и каждого изменения, кто и когда. */
export const kbArticleVersions = pgTable(
  'kb_article_versions',
  {
    id: serial('id').primaryKey(),
    articleId: integer('article_id')
      .notNull()
      .references(() => kbArticles.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    slug: varchar('slug', { length: 120 }).notNull(),
    sectionId: integer('section_id').notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body').notNull(),
    roles: text('roles').array().notNull(),
    supportTopics: text('support_topics').array().notNull(),
    status: kbArticleStatusEnum('status').notNull(),
    editedBy: integer('edited_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('kb_article_versions_article_version_unique').on(t.articleId, t.version)],
)

export type KbSectionRow = typeof kbSections.$inferSelect
export type KbArticleRow = typeof kbArticles.$inferSelect
