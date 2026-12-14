CREATE TABLE "jira_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tokens" text,
	"expires_at" timestamp with time zone,
	"account_login" text,
	"pending_state" text,
	"pending_verifier" text,
	"pending_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jira_authorizations" ADD CONSTRAINT "jira_authorizations_connection_id_project_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."project_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jira_authorizations" ADD CONSTRAINT "jira_authorizations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jira_authorizations_connection_user_idx" ON "jira_authorizations" USING btree ("connection_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "jira_authorizations_pending_state_idx" ON "jira_authorizations" USING btree ("pending_state");