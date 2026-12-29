-- The sessions' tokens as their SHA-256, the way the server writes them from here on: nobody is
-- signed out. An unused link for a new password keeps working for its hour.
UPDATE "sessions" SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex');
--> statement-breakpoint
-- What disabling a person takes away from here on, for those who are disabled already.
UPDATE "api_tokens" SET "revoked_at" = now() WHERE "revoked_at" IS NULL AND "user_id" IN (SELECT "id" FROM "users" WHERE "disabled_at" IS NOT NULL);--> statement-breakpoint
UPDATE "seats" SET "status" = 'revoked' WHERE "kind" = 'subscription-laptop' AND "owner_user_id" IN (SELECT "id" FROM "users" WHERE "disabled_at" IS NOT NULL);
