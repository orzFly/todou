import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGLITE_EXTENSIONS } from "../src/db/pglite-extensions.ts";
import { testTmpDir } from "./setup.ts";

const SYSTEM_MIGRATIONS = fileURLToPath(
  new URL("../drizzle/system", import.meta.url),
);
const MIGRATIONS_TABLE = "__drizzle_migrations_system";

type Journal = { entries: { idx: number; tag: string }[] };

/** A copy of the system migrations that stops at `lastTag`. */
function migrationsUpTo(lastTag: string): string {
  const dir = join(testTmpDir("todou-identities-mig-"), "system");
  cpSync(SYSTEM_MIGRATIONS, dir, { recursive: true });
  const path = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(path, "utf8")) as Journal;
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error(`no migration ${lastTag}`);
  journal.entries = journal.entries.slice(0, last + 1);
  writeFileSync(path, JSON.stringify(journal));
  return dir;
}

describe("0022 user identities migration", () => {
  let client: PGlite;
  const created = "2024-05-06T07:08:09.000Z";

  beforeAll(async () => {
    client = new PGlite({ extensions: PGLITE_EXTENSIONS });
    const db = drizzle(client);
    await migrate(db, {
      migrationsFolder: migrationsUpTo("0021_blocked-closed"),
      migrationsTable: MIGRATIONS_TABLE,
    });
    await client.query(
      `INSERT INTO users (kind, login, display_name, oidc_subject, is_instance_admin, created_at)
       VALUES ('human', 'renamed-sentinel', 'User', 'builtin', true, $1),
              ('human', 'alice', 'Alice', 'idp|alice', false, $1),
              ('human', 'never-signed-in', 'N', NULL, false, $1)`,
      [created],
    );
    await client.query(
      `INSERT INTO users (kind, login, display_name, owner_id, oidc_subject)
       SELECT 'machine', 'bot-one', 'Bot', id, 'bot-subject'
       FROM users WHERE login = 'alice'`,
    );
    await migrate(db, {
      migrationsFolder: SYSTEM_MIGRATIONS,
      migrationsTable: MIGRATIONS_TABLE,
    });
  });

  afterAll(async () => {
    await client.close();
  });

  it("moves the sentinel to single and every other human subject to legacy", async () => {
    const { rows } = await client.query<{
      provider: string;
      subject: string;
      login: string;
      upstream_name: string | null;
      created_at: Date;
    }>(
      `SELECT i.provider, i.subject, u.login, i.upstream_name, i.created_at
       FROM user_identities i JOIN users u ON u.id = i.user_id
       ORDER BY i.provider`,
    );
    expect(rows).toEqual([
      {
        provider: "legacy",
        subject: "idp|alice",
        login: "alice",
        upstream_name: null,
        created_at: new Date(created),
      },
      {
        provider: "single",
        subject: "builtin",
        login: "renamed-sentinel",
        upstream_name: null,
        created_at: new Date(created),
      },
    ]);
  });

  it("drops the users.oidc_subject column", async () => {
    const { rows } = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'users' AND column_name = 'oidc_subject'`,
    );
    expect(rows).toEqual([]);
  });
});
