import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackSeriesAutoBooking } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0050_series_auto_booking'
const PREVIOUS = '0049_group_page_addresses'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 30.3.2 (M-30): автозапись на серию. Миграция аддитивна (прежний runtime таблицы и столбец не
 * читает), без бэкфилла: лимит NULL — автозапись выключена; одна подписка игрока на серию; строки
 * уходят вместе с серией и событием; откат отказывает, пока есть подписки или лимит.
 */
describe('migration 0050 series auto booking (integration)', { timeout: 90_000 }, () => {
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
      SELECT to_regclass('public.series_auto_bookings') IS NOT NULL AS ok`
    return row!.ok
  }

  async function seriesFixture(sql: postgres.Sql, slug: string) {
    const [u] = await sql<{ id: number }[]>`
      INSERT INTO users (email) VALUES (${`${slug}@example.com`}) RETURNING id`
    const [o] = await sql<{ id: number }[]>`
      INSERT INTO organizations (slug, name, owner_user_id) VALUES (${slug}, ${slug}, ${u!.id})
      RETURNING id`
    const [s] = await sql<{ id: number; auto_booking_limit: number | null }[]>`
      INSERT INTO event_series (organization_id, created_by_user_id, rule, template, timezone)
      VALUES (${o!.id}, ${u!.id}, '{}'::jsonb, '{}'::jsonb, 'Europe/Minsk')
      RETURNING id, auto_booking_limit`
    return { userId: u!.id, orgId: o!.id, seriesId: s!.id, limit: s!.auto_booking_limit }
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
      expect(await rollbackSeriesAutoBooking(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackSeriesAutoBooking(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
    } finally {
      await sql.end()
    }
  })

  it('defaults the limit to off, one subscription per player, checks limit and state', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const f = await seriesFixture(sql, 'sab-a')
      expect(f.limit).toBeNull()
      await expect(
        sql`UPDATE event_series SET auto_booking_limit = 0 WHERE id = ${f.seriesId}`,
      ).rejects.toThrow(/event_series_auto_booking_limit_chk/)
      await sql`UPDATE event_series SET auto_booking_limit = 8 WHERE id = ${f.seriesId}`
      const [sub] = await sql<{ id: number }[]>`
        INSERT INTO series_auto_bookings (organization_id, series_id, user_id, method)
        VALUES (${f.orgId}, ${f.seriesId}, ${f.userId}, 'cash') RETURNING id`
      await expect(
        sql`INSERT INTO series_auto_bookings (organization_id, series_id, user_id, method)
          VALUES (${f.orgId}, ${f.seriesId}, ${f.userId}, 'free')`,
      ).rejects.toThrow(/series_auto_bookings_series_user_uniq/)
      const [ev] = await sql<{ id: number }[]>`
        INSERT INTO events (organization_id, title, starts_at, ends_at, capacity, created_by_user_id)
        VALUES (${f.orgId}, 'Игра', now() + interval '2 days', now() + interval '2 days 2 hours',
          10, ${f.userId}) RETURNING id`
      await expect(
        sql`INSERT INTO series_auto_booking_dates (auto_booking_id, event_id, state)
          VALUES (${sub!.id}, ${ev!.id}, 'maybe')`,
      ).rejects.toThrow(/series_auto_booking_dates_state_chk/)
      await sql`INSERT INTO series_auto_booking_dates (auto_booking_id, event_id, state)
        VALUES (${sub!.id}, ${ev!.id}, 'skipped')`
      // строки уходят вместе с событием и с серией
      await sql`DELETE FROM events WHERE id = ${ev!.id}`
      expect(await sql`SELECT 1 FROM series_auto_booking_dates`).toHaveLength(0)
      await sql`DELETE FROM event_series WHERE id = ${f.seriesId}`
      expect(await sql`SELECT 1 FROM series_auto_bookings`).toHaveLength(0)
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while subscriptions or a limit exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const f = await seriesFixture(sql, 'sab-r')
      await sql`INSERT INTO series_auto_bookings (organization_id, series_id, user_id, method)
        VALUES (${f.orgId}, ${f.seriesId}, ${f.userId}, 'cash')`
      // 30.2.1: поверх 0050 лежит 0051 — помощник снимает её первой
      await expect(rollbackSeriesAutoBooking(url)).rejects.toThrow(/rollback 0050 refused/)
      await sql`DELETE FROM series_auto_bookings`
      await sql`UPDATE event_series SET auto_booking_limit = 4 WHERE id = ${f.seriesId}`
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0050 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`UPDATE event_series SET auto_booking_limit = NULL`
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })
})
