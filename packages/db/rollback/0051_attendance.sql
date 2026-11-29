-- Откат 0051 (30.2.1, P-19): снимает посещаемость по местам («опоздал»), автора и источник отметки,
-- настройку автоматического no-show. Сводный статус записи (`attended` / `no_show`) остаётся в
-- `bookings.status` и откатом не трогается. Отметки по местам и выключенный владельцем no-show —
-- данные людей; откат допустим, только пока их нет: иначе «опоздал», автор и выбор группы
-- пропали бы молча.
-- Прежнее приложение столбцы и типы не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t bookings -t organizations`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "bookings" WHERE "attendance_seats" IS NOT NULL
      OR "attendance_source" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM "organizations" WHERE "auto_no_show_since" IS NULL) THEN
    RAISE EXCEPTION 'rollback 0051 refused: attendance marks or auto no-show settings exist';
  END IF;
END
$$;
ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS "bookings_attendance_seats_chk";
ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS "bookings_attendance_marked_by_user_id_users_id_fk";
ALTER TABLE "bookings" DROP COLUMN IF EXISTS "attendance_source";
ALTER TABLE "bookings" DROP COLUMN IF EXISTS "attendance_marked_at";
ALTER TABLE "bookings" DROP COLUMN IF EXISTS "attendance_marked_by_user_id";
ALTER TABLE "bookings" DROP COLUMN IF EXISTS "attendance_seats";
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "auto_no_show_since";
DROP TYPE IF EXISTS "attendance_source";
DROP TYPE IF EXISTS "attendance_mark";
