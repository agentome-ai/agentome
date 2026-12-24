ALTER TABLE "runs" ADD COLUMN "chat_team_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_chat_team_id_teams_id_fk" FOREIGN KEY ("chat_team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_chat_team_id_idx" ON "runs" USING btree ("chat_team_id") WHERE "runs"."chat_team_id" is not null;--> statement-breakpoint
-- The chat runs there are: each a run with no task, of the lead whose team's chat it was for.
UPDATE "runs" SET "chat_team_id" = "teams"."id" FROM "teams" WHERE "teams"."lead_agent_id" = "runs"."agent_id" AND "runs"."task_id" IS NULL;
