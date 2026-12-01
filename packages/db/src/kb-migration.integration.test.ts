import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackKbArticles, rollbackSupportAttachments } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0058_kb_articles'
const PREVIOUS = '0057_support_attachments'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 29.4.1 (H-01): база знаний. Миграция аддитивна: enum статуса и таблицы разделов, статей,
 * прежних адресов и версий. Откат отказывает, пока есть разделы или статьи: их пишет команда
 * платформы, восстановить их нечем.
 */
describe('migration 0058 knowledge base (integration)', { timeout: 90_000 }, () => {
  const admin = postgres(BASE_URL, { max: 1 })
  const created: string[] = []

  async function scratchDb(): Promise<{ url: string; sql: postgres.Sql }> {
    const name = `vt_mig_${randomBytes(4).toString('hex')}`
    await admin.unsafe(`CREATE DATABASE ${name}`)
    created.push(name)
    const url = new URL(BASE_URL)
    url.pathname = `/${name}`
    return { url: url.toString(), sql: postgres(url.toString(), { max: 2 }) }
  }

  async function applied(sql: postgres.Sql): Promise<boolean> {
    const [row] = await sql<{ ok: boolean }[]>`
      SELECT to_regclass('public.kb_articles') IS NOT NULL
        AND to_regclass('public.kb_sections') IS NOT NULL
        AND to_regclass('public.kb_article_redirects') IS NOT NULL
        AND to_regclass('public.kb_article_versions') IS NOT NULL
        AND to_regtype('public.kb_article_status') IS NOT NULL AS ok`
    return row!.ok
  }

  const section = async (sql: postgres.Sql, slug: string) =>
    (
      await sql<{ id: number }[]>`
      INSERT INTO kb_sections (slug, title) VALUES (${slug}, 'Раздел') RETURNING id`
    )[0]!.id

  const article = (sql: postgres.Sql, sectionId: number, slug: string, roles: string[]) =>
    sql`INSERT INTO kb_articles (slug, section_id, title, body, roles, reading_minutes, preview_token)
      VALUES (${slug}, ${sectionId}, 'Статья', 'Текст', ${roles}, 1, ${randomBytes(16).toString('hex')})`

  beforeAll(() => {
    expect(BASE_URL).not.toBe('')
  })

  afterAll(async () => {
    for (const name of created) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end()
  })

  it('applies, rolls back and re-applies; the chain rolls back through 0057', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackKbArticles(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
      await runMigrations(url)
      // помощник старой миграции сначала снимает 0058
      expect(await rollbackSupportAttachments(url)).toBe(PREVIOUS)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })

  it('constraints guard slugs, roles and sections', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const s = await section(sql, 'pervye-shagi')
      await expect(section(sql, 'pervye-shagi')).rejects.toThrow(/kb_sections_slug_unique/)
      await expect(section(sql, 'Bad Slug')).rejects.toThrow(/kb_sections_slug_chk/)
      await article(sql, s, 'kak-zapisatsya', ['player', 'coach'])
      await expect(article(sql, s, 'kak-zapisatsya', ['player'])).rejects.toThrow(
        /kb_articles_slug_unique/,
      )
      await expect(article(sql, s, 'kak_zapisatsya', ['player'])).rejects.toThrow(
        /kb_articles_slug_chk/,
      )
      await expect(article(sql, s, 'bez-roli', [])).rejects.toThrow(/kb_articles_roles_chk/)
      await expect(article(sql, s, 'chuzhaya-rol', ['root'])).rejects.toThrow(
        /kb_articles_roles_chk/,
      )
      // раздел со статьями не удаляется
      await expect(sql`DELETE FROM kb_sections WHERE id = ${s}`).rejects.toThrow(/foreign key/)
      const [a] = await sql<{ id: number; status: string; version: number }[]>`
        SELECT id, status, version FROM kb_articles WHERE slug = 'kak-zapisatsya'`
      expect(a).toMatchObject({ status: 'draft', version: 1 })
      await sql`INSERT INTO kb_article_redirects (slug, article_id) VALUES ('staryi', ${a!.id})`
      await sql`INSERT INTO kb_article_versions
        (article_id, version, slug, section_id, title, body, roles, support_topics, status)
        VALUES (${a!.id}, 1, 'kak-zapisatsya', ${s}, 'Статья', 'Текст', ${['player']}, ${[]}, 'draft')`
      await expect(
        sql`INSERT INTO kb_article_versions
          (article_id, version, slug, section_id, title, body, roles, support_topics, status)
          VALUES (${a!.id}, 1, 'x', ${s}, 'Статья', 'Текст', ${['player']}, ${[]}, 'draft')`,
      ).rejects.toThrow(/kb_article_versions_article_version_unique/)
      // удаление статьи удаляет её прежние адреса и версии
      await sql`DELETE FROM kb_articles WHERE id = ${a!.id}`
      const [left] = await sql<{ n: number }[]>`
        SELECT (SELECT count(*) FROM kb_article_redirects)
          + (SELECT count(*) FROM kb_article_versions) AS n`
      expect(Number(left!.n)).toBe(0)
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while sections or articles exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const s = await section(sql, 'igrokam')
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0058 refused/)
      await article(sql, s, 'statya', ['organizer'])
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0058 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`DELETE FROM kb_articles`
      await sql`DELETE FROM kb_sections`
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })
})
