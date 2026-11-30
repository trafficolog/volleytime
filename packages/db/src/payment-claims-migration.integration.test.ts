import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackPaymentClaims } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0053_payment_claims'
const PREVIOUS = '0052_support_tickets'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 30.2.2 (P-20): заявление «Я оплатил» на платеже записи. Миграция аддитивна (прежние платежи —
 * без заявления); CHECK держит способ вместе с моментом; откат отказывает, пока есть заявления.
 */
describe('migration 0053 payment claims (integration)', { timeout: 90_000 }, () => {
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
      SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_name = 'payments' AND column_name = 'claimed_at') AS ok`
    return row!.ok
  }

  async function paymentFixture(sql: postgres.Sql, slug: string) {
    const [u] = await sql<{ id: number }[]>`
      INSERT INTO users (email) VALUES (${`${slug}@example.com`}) RETURNING id`
    const [o] = await sql<{ id: number }[]>`
      INSERT INTO organizations (slug, name, owner_user_id) VALUES (${slug}, ${slug}, ${u!.id})
      RETURNING id`
    const [ev] = await sql<{ id: number }[]>`
      INSERT INTO events (organization_id, title, starts_at, ends_at, capacity, created_by_user_id)
      VALUES (${o!.id}, 'Игра', now() + interval '1 day', now() + interval '26 hours', 10, ${u!.id})
      RETURNING id`
    const [b] = await sql<{ id: number }[]>`
      INSERT INTO bookings (event_id, user_id, organization_id, status, method, seats)
      VALUES (${ev!.id}, ${u!.id}, ${o!.id}, 'pending_payment', 'transfer', 1) RETURNING id`
    const [p] = await sql<{ id: number }[]>`
      INSERT INTO payments (organization_id, user_id, booking_id, amount, method)
      VALUES (${o!.id}, ${u!.id}, ${b!.id}, 1500, 'transfer') RETURNING id`
    return { userId: u!.id, bookingId: b!.id, paymentId: p!.id }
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
      expect(await rollbackPaymentClaims(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      // 29.1.2: поверх 0053 лежит 0054 — помощник снимает её первой
      expect(await rollbackPaymentClaims(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
    } finally {
      await sql.end()
    }
  })

  it('keeps existing payments unclaimed; CHECK keeps method with the moment', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      await rollbackPaymentClaims(url)
      const f = await paymentFixture(sql, 'pc-keep')
      await runMigrations(url)
      const [row] = await sql<{ claimed: Date | null; method: string | null }[]>`
        SELECT claimed_at AS claimed, claim_method AS method FROM payments WHERE id = ${f.paymentId}`
      expect(row).toEqual({ claimed: null, method: null })
      await expect(
        sql`UPDATE payments SET claimed_at = now() WHERE id = ${f.paymentId}`,
      ).rejects.toThrow(/payments_claim_chk/)
      await expect(
        sql`UPDATE payments SET claimed_at = now(), claim_method = 'online' WHERE id = ${f.paymentId}`,
      ).rejects.toThrow(/payments_claim_chk/)
      await expect(
        sql`UPDATE payments SET claim_rejected_at = now() WHERE id = ${f.paymentId}`,
      ).rejects.toThrow(/payments_claim_chk/)
      await sql`UPDATE payments SET claimed_at = now(), claim_method = 'cash' WHERE id = ${f.paymentId}`
      // удаление записи оставляет заявление историей (booking_id SET NULL)
      await sql`DELETE FROM bookings WHERE id = ${f.bookingId}`
      const [kept] = await sql<{ booking: number | null; method: string }[]>`
        SELECT booking_id AS booking, claim_method AS method FROM payments WHERE id = ${f.paymentId}`
      expect(kept).toEqual({ booking: null, method: 'cash' })
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while claims exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const f = await paymentFixture(sql, 'pc-r')
      await sql`UPDATE payments SET claimed_at = now(), claim_method = 'transfer',
        claim_rejected_at = now(), claim_rejected_by_user_id = ${f.userId} WHERE id = ${f.paymentId}`
      await expect(rollbackPaymentClaims(url)).rejects.toThrow(/rollback 0053 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`UPDATE payments SET claimed_at = NULL, claim_method = NULL, claim_rejected_at = NULL`
      expect(await rollbackPaymentClaims(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      const [p] = await sql<
        { status: string }[]
      >`SELECT status FROM payments WHERE id = ${f.paymentId}`
      expect(p!.status).toBe('pending')
    } finally {
      await sql.end()
    }
  })
})
