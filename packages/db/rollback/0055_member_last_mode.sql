-- Откат 0055 (30.1.3, M-25): снимает последний режим Mini App с членства. Теряется только
-- запомненный режим: при следующем входе откроется рабочий режим роли, права не меняются. Отказа
-- нет. Прежнее приложение столбец не читает: откат приложения откат схемы не требует.
ALTER TABLE "organization_members" DROP CONSTRAINT IF EXISTS "organization_members_last_mode_chk";
ALTER TABLE "organization_members" DROP COLUMN IF EXISTS "last_mode";
