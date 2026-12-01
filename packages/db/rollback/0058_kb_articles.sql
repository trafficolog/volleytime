-- Откат 0058 (29.4.1, H-01): снимает базу знаний. Откат допустим, только пока разделов и статей
-- нет: статьи и их версии пишет команда платформы, восстановить их нечем. Прежнее приложение
-- таблицы не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t 'kb_*'`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "kb_sections") OR EXISTS (SELECT 1 FROM "kb_articles") THEN
    RAISE EXCEPTION 'rollback 0058 refused: knowledge base sections or articles exist';
  END IF;
END
$$;
DROP TABLE IF EXISTS "kb_article_versions";
DROP TABLE IF EXISTS "kb_article_redirects";
DROP TABLE IF EXISTS "kb_articles";
DROP TABLE IF EXISTS "kb_sections";
DROP TYPE IF EXISTS "public"."kb_article_status";
