import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackSupportTickets } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0052_support_tickets'
const PREVIOUS = '0051_attendance'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 29.1.1 (P-22): обращения в поддержку. Миграция аддитивна; номер — последовательность, не
 * меняется после создания; откат отказывает, пока есть обращения.
 */
describe('migration 0052 support tickets (integration)', { timeout: 90_000 }, () => {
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

  const applied = async (sql: postgres.Sql) =>
    (await sql<{ a: boolean }[]>`SELECT to_regclass('public.support_tickets') IS NOT NULL AS a`)[0]!
      .a

  async function ticket(sql: postgres.Sql, userId: number) {
    const [t] = await sql<{ id: number; number: number }[]>`
      INSERT INTO support_tickets (author_user_id, author_role, topic, channel, first_response_due_at)
      VALUES (${userId}, 'player', 'Оплата', 'mini_app', now() + interval '4 hours')
      RETURNING id, number`
    return t!
  }

  beforeAll(() => {
    expect(BASE_URL).not.toBe('')
  })

  afterAll(async () => {
    for (const name of created) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end()
  })

  it('applies, rolls back and re-applies on an empty database', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackSupportTickets(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackSupportTickets(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
    } finally {
      await sql.end()
    }
  })

  it('numbers come from a sequence, are unique and immutable', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const [u] = await sql<{ id: number }[]>`
        INSERT INTO users (email) VALUES ('st-a@example.com') RETURNING id`
      const a = await ticket(sql, u!.id)
      const b = await ticket(sql, u!.id)
      expect(b.number).toBe(a.number + 1)
      await expect(
        sql`UPDATE support_tickets SET number = ${a.number + 100} WHERE id = ${a.id}`,
      ).rejects.toThrow(/immutable/)
      await expect(
        sql`INSERT INTO support_tickets (number, author_user_id, author_role, topic, channel,
          first_response_due_at) VALUES (${a.number}, ${u!.id}, 'player', 'x', 'bot', now())`,
      ).rejects.toThrow(/support_tickets_number_uq/)
      await expect(
        sql`INSERT INTO support_tickets (author_user_id, author_role, topic, channel,
          first_response_due_at) VALUES (${u!.id}, 'root', 'x', 'bot', now())`,
      ).rejects.toThrow(/support_tickets_author_role_chk/)
      await expect(
        sql`INSERT INTO support_ticket_messages (ticket_id, kind, body)
          VALUES (${a.id}, 'user', '')`,
      ).rejects.toThrow(/support_ticket_messages_body_chk/)
      // сообщения уходят вместе с обращением, автор-пользователь — нет
      await sql`INSERT INTO support_ticket_messages (ticket_id, kind, author_user_id, body)
        VALUES (${a.id}, 'user', ${u!.id}, 'Привет')`
      await sql`DELETE FROM users WHERE id = ${u!.id}`
      const [row] = await sql<{ author: number | null }[]>`
        SELECT author_user_id AS author FROM support_tickets WHERE id = ${a.id}`
      expect(row!.author).toBeNull()
      await sql`DELETE FROM support_tickets WHERE id = ${a.id}`
      expect(await sql`SELECT 1 FROM support_ticket_messages`).toHaveLength(0)
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while tickets exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const [u] = await sql<{ id: number }[]>`
        INSERT INTO users (email) VALUES ('st-r@example.com') RETURNING id`
      await ticket(sql, u!.id)
      // 30.2.2: поверх 0052 лежит 0053 — помощник снимает её первой
      await expect(rollbackSupportTickets(url)).rejects.toThrow(/rollback 0052 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`DELETE FROM support_tickets`
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })
})
