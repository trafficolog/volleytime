import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import {
  rollbackKbArticles,
  rollbackSupportAttachments,
  rollbackUserMerges,
} from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0057_support_attachments'
const PREVIOUS = '0056_user_merges'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 29.1.3 (P-24): вложения и контекст обращения. Миграция аддитивна: таблица
 * `support_attachments` и nullable `support_tickets.context`. Откат отказывает, пока есть вложения
 * или контекст: иначе объекты в бакете потеряли бы связь, а контекст — данные.
 */
describe('migration 0057 support attachments (integration)', { timeout: 90_000 }, () => {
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
      SELECT to_regclass('public.support_attachments') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'support_tickets'
            AND column_name = 'context') AS ok`
    return row!.ok
  }

  async function ticketFixture(sql: postgres.Sql, slug: string) {
    const [u] = await sql<{ id: number }[]>`
      INSERT INTO users (email) VALUES (${`${slug}@example.com`}) RETURNING id`
    const [t] = await sql<{ id: number }[]>`
      INSERT INTO support_tickets (author_user_id, author_role, topic, channel, first_response_due_at)
      VALUES (${u!.id}, 'player', 'Тема', 'mini_app', now() + interval '4 hours') RETURNING id`
    const [m] = await sql<{ id: number }[]>`
      INSERT INTO support_ticket_messages (ticket_id, kind, author_user_id, body)
      VALUES (${t!.id}, 'user', ${u!.id}, 'Текст') RETURNING id`
    return { userId: u!.id, ticketId: t!.id, messageId: m!.id }
  }

  const upload = (sql: postgres.Sql, key: string, userId: number, type: string, size: number) =>
    sql`INSERT INTO support_attachments (object_key, uploader_user_id, content_type, size_bytes)
      VALUES (${key}, ${userId}, ${type}, ${size})`

  beforeAll(() => {
    expect(BASE_URL).not.toBe('')
  })

  afterAll(async () => {
    for (const name of created) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end()
  })

  it('applies, rolls back and re-applies; the chain rolls back through 0056', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackSupportAttachments(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      // 29.4.1: новая миграция откатывается первой
      expect(await rollbackSupportAttachments(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
      await runMigrations(url)
      // помощник старой миграции сначала снимает 0057
      expect(await rollbackUserMerges(url)).toBe(PREVIOUS)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })

  it('keeps existing tickets without context; constraints guard attachments', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      await rollbackSupportAttachments(url)
      const f = await ticketFixture(sql, 'sa-keep')
      await runMigrations(url)
      const [t] = await sql<{ context: unknown }[]>`
        SELECT context FROM support_tickets WHERE id = ${f.ticketId}`
      expect(t!.context).toBeNull()
      await upload(sql, 'support/a', f.userId, 'image/png', 100)
      await expect(upload(sql, 'support/a', f.userId, 'image/png', 100)).rejects.toThrow(
        /support_attachments_object_key_uq/,
      )
      await expect(upload(sql, 'support/b', f.userId, 'application/pdf', 100)).rejects.toThrow(
        /support_attachments_type_chk/,
      )
      for (const size of [0, 10 * 1024 * 1024 + 1])
        await expect(upload(sql, 'support/c', f.userId, 'image/png', size)).rejects.toThrow(
          /support_attachments_size_chk/,
        )
      // привязка — целиком: обращение, сообщение и момент вместе
      await expect(
        sql`INSERT INTO support_attachments
          (object_key, uploader_user_id, content_type, size_bytes, ticket_id)
          VALUES ('support/d', ${f.userId}, 'image/jpeg', 100, ${f.ticketId})`,
      ).rejects.toThrow(/support_attachments_link_chk/)
      await sql`INSERT INTO support_attachments
        (object_key, uploader_user_id, content_type, size_bytes, ticket_id, message_id, attached_at)
        VALUES ('support/e', ${f.userId}, 'image/heic', 100, ${f.ticketId}, ${f.messageId}, now())`
      await sql`UPDATE support_tickets SET context = ${sql.json({ platform: 'telegram' })}
        WHERE id = ${f.ticketId}`
      // удаление обращения удаляет привязанные вложения
      await sql`DELETE FROM support_tickets WHERE id = ${f.ticketId}`
      const [left] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM support_attachments WHERE ticket_id IS NOT NULL`
      expect(left!.n).toBe(0)
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while attachments or context exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      // 29.4.1: новая миграция откатывается первой
      await rollbackKbArticles(url)
      const f = await ticketFixture(sql, 'sa-refuse')
      await upload(sql, 'support/r', f.userId, 'image/png', 100)
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0057 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`DELETE FROM support_attachments`
      await sql`UPDATE support_tickets SET context = ${sql.json({})} WHERE id = ${f.ticketId}`
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0057 refused/)
      await sql`UPDATE support_tickets SET context = NULL`
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })
})
