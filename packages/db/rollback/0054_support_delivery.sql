-- Откат 0054 (29.1.2, P-23): снимает статус доставки, отметки «не доставлено» и ссылки из письма.
-- Отметка «не доставлено» — сигнал команде поддержки (R-12), что ответ не дошёл; откат допустим,
-- только пока их нет, иначе сигнал пропал бы молча. Ссылки из писем после отката перестают
-- открываться (пользователь получит новую со следующим письмом). Прежнее приложение столбцы и
-- таблицу не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t support_tickets -t support_ticket_links`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "support_tickets" WHERE "undelivered_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 0054 refused: undelivered support tickets exist';
  END IF;
END
$$;
DROP TABLE IF EXISTS "support_ticket_links";
ALTER TABLE "support_tickets" DROP CONSTRAINT IF EXISTS "support_tickets_undelivered_chk";
DROP INDEX IF EXISTS "support_tickets_undelivered_idx";
ALTER TABLE "support_tickets" DROP COLUMN IF EXISTS "undelivered_reason";
ALTER TABLE "support_tickets" DROP COLUMN IF EXISTS "undelivered_at";
ALTER TABLE "support_ticket_messages" DROP COLUMN IF EXISTS "delivery_error";
ALTER TABLE "support_ticket_messages" DROP COLUMN IF EXISTS "delivery_status";
DROP TYPE IF EXISTS "support_delivery_status";
