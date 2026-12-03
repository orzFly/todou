CREATE TABLE "user_identities" (
	"provider" text NOT NULL,
	"subject" text NOT NULL,
	"user_id" bigint NOT NULL,
	"upstream_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_identities_pk" PRIMARY KEY("provider","subject")
);
--> statement-breakpoint
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_identities_user_provider_idx" ON "user_identities" USING btree ("user_id","provider");--> statement-breakpoint
-- A migration cannot read the config, so it cannot know which provider an
-- existing subject came from: it is parked under legacy and the first start
-- hands it to the provider of the running mode. Every 'builtin' is taken for
-- the single-mode sentinel, since nothing tells a renamed or demoted sentinel
-- apart from an upstream user who happens to be called that, and missing one
-- would leave T-627 open. Machine rows never used theirs: they sign in with
-- PATs alone.
INSERT INTO "user_identities" ("provider", "subject", "user_id", "created_at")
SELECT CASE WHEN "oidc_subject" = 'builtin' THEN 'single' ELSE 'legacy' END,
       "oidc_subject", "id", "created_at"
FROM "users"
WHERE "oidc_subject" IS NOT NULL AND "kind" = 'human';--> statement-breakpoint
DROP INDEX "users_oidc_subject_idx";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "oidc_subject";
