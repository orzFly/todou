import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "./postgres-database.ts";
import { testTmpDir } from "./setup.ts";

/**
 * The migration that makes every agent's owner a member of the projects the
 * agent is in, at no lower a role (T-1048). The database is migrated to the
 * migration before it, given rows older versions could have left, then
 * migrated the rest of the way.
 *
 * PostgreSQL runs as well when TODOU_TEST_POSTGRES_URL points at a server, in
 * a new database of its own; the role needs CREATEDB.
 */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;
const SYSTEM_MIGRATIONS = fileURLToPath(
  new URL("../drizzle/system", import.meta.url),
);
const MIGRATIONS_TABLE = "__drizzle_migrations_system";
const TAG = "0025_agent-owners";

const JOINED = "2026-01-01T00:00:00.000Z";

type Client = {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<Record<string, unknown>[]>;
  migrate: (migrationsFolder: string) => Promise<void>;
  close: () => Promise<void>;
};

async function openPglite(): Promise<Client> {
  const client = new PGlite();
  return {
    query: async (text, params) =>
      (await client.query<Record<string, unknown>>(text, params)).rows,
    migrate: (migrationsFolder) =>
      migrate(drizzle(client), {
        migrationsFolder,
        migrationsTable: MIGRATIONS_TABLE,
      }),
    close: () => client.close(),
  };
}

async function openPostgres(): Promise<Client> {
  if (!PG_URL) throw new Error("TODOU_TEST_POSTGRES_URL is unset");
  const database = await createTestDatabase(PG_URL, "agent_owners");
  const client = new pg.Client({ connectionString: database.url });
  await client.connect();
  return {
    query: async (text, params) => (await client.query(text, params)).rows,
    migrate: (migrationsFolder) =>
      migratePg(drizzlePg(client), {
        migrationsFolder,
        migrationsTable: MIGRATIONS_TABLE,
      }),
    close: async () => {
      await client.end();
      await database.drop();
    },
  };
}

/** A copy of the system migrations that stops just before this one. */
function migrationsBefore(): string {
  const dir = join(testTmpDir("todou-agent-owners-"), "system");
  cpSync(SYSTEM_MIGRATIONS, dir, { recursive: true });
  const path = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(path, "utf8")) as {
    entries: { tag: string }[];
  };
  const at = journal.entries.findIndex((entry) => entry.tag === TAG);
  if (at < 1) throw new Error(`no migration ${TAG}`);
  journal.entries = journal.entries.slice(0, at);
  writeFileSync(path, JSON.stringify(journal));
  return dir;
}

type Row = { role: string; joined: string };
type Members = Record<string, Record<string, Row>>;

/** Agents in a project their owner is not in, or above their owner there. */
const VIOLATIONS = `
  SELECT p.slug, a.login FROM project_members m
  JOIN users a ON a.id = m.user_id AND a.kind = 'machine'
  JOIN projects p ON p.id = m.project_id
  LEFT JOIN project_members o
    ON o.project_id = m.project_id AND o.user_id = a.owner_id
  WHERE a.owner_id IS NOT NULL AND (o.user_id IS NULL OR
    array_position(ARRAY['guest','reader','reporter','writer','admin'], m.role) >
    array_position(ARRAY['guest','reader','reporter','writer','admin'], o.role))`;

describe.each([
  { driver: "pglite", open: openPglite, skip: false },
  { driver: "postgres", open: openPostgres, skip: !PG_URL },
])("agents' owners become members ($driver)", ({ open, skip }) => {
  describe.skipIf(skip)("with the rows of an older version", () => {
    let client: Client;
    let before: Members;
    let after: Members;
    let violationsBefore: number;
    const ids = new Map<string, number>();

    const user = async (
      login: string,
      opts: { owner?: string; machine?: true; admin?: true; off?: true } = {},
    ) => {
      const [row] = await client.query(
        `INSERT INTO users
           (kind, login, display_name, owner_id, is_instance_admin, disabled_at)
         VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`,
        [
          opts.owner !== undefined || opts.machine ? "machine" : "human",
          login,
          opts.owner === undefined ? null : ids.get(opts.owner),
          opts.admin ?? false,
          opts.off ? JOINED : null,
        ],
      );
      ids.set(login, Number(row?.id));
    };

    /** A project of alice's, and who else is in it. */
    const project = async (slug: string, members: Record<string, string>) => {
      const [row] = await client.query(
        `INSERT INTO projects (slug, name, created_by) VALUES ($1, $1, $2)
         RETURNING id`,
        [slug, ids.get("alice")],
      );
      for (const [login, role] of [
        ["alice", "admin"],
        ...Object.entries(members),
      ]) {
        await client.query(
          `INSERT INTO project_members (project_id, user_id, role, created_at)
           VALUES ($1, $2, $3, $4)`,
          [row?.id, ids.get(login as string), role, JOINED],
        );
      }
    };

    const members = async (): Promise<Members> => {
      const found: Members = {};
      for (const row of await client.query(
        `SELECT p.slug, u.login, m.role, m.created_at FROM project_members m
         JOIN projects p ON p.id = m.project_id
         JOIN users u ON u.id = m.user_id`,
      )) {
        const slug = row.slug as string;
        found[slug] = {
          ...found[slug],
          [row.login as string]: {
            role: row.role as string,
            joined: new Date(row.created_at as string).toISOString(),
          },
        };
      }
      return found;
    };

    const rolesIn = (slug: string) =>
      Object.fromEntries(
        Object.entries(after[slug] ?? {}).map(([login, row]) => [
          login,
          row.role,
        ]),
      );

    beforeAll(async () => {
      client = await open();
      await client.migrate(migrationsBefore());

      await user("alice");
      await user("root", { admin: true });
      await user("root-low", { owner: "root" });
      await user("root-high", { owner: "root" });
      await user("former");
      await user("former-bot", { owner: "former" });
      await user("off", { off: true });
      await user("off-bot", { owner: "off" });
      await user("bob");
      await user("bob-bot", { owner: "bob" });
      await user("bob-off-bot", { owner: "bob", off: true });
      await user("ownerless", { machine: true });

      await project("absent", { "root-low": "reader", "root-high": "writer" });
      await project("lower", { root: "reader", "root-high": "admin" });
      await project("former", { "former-bot": "admin" });
      await project("owner-off", { "off-bot": "reporter" });
      await project("agent-off", { "bob-off-bot": "writer" });
      await project("guest", { "bob-bot": "guest" });
      await project("equal", { bob: "writer", "bob-bot": "writer" });
      await project("above", { bob: "admin", "bob-bot": "reader" });
      await project("no-agent", { bob: "guest" });
      await project("ownerless", { ownerless: "writer" });
      await project("future-agent", { "bob-bot": "future-role" });
      await project("future-owner", {
        bob: "future-role",
        "bob-bot": "writer",
      });

      before = await members();
      violationsBefore = (await client.query(VIOLATIONS)).length;
      await client.migrate(SYSTEM_MIGRATIONS);
      after = await members();
    });

    afterAll(async () => {
      await client?.close();
    });

    it("gives an owner with no row the highest role an agent of theirs holds", () => {
      expect(rolesIn("absent")).toEqual({
        alice: "admin",
        root: "writer",
        "root-low": "reader",
        "root-high": "writer",
      });
      expect(rolesIn("guest")).toMatchObject({ bob: "guest" });
    });

    it("raises an owner below their agent, and keeps when they joined", () => {
      expect(rolesIn("lower")).toEqual({
        alice: "admin",
        root: "admin",
        "root-high": "admin",
      });
      expect(after.lower?.root?.joined).toBe(JOINED);
    });

    it("dates a new row at the migration, not back to the agent's", () => {
      expect(Date.parse(after.absent?.root?.joined as string)).toBeGreaterThan(
        Date.parse(JOINED),
      );
    });

    it("treats a person who is no longer an instance admin alike", () => {
      expect(rolesIn("former")).toMatchObject({
        former: "admin",
        "former-bot": "admin",
      });
    });

    it("includes disabled owners and disabled agents", () => {
      expect(rolesIn("owner-off")).toMatchObject({ off: "reporter" });
      expect(rolesIn("agent-off")).toMatchObject({ bob: "writer" });
    });

    it.each([
      "equal",
      "above",
      "no-agent",
      "ownerless",
      "future-agent",
      "future-owner",
    ])("leaves %s as it was", (slug) => {
      expect(after[slug]).toEqual(before[slug]);
    });

    it("changes no other row, and nobody's project count", async () => {
      const added = structuredClone(after);
      for (const [slug, login] of [
        ["absent", "root"],
        ["former", "former"],
        ["owner-off", "off"],
        ["agent-off", "bob"],
        ["guest", "bob"],
      ] as const) {
        delete added[slug]?.[login];
      }
      const lower = before.lower as Record<string, Row>;
      expect(added).toEqual({
        ...before,
        lower: { ...lower, root: { role: "admin", joined: JOINED } },
      });
      expect(
        await client.query("SELECT DISTINCT created_by FROM projects"),
      ).toHaveLength(1);
    });

    it("leaves no agent past its owner, and changes nothing when run again", async () => {
      // The two agents in "absent", and one in each project named above.
      // "future-agent" has no owner row but no comparable role either.
      expect(violationsBefore).toBe(8);
      expect(await client.query(VIOLATIONS)).toEqual([
        { slug: "future-agent", login: "bob-bot" },
      ]);
      await client.query(
        readFileSync(join(SYSTEM_MIGRATIONS, `${TAG}.sql`), "utf8"),
      );
      expect(await members()).toEqual(after);
    });
  });

  it.skipIf(skip)("applies to a new database, adding nobody", async () => {
    const client = await open();
    try {
      await client.migrate(SYSTEM_MIGRATIONS);
      expect(await client.query("SELECT * FROM project_members")).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
