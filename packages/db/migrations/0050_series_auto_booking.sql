CREATE TABLE "series_auto_booking_dates" (
	"auto_booking_id" integer NOT NULL,
	"event_id" integer NOT NULL,
	"state" text NOT NULL,
	"booking_id" integer,
	"reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_auto_booking_dates_auto_booking_id_event_id_pk" PRIMARY KEY("auto_booking_id","event_id"),
	CONSTRAINT "series_auto_booking_dates_state_chk" CHECK ("series_auto_booking_dates"."state" IN ('skipped', 'booked', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "series_auto_bookings" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"series_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"method" "booking_method" NOT NULL,
	"subscription_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_series" ADD COLUMN "auto_booking_limit" integer;--> statement-breakpoint
ALTER TABLE "series_auto_booking_dates" ADD CONSTRAINT "series_auto_booking_dates_auto_booking_id_series_auto_bookings_id_fk" FOREIGN KEY ("auto_booking_id") REFERENCES "public"."series_auto_bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_auto_booking_dates" ADD CONSTRAINT "series_auto_booking_dates_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_auto_booking_dates" ADD CONSTRAINT "series_auto_booking_dates_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_auto_bookings" ADD CONSTRAINT "series_auto_bookings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_auto_bookings" ADD CONSTRAINT "series_auto_bookings_series_id_event_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."event_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_auto_bookings" ADD CONSTRAINT "series_auto_bookings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_auto_bookings" ADD CONSTRAINT "series_auto_bookings_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "series_auto_booking_dates_event_idx" ON "series_auto_booking_dates" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "series_auto_bookings_series_user_uniq" ON "series_auto_bookings" USING btree ("series_id","user_id");--> statement-breakpoint
CREATE INDEX "series_auto_bookings_series_order_idx" ON "series_auto_bookings" USING btree ("series_id","created_at","id");--> statement-breakpoint
CREATE INDEX "series_auto_bookings_user_idx" ON "series_auto_bookings" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "event_series" ADD CONSTRAINT "event_series_auto_booking_limit_chk" CHECK ("event_series"."auto_booking_limit" IS NULL OR "event_series"."auto_booking_limit" BETWEEN 1 AND 500);