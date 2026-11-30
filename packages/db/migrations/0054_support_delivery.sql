-- 29.1.2 (P-23): доставка обращений — статус доставки ответа поддержки, отметка «не доставлено» у
-- обращения (R-12) и одноразовые ссылки из письма. Миграция аддитивна: новый тип, nullable-столбцы,
-- CHECK, который прежние строки выполняют, и новая таблица; прежний runtime их не читает и не пишет.
CREATE TYPE "public"."support_delivery_status" AS ENUM('pending', 'sent', 'emailed', 'undelivered');--> statement-breakpoint
CREATE TABLE "support_ticket_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_id" integer NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "support_ticket_messages" ADD COLUMN "delivery_status" "support_delivery_status";--> statement-breakpoint
ALTER TABLE "support_ticket_messages" ADD COLUMN "delivery_error" varchar(32);--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN "undelivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN "undelivered_reason" varchar(32);--> statement-breakpoint
ALTER TABLE "support_ticket_links" ADD CONSTRAINT "support_ticket_links_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "support_ticket_links_token_hash_uq" ON "support_ticket_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "support_ticket_links_ticket_idx" ON "support_ticket_links" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "support_tickets_undelivered_idx" ON "support_tickets" USING btree ("undelivered_at") WHERE "support_tickets"."undelivered_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_undelivered_chk" CHECK (("support_tickets"."undelivered_at" IS NULL) = ("support_tickets"."undelivered_reason" IS NULL)
        AND ("support_tickets"."undelivered_reason" IS NULL OR "support_tickets"."undelivered_reason" IN ('no_channel', 'bot_blocked', 'failed')));