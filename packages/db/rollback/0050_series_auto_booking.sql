-- Откат 0050 (30.3.2, M-30): снимает автозапись на серию — подписки игроков, пропуски и итоги
-- дат, лимит автозаписей серии. Подписки и лимит — выбор игроков и организаторов; откат допустим,
-- только пока их нет: иначе игроки молча перестали бы получать место. Созданные автозаписью записи
-- (`bookings`) — обычные записи и откатом не трогаются.
-- Прежнее приложение таблицы и столбец не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t series_auto_bookings -t series_auto_booking_dates`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "series_auto_bookings")
    OR EXISTS (SELECT 1 FROM "event_series" WHERE "auto_booking_limit" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 0050 refused: series auto booking is configured';
  END IF;
END
$$;
DROP TABLE IF EXISTS "series_auto_booking_dates";
DROP TABLE IF EXISTS "series_auto_bookings";
ALTER TABLE "event_series" DROP CONSTRAINT IF EXISTS "event_series_auto_booking_limit_chk";
ALTER TABLE "event_series" DROP COLUMN IF EXISTS "auto_booking_limit";
