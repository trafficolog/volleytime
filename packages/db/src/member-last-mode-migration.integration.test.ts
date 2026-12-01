import { randomBytes } from 'node:crypto'

import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runMigrations } from './migrate'
import { rollbackMemberLastMode, rollbackSupportDelivery } from './migration-test-helpers'
import { rollbackLastMigration } from './rollback'

const TAG = '0055_member_last_mode'
const PREVIOUS = '0054_support_delivery'
const BASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? ''

/**
 * Task 30.1.3 (M-25): последний режим Mini App на членстве (`last_mode`). Миграция аддитивна:
 * nullable-столбец и CHECK, который прежние строки выполняют; прежний runtime столбец не читает.
 * Откат теряет только запомненный режим (первый вход снова откроет рабочий режим роли).
 */
describe('migration 0055 member last mode (integration)', { timeout: 90_000 }, () => {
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
        WHERE table_schema = 'public' AND table_name = 'organization_members'
          AND column_name = 'last_mode') AS ok`
    return row!.ok
  }

  async function memberFixture(sql: postgres.Sql, slug: string) {
    const [u] = await sql<{ id: number }[]>`
      INSERT INTO users (email) VALUES (${`${slug}@example.com`}) RETURNING id`
    const [o] = await sql<{ id: number }[]>`
      INSERT INTO organizations (name, slug, owner_user_id) VALUES (${slug}, ${slug}, ${u!.id})
      RETURNING id`
    const [m] = await sql<{ id: number }[]>`
      INSERT INTO organization_members (organization_id, user_id, role, status)
      VALUES (${o!.id}, ${u!.id}, 'organizer', 'active') RETURNING id`
    return m!.id
  }

  beforeAll(() => {
    expect(BASE_URL).not.toBe('')
  })

  afterAll(async () => {
    for (const name of created) await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    await admin.end()
  })

  it('applies, rolls back and re-applies; the chain rolls back through 0054', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackMemberLastMode(url)).toBe(TAG)
      expect(await applied(sql)).toBe(false)
      await runMigrations(url)
      expect(await applied(sql)).toBe(true)
      expect(await rollbackMemberLastMode(url)).toBe(TAG)
      expect(await rollbackLastMigration(url)).toBe(PREVIOUS)
      await runMigrations(url)
      // помощник старой миграции сначала снимает 0055
      expect(await rollbackSupportDelivery(url)).toBe(PREVIOUS)
      expect(await applied(sql)).toBe(false)
    } finally {
      await sql.end()
    }
  })

  it('keeps existing members without a mode; CHECK allows only known modes', async () => {
    const { url, sql } = await scratchDb()
    try {
      await runMigrations(url)
      await rollbackMemberLastMode(url)
      const memberId = await memberFixture(sql, 'lm-keep')
      await runMigrations(url)
      const [m] = await sql<{ mode: string | null }[]>`
        SELECT last_mode AS mode FROM organization_members WHERE id = ${memberId}`
      expect(m!.mode).toBeNull()
      await expect(
        sql`UPDATE organization_members SET last_mode = 'admin' WHERE id = ${memberId}`,
      ).rejects.toThrow(/organization_members_last_mode_chk/)
      await sql`UPDATE organization_members SET last_mode = 'manage' WHERE id = ${memberId}`
      // откат снимает только запомненный режим, членство остаётся
      expect(await rollbackMemberLastMode(url)).toBe(TAG)
      const [n] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM organization_members`
      expect(n!.n).toBe(1)
    } finally {
      await sql.end()
    }
  })
})
