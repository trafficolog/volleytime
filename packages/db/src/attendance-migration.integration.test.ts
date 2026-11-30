import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackAttendance } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0051_attendance'
const PREVIOUS = '0050_series_auto_booking'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 30.2.1 (P-19): посещаемость по местам. Миграция аддитивна (прежний runtime столбцы и типы
 * не читает): отметки по местам NULL, автоматический no-show у существующих групп — с момента
 * миграции (история не переписывается); откат отказывает, пока есть отметки или выключенный no-show.
 */
describe('migration 0051 attendance (integration)', { timeout: 90_000 }, () => {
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
        WHERE table_name = 'bookings' AND column_name = 'attendance_seats') AS ok`
    return row!.ok
  }

  async function bookingFixture(sql: postgres.Sql, slug: string) {
    const [u] = await sql<{ id: number }[]>`
      INSERT INTO users (email) VALUES (${`${slug}@example.com`}) RETURNING id`
    const [o] = await sql<{ id: number }[]>`
      INSERT INTO organizations (slug, name, owner_user_id) VALUES (${slug}, ${slug}, ${u!.id})
      RETURNING id`
    const [ev] = await sql<{ id: number }[]>`
      INSERT INTO events (organization_id, title, starts_at, ends_at, capacity, created_by_user_id)
      VALUES (${o!.id}, 'Игра', now() - interval '2 hours', now() - interval '1 hour', 10, ${u!.id})
      RETURNING id`
    const [b] = await sql<{ id: number }[]>`
      INSERT INTO bookings (event_id, user_id, organization_id, status, method, seats)
      VALUES (${ev!.id}, ${u!.id}, ${o!.id}, 'confirmed', 'cash', 2) RETURNING id`
    return { userId: u!.id, orgId: o!.id, bookingId: b!.id }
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
      expect(await rollbackAttendance(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackAttendance(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
    } finally {
      await sql.end()
    }
  })

  it('keeps existing rows: marks empty, auto no-show on since the migration', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      await rollbackAttendance(url)
      // данные прежнего релиза: группа и отмеченная по-старому запись
      const f = await bookingFixture(sql, 'att-old')
      await sql`UPDATE bookings SET status = 'no_show' WHERE id = ${f.bookingId}`
      const before = new Date()
      await runMigrations(url)
      const [org] = await sql<{ since: Date | null }[]>`
        SELECT auto_no_show_since AS since FROM organizations WHERE id = ${f.orgId}`
      expect(org!.since).not.toBeNull()
      expect(org!.since!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 5_000)
      const [b] = await sql<{ status: string; seats: string | null; source: string | null }[]>`
        SELECT status, attendance_seats::text AS seats, attendance_source AS source
        FROM bookings WHERE id = ${f.bookingId}`
      expect(b).toEqual({ status: 'no_show', seats: null, source: null })
    } finally {
      await sql.end()
    }
  })

  it('stores per-seat marks, rejects an empty array and unknown marks', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const f = await bookingFixture(sql, 'att-a')
      await expect(
        sql`UPDATE bookings SET attendance_seats = '{}' WHERE id = ${f.bookingId}`,
      ).rejects.toThrow(/bookings_attendance_seats_chk/)
      await expect(
        sql`UPDATE bookings SET attendance_seats = '{came}' WHERE id = ${f.bookingId}`,
      ).rejects.toThrow(/attendance_mark/)
      await sql`UPDATE bookings SET status = 'attended', attendance_seats = '{late,no_show}',
        attendance_source = 'manual', attendance_marked_by_user_id = ${f.userId},
        attendance_marked_at = now() WHERE id = ${f.bookingId}`
      const [b] = await sql<{ seats: string }[]>`
        SELECT attendance_seats::text AS seats FROM bookings WHERE id = ${f.bookingId}`
      expect(b!.seats).toBe('{late,no_show}')
    } finally {
      await sql.end()
    }
  })

  it('refuses rollback while marks or a disabled auto no-show exist', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const f = await bookingFixture(sql, 'att-r')
      await sql`UPDATE bookings SET status = 'attended', attendance_seats = '{attended,late}',
        attendance_source = 'manual' WHERE id = ${f.bookingId}`
      // 29.1.1: поверх 0051 лежит 0052 — помощник снимает её первой
      await expect(rollbackAttendance(url)).rejects.toThrow(/rollback 0051 refused/)
      await sql`UPDATE bookings SET attendance_seats = NULL, attendance_source = NULL`
      await sql`UPDATE organizations SET auto_no_show_since = NULL WHERE id = ${f.orgId}`
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0051 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`UPDATE organizations SET auto_no_show_since = now()`
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      const [b] = await sql<{ status: string }[]>`
        SELECT status FROM bookings WHERE id = ${f.bookingId}`
      expect(b!.status).toBe('attended')
    } finally {
      await sql.end()
    }
  })
})
