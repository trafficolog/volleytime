import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import {
  rollbackMemberLastMode,
  rollbackSupportAttachments,
  rollbackUserMerges,
} from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0056_user_merges'
const PREVIOUS = '0055_member_last_mode'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 30.4.4 (R-11): склейка дублей пользователей. Миграция аддитивна: таблицы `user_merges`,
 * `user_duplicate_dismissals` и nullable-столбцы `users.merged_into_user_id`, `users.merged_at`.
 * Откат отказывает, пока есть склейки: снимок — единственный способ их отменить.
 */
describe('migration 0056 user merges (integration)', { timeout: 90_000 }, () => {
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
      SELECT to_regclass('public.user_merges') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users'
            AND column_name = 'merged_into_user_id') AS ok`
    return row!.ok
  }

  async function twoUsers(sql: postgres.Sql, slug: string): Promise<[number, number]> {
    const rows = await sql<{ id: number }[]>`
      INSERT INTO users (email) VALUES (${`${slug}-a@example.com`}), (${`${slug}-b@example.com`})
      RETURNING id`
    return [rows[0]!.id, rows[1]!.id]
  }

  beforeAll(() => {
    expect(BASE_URL).not.toBe('')
  })

  afterAll(async () => {
    for (const name of created) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end()
  })

  it('applies, rolls back and re-applies; the chain rolls back through 0055', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackUserMerges(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackUserMerges(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
      await runMigrations(url)
      // помощник старой миграции сначала снимает 0056
      expect(await rollbackMemberLastMode(url)).toBe(PREVIOUS)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })

  it('keeps existing users unmerged; constraints guard merges and dismissals', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      await rollbackUserMerges(url)
      const [a, b] = await twoUsers(sql, 'um-keep')
      await runMigrations(url)
      const [u] = await sql<{ m: number | null; at: Date | null }[]>`
        SELECT merged_into_user_id AS m, merged_at AS at FROM users WHERE id = ${a}`
      expect(u).toEqual({ m: null, at: null })
      await expect(
        sql`UPDATE users SET merged_into_user_id = id, merged_at = now() WHERE id = ${a}`,
      ).rejects.toThrow(/users_merged_chk/)
      await expect(
        sql`INSERT INTO user_merges (primary_user_id, secondary_user_id, snapshot)
          VALUES (${a}, ${a}, '{}')`,
      ).rejects.toThrow(/user_merges_distinct_chk/)
      await expect(
        sql`INSERT INTO user_duplicate_dismissals (user_a_id, user_b_id) VALUES (${b}, ${a})`,
      ).rejects.toThrow(/user_duplicate_dismissals_order_chk/)
      // одна активная склейка у второй записи
      await sql`INSERT INTO user_merges (primary_user_id, secondary_user_id, snapshot)
        VALUES (${a}, ${b}, '{}')`
      await expect(
        sql`INSERT INTO user_merges (primary_user_id, secondary_user_id, snapshot)
          VALUES (${a}, ${b}, '{}')`,
      ).rejects.toThrow(/user_merges_active_secondary_uniq/)
    } finally {
      await sql.end()
    }
  })

  it('rollback refuses while merges exist and succeeds after they are gone', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      const [a, b] = await twoUsers(sql, 'um-refuse')
      await sql`INSERT INTO user_merges (primary_user_id, secondary_user_id, snapshot)
        VALUES (${a}, ${b}, '{}')`
      await sql`UPDATE users SET merged_into_user_id = ${a}, merged_at = now() WHERE id = ${b}`
      // 29.1.3: новая миграция откатывается первой
      expect(await rollbackSupportAttachments(url)).toBe('0057_support_attachments')
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0056 refused/)
      expect(await applied(sql)).toBe(true)
      await sql`UPDATE users SET merged_into_user_id = NULL, merged_at = NULL`
      await expect(rollbackLastMigration(url)).rejects.toThrow(/rollback 0056 refused/)
      await sql`DELETE FROM user_merges`
      // скрытые пары откат не держат: они снова появятся в подсказках
      await sql`INSERT INTO user_duplicate_dismissals (user_a_id, user_b_id) VALUES (${a}, ${b})`
      expect(await rollbackLastMigration(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      const [n] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users`
      expect(n!.n).toBe(2)
    } finally {
      await sql.end()
    }
  })
})
