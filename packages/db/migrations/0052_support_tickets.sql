-- 29.1.1 (P-22): обращения в поддержку и их сообщения. Миграция аддитивна: новые типы, таблицы и
-- последовательность номеров; прежний runtime их не читает, откат приложения откат схемы не
-- требует. Номер `S-NNNN` — последовательность `support_ticket_number_seq`, не id строки; триггер
-- запрещает менять номер после создания. Поля `author_email` / `author_name` — задел для автора без
-- входа (H-03, 29.1.2; решение владельца 2026-11-30).
CREATE TYPE "public"."support_message_kind" AS ENUM('user', 'support', 'internal', 'system');--> statement-breakpoint
CREATE TYPE "public"."support_ticket_channel" AS ENUM('mini_app', 'cabinet', 'bot', 'help_site');--> statement-breakpoint
CREATE TYPE "public"."support_ticket_status" AS ENUM('new', 'in_progress', 'answered', 'solved');--> statement-breakpoint
CREATE SEQUENCE "public"."support_ticket_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "support_ticket_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"ticket_id" integer NOT NULL,
	"kind" "support_message_kind" NOT NULL,
	"author_user_id" integer,
	"body" text NOT NULL,
	"client_key" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_ticket_messages_body_chk" CHECK (length("support_ticket_messages"."body") BETWEEN 1 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "support_tickets" (
	"id" serial PRIMARY KEY NOT NULL,
	"number" integer DEFAULT nextval('support_ticket_number_seq') NOT NULL,
	"author_user_id" integer,
	"author_email" varchar(254),
	"author_name" varchar(120),
	"author_role" varchar(16) NOT NULL,
	"organization_id" integer,
	"topic" varchar(120) NOT NULL,
	"channel" "support_ticket_channel" NOT NULL,
	"status" "support_ticket_status" DEFAULT 'new' NOT NULL,
	"assignee_user_id" integer,
	"client_key" varchar(64),
	"first_response_due_at" timestamp with time zone NOT NULL,
	"first_responded_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"autoclose_warned_at" timestamp with time zone,
	"solved_at" timestamp with time zone,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_tickets_author_role_chk" CHECK ("support_tickets"."author_role" IN ('owner', 'organizer', 'coach', 'player', 'visitor')),
	CONSTRAINT "support_tickets_number_chk" CHECK ("support_tickets"."number" > 0)
);
--> statement-breakpoint
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_ticket_messages_ticket_idx" ON "support_ticket_messages" USING btree ("ticket_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "support_ticket_messages_client_key_uq" ON "support_ticket_messages" USING btree ("ticket_id","client_key");--> statement-breakpoint
CREATE UNIQUE INDEX "support_tickets_number_uq" ON "support_tickets" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "support_tickets_author_client_key_uq" ON "support_tickets" USING btree ("author_user_id","client_key");--> statement-breakpoint
CREATE INDEX "support_tickets_author_idx" ON "support_tickets" USING btree ("author_user_id","created_at");--> statement-breakpoint
CREATE INDEX "support_tickets_org_idx" ON "support_tickets" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "support_tickets_queue_idx" ON "support_tickets" USING btree ("status","first_response_due_at");--> statement-breakpoint
CREATE FUNCTION "support_ticket_number_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."number" IS DISTINCT FROM OLD."number" THEN
    RAISE EXCEPTION 'support ticket number is immutable';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "support_tickets_number_immutable" BEFORE UPDATE OF "number" ON "support_tickets"
FOR EACH ROW EXECUTE FUNCTION "support_ticket_number_immutable"();
