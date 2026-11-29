CREATE TYPE "public"."attendance_mark" AS ENUM('attended', 'late', 'no_show');--> statement-breakpoint
CREATE TYPE "public"."attendance_source" AS ENUM('manual', 'walk_in', 'auto');--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "auto_no_show_since" timestamp with time zone DEFAULT now();--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "attendance_seats" "attendance_mark"[];--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "attendance_marked_by_user_id" integer;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "attendance_marked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "attendance_source" "attendance_source";--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_attendance_marked_by_user_id_users_id_fk" FOREIGN KEY ("attendance_marked_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_attendance_seats_chk" CHECK ("bookings"."attendance_seats" IS NULL OR cardinality("bookings"."attendance_seats") >= 1);