import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as projectSchema from "../src/db/project-schema.ts";
import * as systemSchema from "../src/db/system-schema.ts";

/**
 * The activity calendar and the charts are counted from rows written beside
 * each event, comment and revision (T-1226). One that is written or deleted
 * past `services/insights-store/write.ts` leaves them wrong, and no reader can
 * tell. This refuses such a write in the source, in whichever way it is
 * spelled; `cleanup` in helpers.ts compares what was stored after every test.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));

/** Where these tables may be written: the functions themselves, and a move,
 *  which copies rows as they are and then works the card out afresh. */
const ALLOWED = [`services/insights-store/`, `services/move/`];

/** A write to a table held in a variable, each looked at by hand. */
const VARIABLE_TABLES: Record<string, string> = {
  // Deletes a whole project, every table there is.
  "services/projects.ts": "table",
};

const TABLES: Record<string, string> = {
  issueEvents: "issue_events",
  comments: "comments",
  revisions: "revisions",
  activityEvidence: "activity_evidence",
  issueHistories: "issue_histories",
};
const names = [...Object.keys(TABLES), ...Object.values(TABLES)].join("|");
const KNOWN = new Set([
  ...Object.keys(projectSchema),
  ...Object.keys(systemSchema),
]);

/** What a file does to these tables that it may not. */
function trespasses(source: string, file: string): string[] {
  const found: string[] = [];
  const say = (at: number, what: string) =>
    found.push(`${file}:${source.slice(0, at).split("\n").length} ${what}`);
  // The query builder. An edit of a comment changes neither who wrote it nor
  // when, so `update(comments)` is let through and looked into below.
  for (const m of source.matchAll(
    /\.(insert|delete|update)\(\s*([\w$.]+)\s*,?\s*\)/g,
  )) {
    const table = (m[2] as string).split(".").at(-1) as string;
    if (table in TABLES) {
      if (m[1] === "update" && table === "comments") {
        if (!leavesEvidence(source.slice(m.index + m[0].length)))
          say(m.index, "updates comments in a way this cannot vouch for");
      } else say(m.index, `${m[1]}s ${table}`);
    } else if (
      !KNOWN.has(table) &&
      isDatabase(source, m.index) &&
      VARIABLE_TABLES[file] !== m[2]
    ) {
      say(m.index, `${m[1]}s a table this cannot name: ${m[2]}`);
    }
  }
  // SQL written out, with the table's name or its schema object in it.
  const table = `(?:only\\s+)?(?:"?public"?\\s*\\.\\s*)?(?:"|\\$\\{\\s*)?(?:[\\w$]+\\.)?(?:${names})\\b`;
  const statement = new RegExp(
    `\\b(insert\\s+into|delete\\s+from|merge\\s+into|truncate(?:\\s+table)?|update|copy)\\s+${table}`,
    "gi",
  );
  for (const m of source.matchAll(statement)) say(m.index, `writes "${m[0]}"`);
  // Under another name nothing above would see it.
  for (const m of source.matchAll(
    new RegExp(
      `import\\s*\\{[^}]*\\b(?:${Object.keys(TABLES).join("|")})\\s+as\\s`,
      "g",
    ),
  ))
    say(m.index, `renames a table: "${m[0]}"`);
  return found;
}

/** Whether a `.set(…)` names its columns, and none the evidence is made of. */
function leavesEvidence(after: string): boolean {
  const open = /^\s*\.set\(/.exec(after)?.[0].length;
  if (open === undefined) return false;
  let end = open;
  for (let depth = 1; depth > 0 && end < after.length; end++) {
    if (after[end] === "(") depth++;
    if (after[end] === ")") depth--;
  }
  const given = after.slice(open, end - 1);
  return (
    given.includes("{") &&
    !given.includes("...") &&
    !/(?<![.\w])(id|projectId|issueId|authorId|createdAt)\s*(:|,|\})/.test(
      given,
    )
  );
}

/** Whether the call is on a database, and not `map.delete(key)`. */
function isDatabase(source: string, at: number): boolean {
  const before = source.slice(0, at).trimEnd();
  return /(db|tx|system|dst|src|database)(\(\))?$/i.test(before);
}

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts"))
  .map((file) => file.split(sep).join("/"));

describe("what the insights are counted from is written in one place", () => {
  it("finds no other write in the source", () => {
    expect(files.length).toBeGreaterThan(100);
    const found = files
      .filter((file) => !ALLOWED.some((dir) => file.startsWith(dir)))
      .flatMap((file) =>
        trespasses(readFileSync(join(SRC, file), "utf8"), file),
      );
    expect(found).toEqual([]);
  });

  it("still finds the ones that are allowed", () => {
    // Were the patterns to go stale, the test above would pass on anything.
    const found = files
      .filter((file) => ALLOWED.some((dir) => file.startsWith(dir)))
      .flatMap((file) =>
        trespasses(readFileSync(join(SRC, file), "utf8"), file),
      );
    const does = (what: string) => found.some((line) => line.includes(what));
    for (const table of ["issueEvents", "comments", "revisions"]) {
      expect(does(`inserts ${table}`), table).toBe(true);
    }
    expect(does("inserts issueHistories")).toBe(true);
    expect(does("insert into ${activityEvidence")).toBe(true);
    expect(does("insert into issue_events")).toBe(true);
    expect(does("deletes comments")).toBe(true);
  });

  it.each([
    "await tx.insert(issueEvents).values({})",
    "await tx\n    .insert(\n      issueEvents,\n    )\n    .values(rows)",
    "await db.delete(comments).where(x)",
    "await tx.delete(schema.revisions)",
    "await tx.update(issueEvents).set({ payload })",
    "await tx.update(comments).set({ body, createdAt: then })",
    "await tx.update(comments).set(patch)",
    "await tx.update(comments).set({ body, createdAt })",
    "await tx.update(comments).set({ ...patch })",
    "await tx.insert(table).values(rows)",
    "sql`insert into issue_events (id) values (1)`",
    "sql`INSERT INTO ${issueEvents} (id) values (1)`",
    'sql`delete from "comments" where id = 1`',
    "sql`delete\n from public.revisions`",
    "sql`update only ${projectSchema.issueEvents} set payload = null`",
    "sql`truncate comments`",
    "sql`insert into activity_evidence select 1`",
    'import { issueEvents as log } from "../db/project-schema.ts"',
  ])("would refuse %j", (source) => {
    expect(trespasses(source, "x.ts")).toHaveLength(1);
  });

  it.each([
    "await tx.update(comments).set({ body, editedAt: new Date() })",
    "await tx.update(comments).set({ resolvedAt: now, resolvedBy: actor.id })",
    "await tx.update(comments).set(on ? { hiddenAt: new Date() } : { hiddenAt: null })",
    "await tx.insert(issues).values({})",
    "seen.delete(comment)",
    "sql`select 1 from issue_events`",
  ])("lets %j through", (source) => {
    expect(trespasses(source, "x.ts")).toEqual([]);
  });

  it("knows the schema by the names it looks for", () => {
    for (const table of Object.keys(TABLES)) expect(KNOWN).toContain(table);
    expect(relative(SRC, join(SRC, "services"))).toBe("services");
  });
});
