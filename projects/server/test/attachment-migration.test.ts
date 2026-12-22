import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGLITE_EXTENSIONS } from "../src/db/pglite-extensions.ts";
import { issues } from "../src/db/project-schema.ts";
import { routeInfoOf } from "../src/services/access.ts";
import { checkFilenameMigration } from "./attachment-migration-cases.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

describe("0013 attachment filename migration", () => {
  let t: TestApp;
  const slug = "mig-names";

  beforeAll(async () => {
    t = await makeTestApp("dedicated");
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("renames clashing and clipboard-default names, then locks the index", async () => {
    const cookie = await t.login();
    const headers = { "content-type": "application/json", cookie };
    const project = await json(
      await t.app.request("/api/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({ slug, name: "Migration" }),
      }),
    );
    await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "with clashing files" }),
    });
    const me = await json(
      await t.app.request("/api/me", { headers: { cookie } }),
    );

    const db = await t.ctx.router.forProject(
      routeInfoOf({
        id: project.id,
        slug,
        databaseUrl: null,
      } as Parameters<typeof routeInfoOf>[0]),
    );
    const [issue] = await db
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.number, 1));

    await checkFilenameMigration(db, {
      projectId: project.id,
      issueId: (issue as { id: number }).id,
      uploaderId: me.id,
    });
  });
});

const PROJECT_MIGRATIONS = fileURLToPath(
  new URL("../drizzle/project", import.meta.url),
);
const MIGRATIONS_TABLE = "__drizzle_migrations_project";

/** A copy of the project migrations that stops at `lastTag`. */
function migrationsUpTo(lastTag: string): string {
  const dir = join(testTmpDir("todou-attachment-mig-"), "project");
  cpSync(PROJECT_MIGRATIONS, dir, { recursive: true });
  const path = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(path, "utf8")) as {
    entries: { tag: string }[];
  };
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error(`no migration ${lastTag}`);
  journal.entries = journal.entries.slice(0, last + 1);
  writeFileSync(path, JSON.stringify(journal));
  return dir;
}

describe("0028 attachment dimensions migration", () => {
  let client: PGlite;

  beforeAll(async () => {
    client = new PGlite({ extensions: PGLITE_EXTENSIONS });
  });

  afterAll(async () => {
    await client.close();
  });

  const insert = (key: string, columns = "", values = "") =>
    client.query<{ width: null; height: null; measured: boolean }>(
      `insert into attachments
         (project_id, uploader_id, filename, content_type, size, storage_key, draft${columns})
       values (1, 1, 'a.png', 'image/png', 1, '${key}', true${values})`,
    );

  it("leaves the files already there unmeasured", async () => {
    const db = drizzle(client);
    await migrate(db, {
      migrationsFolder: migrationsUpTo("0027_remind-once"),
      migrationsTable: MIGRATIONS_TABLE,
    });
    await insert("before");
    await migrate(db, {
      migrationsFolder: PROJECT_MIGRATIONS,
      migrationsTable: MIGRATIONS_TABLE,
    });
    const { rows } = await client.query(
      "select width, height, measured from attachments",
    );
    expect(rows).toEqual([{ width: null, height: null, measured: false }]);
  });

  it("refuses half a size", async () => {
    await expect(insert("half", ", width", ", 40")).rejects.toThrow(
      /attachments_dimensions_paired/,
    );
    await insert("whole", ", width, height", ", 40, 24");
  });
});
