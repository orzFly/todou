-- An agent's role in a project allows no more than its owner's does. The order
-- of the roles, which 0025 went by, does not settle that for one pair: guest
-- ranks below reader but can open issues, which reader cannot. A reader's
-- guest agent becomes a reader.
--
-- 0025 leaves every owner with a row no lower than their agents', so no other
-- pair is left to mend. Disabled owners and disabled agents are included, as
-- they are there. Running this again changes nothing.
UPDATE "project_members" AS agent
SET "role" = 'reader'
FROM "users" u, "project_members" owner
WHERE u."id" = agent."user_id" AND u."kind" = 'machine'
  AND owner."project_id" = agent."project_id"
  AND owner."user_id" = u."owner_id"
  AND agent."role" = 'guest' AND owner."role" = 'reader';
