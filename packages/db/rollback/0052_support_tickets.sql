-- Откат 0052 (29.1.1, P-22): снимает обращения в поддержку и их сообщения. Обращения — переписка
-- людей с поддержкой; откат допустим, только пока их нет: иначе обращения и ответы пропали бы
-- молча. Прежнее приложение таблицы и типы не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t support_tickets -t support_ticket_messages`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "support_tickets") THEN
    RAISE EXCEPTION 'rollback 0052 refused: support tickets exist';
  END IF;
END
$$;
DROP TABLE IF EXISTS "support_ticket_messages";
DROP TABLE IF EXISTS "support_tickets";
DROP FUNCTION IF EXISTS "support_ticket_number_immutable"();
DROP SEQUENCE IF EXISTS "public"."support_ticket_number_seq";
DROP TYPE IF EXISTS "public"."support_ticket_status";
DROP TYPE IF EXISTS "public"."support_ticket_channel";
DROP TYPE IF EXISTS "public"."support_message_kind";
