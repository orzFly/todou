CREATE TABLE "user_project_limits" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"project_limit" integer
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "created_by" bigint;--> statement-breakpoint
ALTER TABLE "user_project_limits" ADD CONSTRAINT "user_project_limits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "projects_created_by_idx" ON "projects" USING btree ("created_by");--> statement-breakpoint
-- Who each existing project counts against. A project's creator wrote its
-- first membership row in the same instant (an agent's creation also wrote
-- its owner's row, in the same statement), and nobody can change their own
-- membership, so the earliest row is the creator's unless another admin has
-- since removed them. Of an agent and its owner, written together, the agent
-- is the one who created it.
--
-- The minute separates the two: under shared placement the row and the
-- project share a transaction and a timestamp; under dedicated placement a
-- database was provisioned between them, which takes seconds. An earliest row
-- outside the minute was added later, so the creator is gone, and the project
-- goes to the earliest-joined admin, ordered as `writeMembership` orders it
-- at run time. A project with neither counts against nobody.
UPDATE "projects" p SET "created_by" = COALESCE(
  (SELECT m."user_id" FROM "project_members" m JOIN "users" u ON u."id" = m."user_id"
   WHERE m."project_id" = p."id"
     AND m."created_at" <= p."created_at" + interval '1 minute'
   ORDER BY m."created_at", (u."kind" = 'machine') DESC, m."user_id"
   LIMIT 1),
  (SELECT m."user_id" FROM "project_members" m JOIN "users" u ON u."id" = m."user_id"
   WHERE m."project_id" = p."id" AND m."role" = 'admin'
   ORDER BY m."created_at", (u."kind" = 'machine') DESC, m."user_id"
   LIMIT 1)
);
