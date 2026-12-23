-- An agent is only in a project its owner is a member of, and its role there
-- is at most its owner's. Rows from before that rule break it in two ways,
-- and both are mended on the owner's side: an owner with no row gets one, and
-- an owner below an agent of theirs is raised. Either way the role is the
-- highest any of their agents holds in that project.
--
-- Disabled owners and disabled agents are included, so enabling either later
-- needs no repair. A role this version does not know ranks as NULL, which
-- compares as unknown: such a row is neither copied nor overwritten. Once the
-- rule holds the SELECT is empty, so running this again changes nothing.
WITH "roles" AS (
  SELECT ARRAY['guest', 'reader', 'reporter', 'writer', 'admin'] AS "ranked"
)
INSERT INTO "project_members" ("project_id", "user_id", "role")
SELECT agent."project_id", u."owner_id",
       "ranked"[max(array_position("ranked", agent."role"))]
FROM "project_members" agent
CROSS JOIN "roles"
JOIN "users" u ON u."id" = agent."user_id"
LEFT JOIN "project_members" owner
  ON owner."project_id" = agent."project_id" AND owner."user_id" = u."owner_id"
WHERE u."kind" = 'machine' AND u."owner_id" IS NOT NULL
  AND array_position("ranked", agent."role") IS NOT NULL
  AND (owner."user_id" IS NULL
       OR array_position("ranked", agent."role") > array_position("ranked", owner."role"))
GROUP BY agent."project_id", u."owner_id", "ranked"
ON CONFLICT ("project_id", "user_id") DO UPDATE SET "role" = excluded."role";
