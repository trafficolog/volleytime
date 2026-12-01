-- Откат 0056 (30.4.4, R-11): снимает склейку дублей пользователей. Откат допустим, только пока
-- склеек нет: снимок в `user_merges` — единственный способ отменить перенос записей, членств и
-- платежей, а отметка `merged_into_user_id` закрывает вход склеенной записью. Скрытые пары
-- («Разные люди») теряются: они снова появятся в подсказках. Прежнее приложение таблицы и столбцы
-- не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t user_merges -t users`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "user_merges")
      OR EXISTS (SELECT 1 FROM "users" WHERE "merged_into_user_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 0056 refused: user merges exist';
  END IF;
END
$$;
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_merged_chk";
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_merged_into_user_id_users_id_fk";
ALTER TABLE "users" DROP COLUMN IF EXISTS "merged_at";
ALTER TABLE "users" DROP COLUMN IF EXISTS "merged_into_user_id";
DROP TABLE IF EXISTS "user_merges";
DROP TABLE IF EXISTS "user_duplicate_dismissals";
