-- Откат 0057 (29.1.3, P-24): снимает вложения и контекст обращений. Откат допустим, только пока
-- их нет: строка вложения — единственная связь с объектом в приватном бакете (без неё объект не
-- найти и не удалить), а контекст — снимок, который не восстановить. Прежнее приложение таблицу и
-- столбец не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t support_attachments -t support_tickets` и очистки
-- бакета вложений.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "support_attachments")
      OR EXISTS (SELECT 1 FROM "support_tickets" WHERE "context" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 0057 refused: support attachments or context exist';
  END IF;
END
$$;
DROP TABLE IF EXISTS "support_attachments";
ALTER TABLE "support_tickets" DROP COLUMN IF EXISTS "context";
