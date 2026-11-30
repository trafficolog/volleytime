import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackSupportDelivery } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0054_support_delivery'
const PREVIOUS = '0053_payment_claims'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 29.1.2 (P-23): статус доставки сообщений поддержки, отметка «не доставлено» у обращения и
 * одноразовые ссылки из письма. Миграция аддитивна; откат отказывает, пока есть отметки
 * «не доставлено» (иначе R-12 молча потерял бы их).
 */
describe('migration 0054 support delivery (integration)', { timeout: 90_000 }, () => {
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
      SELECT to_regclass('public.support_ticket_links') IS NOT NULL AS ok`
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
      VALUES (${t!.id}, 'support', ${u!.id}, 'Ответ') RETURNING id`
    return { userId: u!.id, ticketId: t!.id, messageId: m!.id }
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
      expect(await rollbackSupportDelivery(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackSupportDelivery(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
    } finally {
      await sql.end()
    }
  })

  it('keeps existing tickets delivered; CHECK keeps the reason with the mark; links are unique', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      await rollbackSupportDelivery(url)
      const f = await ticketFixture(sql, 'sd-keep')
      await runMigrations(url)
      const [t] = await sql<{ at: Date | null; reason: string | null }[]>`
        SELECT undelivered_at AS at, undelivered_reason AS reason FROM support_tickets
        WHERE id = ${f.ticketId}`
      expect(t).toEqual({ at: null, reason: null })
      const [m] = await sql<{ status: string | null }[]>`
        SELECT delivery_status AS status FROM support_ticket_messages WHERE id = ${f.messageId}`
      expect(m!.status).toBeNull()
      await expect(
        sql`UPDATE support_tickets SET undelivered_at = now() WHERE id = ${f.ticketId}`,
      ).rejects.toThrow(/support_tickets_undelivered_chk/)
      await expect(
        sql`UPDATE support_tickets SET undelivered_at = now(), undelivered_reason = 'other'
          WHERE id = ${f.ticketId}`,
      ).rejects.toThrow(/support_tickets_undelivered_chk/)
      await sql`UPDATE support_tickets SET undelivered_at = now(), undelivered_reason = 'no_channel'
        WHERE id = ${f.ticketId}`
      const hash = 'a'.repeat(64)
      await sql`INSERT INTO support_ticket_links (ticket_id, token_hash, expires_at)
        VALUES (${f.ticketId}, ${hash}, now() + interval '30 days')`
      await expect(
        sql`INSERT INTO support_ticket_links (ticket_id, token_hash, expires_at)
          VALUES (${f.ticketId}, ${hash}, now() + interval '30 days')`,
      ).rejects.toThrow(/support_ticket_links_token_hash_uq/)
      // удаление обращения удаляет его ссылки
      await sql`DELETE FROM support_tickets WHERE id = ${f.ticketId}`
      const [left] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM support_ticket_links`
      expect(left!.n).toBe(0)
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while undelivered marks exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const f = await ticketFixture(sql, 'sd-r')
      await sql`UPDATE support_tickets SET undelivered_at = now(), undelivered_reason = 'bot_blocked'
        WHERE id = ${f.ticketId}`
      await expect(rollbackSupportDelivery(url)).rejects.toThrow(/rollback 0054 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`UPDATE support_tickets SET undelivered_at = NULL, undelivered_reason = NULL`
      expect(await rollbackSupportDelivery(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      const [t] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM support_tickets`
      expect(t!.n).toBe(1)
    } finally {
      await sql.end()
    }
  })
})
