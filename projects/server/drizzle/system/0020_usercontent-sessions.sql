CREATE TABLE "usercontent_sessions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "usercontent_sessions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_hash" text,
	"token_hash" text,
	"user_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"issue_number" integer NOT NULL,
	"landing_path" text NOT NULL,
	"credential_kind" text NOT NULL,
	"credential_hash" text,
	"acting_as" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usercontent_sessions" ADD CONSTRAINT "usercontent_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "usercontent_sessions_ticket_hash_idx" ON "usercontent_sessions" USING btree ("ticket_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "usercontent_sessions_token_hash_idx" ON "usercontent_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "usercontent_sessions_expires_at_idx" ON "usercontent_sessions" USING btree ("expires_at");