-- 30.4.4 (R-11): склейка дублей пользователей. Миграция аддитивна: две новые таблицы и два
-- nullable-столбца users с CHECK, который прежние строки выполняют (NULL). Прежний runtime новые
-- столбцы и таблицы не читает; у склеенной записи нет способов входа (они у основной), поэтому
-- прежний runtime ею тоже не войдёт.
CREATE TABLE "user_duplicate_dismissals" (
	"user_a_id" integer NOT NULL,
	"user_b_id" integer NOT NULL,
	"author_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_duplicate_dismissals_user_a_id_user_b_id_pk" PRIMARY KEY("user_a_id","user_b_id"),
	CONSTRAINT "user_duplicate_dismissals_order_chk" CHECK ("user_duplicate_dismissals"."user_a_id" < "user_duplicate_dismissals"."user_b_id")
);
--> statement-breakpoint
CREATE TABLE "user_merges" (
	"id" serial PRIMARY KEY NOT NULL,
	"primary_user_id" integer NOT NULL,
	"secondary_user_id" integer NOT NULL,
	"author_user_id" integer,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_user_id" integer,
	CONSTRAINT "user_merges_distinct_chk" CHECK ("user_merges"."primary_user_id" <> "user_merges"."secondary_user_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "merged_into_user_id" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_duplicate_dismissals" ADD CONSTRAINT "user_duplicate_dismissals_user_a_id_users_id_fk" FOREIGN KEY ("user_a_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_duplicate_dismissals" ADD CONSTRAINT "user_duplicate_dismissals_user_b_id_users_id_fk" FOREIGN KEY ("user_b_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_duplicate_dismissals" ADD CONSTRAINT "user_duplicate_dismissals_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_merges" ADD CONSTRAINT "user_merges_primary_user_id_users_id_fk" FOREIGN KEY ("primary_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_merges" ADD CONSTRAINT "user_merges_secondary_user_id_users_id_fk" FOREIGN KEY ("secondary_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_merges" ADD CONSTRAINT "user_merges_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_merges" ADD CONSTRAINT "user_merges_undone_by_user_id_users_id_fk" FOREIGN KEY ("undone_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_merges_active_secondary_uniq" ON "user_merges" USING btree ("secondary_user_id") WHERE "user_merges"."undone_at" IS NULL;--> statement-breakpoint
CREATE INDEX "user_merges_primary_idx" ON "user_merges" USING btree ("primary_user_id");--> statement-breakpoint
CREATE INDEX "user_merges_created_idx" ON "user_merges" USING btree ("created_at","id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_merged_into_user_id_users_id_fk" FOREIGN KEY ("merged_into_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_merged_chk" CHECK ("users"."merged_into_user_id" IS NULL OR "users"."merged_into_user_id" <> "users"."id");