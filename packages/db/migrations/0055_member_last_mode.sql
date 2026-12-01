-- 30.1.3 (M-25): последний режим Mini App на членстве («Играю», «Управляю», «Веду»). Миграция
-- аддитивна: nullable-столбец и CHECK, который прежние строки выполняют (NULL); прежний runtime
-- столбец не читает и не пишет.
ALTER TABLE "organization_members" ADD COLUMN "last_mode" varchar(16);--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_last_mode_chk" CHECK ("organization_members"."last_mode" IS NULL OR "organization_members"."last_mode" IN ('play', 'manage', 'coach'));