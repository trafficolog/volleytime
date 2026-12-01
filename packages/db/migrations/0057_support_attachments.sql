-- 29.1.3 (P-24): вложения и контекст обращения. Миграция аддитивна: новая таблица и nullable
-- столбец `support_tickets.context`. Прежний runtime их не читает и не пишет; прежние обращения
-- остаются без контекста (NULL). Файлы лежат в приватном бакете, в БД — только метаданные.
CREATE TABLE "support_attachments" (
	"id" serial PRIMARY KEY NOT NULL,
	"object_key" varchar(80) NOT NULL,
	"uploader_user_id" integer,
	"content_type" varchar(32) NOT NULL,
	"size_bytes" integer NOT NULL,
	"ticket_id" integer,
	"message_id" integer,
	"attached_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_attachments_type_chk" CHECK ("support_attachments"."content_type" IN ('image/png', 'image/jpeg', 'image/heic')),
	CONSTRAINT "support_attachments_size_chk" CHECK ("support_attachments"."size_bytes" BETWEEN 1 AND 10485760),
	CONSTRAINT "support_attachments_link_chk" CHECK (("support_attachments"."ticket_id" IS NULL) = ("support_attachments"."message_id" IS NULL)
        AND ("support_attachments"."message_id" IS NULL) = ("support_attachments"."attached_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "support_tickets" ADD COLUMN "context" jsonb;--> statement-breakpoint
ALTER TABLE "support_attachments" ADD CONSTRAINT "support_attachments_uploader_user_id_users_id_fk" FOREIGN KEY ("uploader_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_attachments" ADD CONSTRAINT "support_attachments_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_attachments" ADD CONSTRAINT "support_attachments_message_id_support_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."support_ticket_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "support_attachments_object_key_uq" ON "support_attachments" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "support_attachments_message_idx" ON "support_attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "support_attachments_pending_idx" ON "support_attachments" USING btree ("uploader_user_id","created_at") WHERE "support_attachments"."message_id" IS NULL;