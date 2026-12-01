import { sql } from 'drizzle-orm'

import { db } from './client'
import { platformStaff } from './schema'

/**
 * Очищает все пользовательские таблицы (для изоляции интеграционных тестов).
 * CASCADE удалит связанные записи (accounts, sessions).
 * Только для тестов: импортировать из `@volley-time/db/test-utils` (Task 3.9.9).
 */
export async function truncateAll(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('truncateAll is test-only and forbidden in production')
  }
  await db.execute(sql`TRUNCATE TABLE users RESTART IDENTITY CASCADE`)
}

/**
 * Удаляет всех пользователей вместе со склейками (30.4.4): FK `user_merges` → `users` — RESTRICT
 * (решение владельца 2026-12-01), поэтому `DELETE FROM users` при склейках отклоняется. Только для
 * тестов.
 */
export async function deleteUsersAndMerges(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('deleteUsersAndMerges is test-only and forbidden in production')
  }
  await db.execute(sql`DELETE FROM user_merges`)
  await db.execute(sql`DELETE FROM users`)
}

/**
 * Удаляет все строки настроек платформы и их записи аудита (22.3.1): `truncateAll` и `DELETE FROM
 * users` их не трогают, а оставшийся лимит повлиял бы на соседние тесты. Только для тестов.
 */
export async function resetPlatformSettings(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetPlatformSettings is test-only and forbidden in production')
  }
  await db.execute(sql`DELETE FROM platform_settings`)
  await db.execute(sql`DELETE FROM audit_log WHERE entity_type = 'platform_setting'`)
}

/**
 * Возвращает каталог пакетов баланса событий к сиду миграции 0041 (22.2.1): тесты, меняющие каталог,
 * вызывают это в `beforeEach`. Заявки на пакеты и записи аудита каталога очищаются (иначе пакеты не
 * убрать), поэтому вызывать нужно после очистки групп и пользователей. Только для тестов.
 */
export async function resetEventBalancePackages(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('resetEventBalancePackages is test-only and forbidden in production')
  }
  await db.execute(sql`DELETE FROM event_balance_purchase_requests`)
  await db.execute(sql`DELETE FROM audit_log WHERE entity_type = 'event_balance_package'`)
  await db.execute(
    sql`DELETE FROM event_balance_packages WHERE code NOT IN ('events_10', 'events_30', 'events_100')`,
  )
  await db.execute(sql`
    UPDATE event_balance_packages p SET
      units = s.units, amount = s.amount, currency = 'BYN', badge = s.badge, visible = true,
      archived_at = NULL, sort_order = s.sort_order, version = 1, updated_at = now()
    FROM (VALUES
      ('events_10', 10, 5000, NULL::text, 10),
      ('events_30', 30, 12000, 'popular', 20),
      ('events_100', 100, 35000, 'discount', 30)
    ) AS s(code, units, amount, badge, sort_order)
    WHERE p.code = s.code`)
}

/**
 * Сделать пользователя членом команды платформы (29.3.1, R-15) — замена прежнего
 * `isRootAdmin: true` в фикстурах. Роль по умолчанию — `owner` (как у root после миграции 0048).
 * Только для тестов.
 */
export async function grantPlatformRole(
  userId: number,
  role: (typeof platformStaff.$inferInsert)['role'] = 'owner',
): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('grantPlatformRole is test-only and forbidden in production')
  }
  await db
    .insert(platformStaff)
    .values({ userId, role })
    .onConflictDoUpdate({ target: platformStaff.userId, set: { role } })
}
