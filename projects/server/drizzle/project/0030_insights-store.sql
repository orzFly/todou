CREATE TABLE "activity_evidence" (
	"source" text NOT NULL,
	"source_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"issue_id" bigint NOT NULL,
	"comment_id" bigint,
	"actor_id" bigint NOT NULL,
	"other_project_id" bigint,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "activity_evidence_source_source_id_pk" PRIMARY KEY("source","source_id")
);
--> statement-breakpoint
CREATE TABLE "issue_histories" (
	"issue_id" bigint PRIMARY KEY NOT NULL,
	"project_id" bigint NOT NULL,
	"points" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_meta" ADD COLUMN "insights_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_evidence" ADD CONSTRAINT "activity_evidence_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_histories" ADD CONSTRAINT "issue_histories_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_evidence_issue_idx" ON "activity_evidence" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "activity_evidence_project_at_idx" ON "activity_evidence" USING btree ("project_id","at");--> statement-breakpoint
CREATE INDEX "issue_histories_project_idx" ON "issue_histories" USING btree ("project_id");