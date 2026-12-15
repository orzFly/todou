CREATE TABLE "macros" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "macros_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint,
	"project_id" bigint,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"title" text,
	"body" text NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "macros_kind" CHECK ("macros"."kind" IN ('comment', 'issue')),
	CONSTRAINT "macros_title_issue_only" CHECK ("macros"."kind" = 'issue' OR "macros"."title" IS NULL),
	CONSTRAINT "macros_owner" CHECK ("macros"."user_id" IS NOT NULL OR "macros"."project_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "macros" ADD CONSTRAINT "macros_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "macros" ADD CONSTRAINT "macros_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "macros_user_kind_position_idx" ON "macros" USING btree ("user_id","kind","position");--> statement-breakpoint
CREATE INDEX "macros_project_kind_position_idx" ON "macros" USING btree ("project_id","kind","position");