-- 30.2.2 (P-20): заявление игрока «Я оплатил» на платеже записи — момент, способ, отказ и кто
-- отказал. Миграция аддитивна: новые nullable-столбцы и CHECK, который прежние строки выполняют;
-- прежний runtime столбцы не читает и не пишет, откат приложения откат схемы не требует.
ALTER TABLE "payments" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_method" "payment_method";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_rejected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "claim_rejected_by_user_id" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_rejected_by_user_id_users_id_fk" FOREIGN KEY ("claim_rejected_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_chk" CHECK (("payments"."claimed_at" IS NULL) = ("payments"."claim_method" IS NULL)
        AND ("payments"."claim_method" IS NULL OR "payments"."claim_method" IN ('cash', 'transfer'))
        AND ("payments"."claim_rejected_at" IS NULL OR "payments"."claimed_at" IS NOT NULL));