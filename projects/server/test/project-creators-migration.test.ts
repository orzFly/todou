import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testTmpDir } from "./setup.ts";

/**
 * The migration that records who created each existing project (T-660). The
 * database is migrated to the migration before it, filled the way the code
 * that ran before it would have left it, then migrated the rest of the way.
 */
const SYSTEM_MIGRATIONS = fileURLToPath(
  new URL("../drizzle/system", import.meta.url),
);
const MIGRATIONS_TABLE = "__drizzle_migrations_system";

const T0 = "2026-01-01T00:00:00Z";
const later = (seconds: number) =>
  new Date(Date.parse(T0) + seconds * 1000).toISOString();
const DAY = 24 * 3600;

describe("0023 backfills projects.created_by", () => {
  let client: PGlite;
  const ids = new Map<string, number>();
  const createdBy = new Map<string, number | null>();

  async function user(
    login: string,
    kind: "human" | "machine" = "human",
    owner?: string,
  ): Promise<void> {
    const res = await client.query<{ id: number }>(
      `INSERT INTO users (kind, login, display_name, owner_id)
       VALUES ($1, $2, $2, $3) RETURNING id`,
      [kind, login, owner === undefined ? null : ids.get(owner)],
    );
    ids.set(login, Number(res.rows[0]?.id));
  }

  async function project(slug: string): Promise<void> {
    const res = await client.query<{ id: number }>(
      `INSERT INTO projects (slug, name, created_at) VALUES ($1, $1, $2)
       RETURNING id`,
      [slug, T0],
    );
    ids.set(slug, Number(res.rows[0]?.id));
  }

  async function member(
    slug: string,
    login: string,
    role: string,
    at: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO project_members (project_id, user_id, role, created_at)
       VALUES ($1, $2, $3, $4)`,
      [ids.get(slug), ids.get(login), role, at],
    );
  }

  beforeAll(async () => {
    const previous = join(testTmpDir("todou-mig-"), "system");
    cpSync(SYSTEM_MIGRATIONS, previous, { recursive: true });
    const journalPath = join(previous, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    // Up to the migration before it, however many have come after it since.
    const at = journal.entries.findIndex((entry) =>
      entry.tag.endsWith("_project-creators"),
    );
    expect(at).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, at);
    writeFileSync(journalPath, JSON.stringify(journal));

    client = new PGlite();
    const db = drizzle(client);
    await migrate(db, {
      migrationsFolder: previous,
      migrationsTable: MIGRATIONS_TABLE,
    });

    // Owners go in before their agents, so an owner's id is the smaller one
    // and only the kind can make the agent win a tie.
    await user("human");
    await user("owner");
    await user("agent", "machine", "owner");
    await user("writer");
    await user("admin");
    await user("late");

    // 1. Made by a person: their admin row is written with the project.
    await project("by-person");
    await member("by-person", "human", "admin", T0);

    // 2. Made by an agent: its owner's row comes in the same statement.
    await project("by-agent");
    await member("by-agent", "agent", "admin", T0);
    await member("by-agent", "owner", "admin", T0);

    // 3. Creator since removed: a writer, then an admin, joined later.
    await project("removed");
    await member("removed", "writer", "writer", later(2 * DAY));
    await member("removed", "admin", "admin", later(3 * DAY));

    // 4. Creator since removed, and no admin left at all.
    await project("removed-no-admin");
    await member("removed-no-admin", "writer", "writer", later(2 * DAY));

    // 5. No members.
    await project("empty");

    // 6. Dedicated placement: a database was provisioned in between.
    await project("dedicated");
    await member("dedicated", "late", "admin", later(3));

    // 7. Creator still here but demoted, after an admin joined.
    await project("demoted");
    await member("demoted", "human", "writer", T0);
    await member("demoted", "admin", "admin", later(2 * DAY));

    await migrate(db, {
      migrationsFolder: SYSTEM_MIGRATIONS,
      migrationsTable: MIGRATIONS_TABLE,
    });
    const rows = await client.query<{ slug: string; created_by: number }>(
      "SELECT slug, created_by FROM projects",
    );
    for (const row of rows.rows) {
      createdBy.set(
        row.slug,
        row.created_by === null ? null : Number(row.created_by),
      );
    }
  });

  afterAll(async () => {
    await client?.close();
  });

  it("a person's project is theirs", () => {
    expect(createdBy.get("by-person")).toBe(ids.get("human"));
  });

  it("an agent's project is the agent's, not its owner's", () => {
    expect(createdBy.get("by-agent")).toBe(ids.get("agent"));
  });

  it("a removed creator's project goes to the earliest-joined admin", () => {
    expect(createdBy.get("removed")).toBe(ids.get("admin"));
  });

  it("a removed creator's project with no admin left is nobody's", () => {
    expect(createdBy.get("removed-no-admin")).toBeNull();
  });

  it("a project with no members is nobody's", () => {
    expect(createdBy.get("empty")).toBeNull();
  });

  it("a member written seconds after the project is still its creator", () => {
    expect(createdBy.get("dedicated")).toBe(ids.get("late"));
  });

  it("a creator demoted below admin is still the creator", () => {
    expect(createdBy.get("demoted")).toBe(ids.get("human"));
  });
});
