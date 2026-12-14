CREATE TYPE "public"."locale" AS ENUM('en', 'ru');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locale" "locale";