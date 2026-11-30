-- Откат 0053 (30.2.2, P-20): снимает заявления «Я оплатил» на платежах. Заявление — слово игрока и
-- источник операции кассы; откат допустим, только пока их нет: иначе «ждёт подтверждения», отказ и
-- источник подтверждённых оплат пропали бы молча. Статусы платежей и касса откатом не трогаются.
-- Прежнее приложение столбцы не читает: откат приложения откат схемы не требует.
-- Обход — решение владельца после `pg_dump -t payments`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "payments" WHERE "claimed_at" IS NOT NULL
      OR "claim_rejected_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback 0053 refused: payment claims exist';
  END IF;
END
$$;
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_claim_chk";
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_claim_rejected_by_user_id_users_id_fk";
ALTER TABLE "payments" DROP COLUMN IF EXISTS "claim_rejected_by_user_id";
ALTER TABLE "payments" DROP COLUMN IF EXISTS "claim_rejected_at";
ALTER TABLE "payments" DROP COLUMN IF EXISTS "claim_method";
ALTER TABLE "payments" DROP COLUMN IF EXISTS "claimed_at";
