import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addUserWithToken,
  makeTestApp,
  settleInsights,
  type TestApp,
} from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (response: Response): Promise<any> => response.json();
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;

// PGlite serves one transaction at a time, so only a real server can let two
// meet on a card. The other one is held open from outside, and the request is
// seen waiting for it before it is let go: nothing here goes by a timer.
describe.skipIf(!PG_URL)("commands beside another write (T-1120)", () => {
  let t: TestApp;
  let holder: pg.Client;
  let observer: pg.Client;
  let headers: Record<string, string>;
  let labelId: number;
  let next: { id: number };
  const slug = `commands-pg-${Date.now().toString(36)}`;

  const post = (path: string, body: unknown) =>
    Promise.resolve(
      t.app.request(`/api/projects${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  const get = async (path: string) =>
    json(await t.app.request(`/api/projects/${slug}${path}`, { headers }));

  beforeAll(async () => {
    t = await makeTestApp("shared", { systemUrl: PG_URL });
    holder = new pg.Client({ connectionString: PG_URL });
    observer = new pg.Client({ connectionString: PG_URL });
    await holder.connect();
    await observer.connect();
    const author = await addUserWithToken(t.ctx, `${slug}-author`);
    headers = { ...author.headers, "content-type": "application/json" };
    expect((await post("", { slug, name: "Commands" })).status).toBe(201);
    labelId = (
      await json(
        await post(`/${slug}/labels`, { name: "area:web", color: "#3b82f6" }),
      )
    ).id;
    const statuses: { id: number; name: string }[] = await get("/statuses");
    next = statuses.find((s) => s.name === "In Progress") as { id: number };
  });

  afterAll(async () => {
    await holder?.end();
    await observer?.end();
    await t?.cleanup();
  });

  const waitsForLock = () =>
    expect
      .poll(async () => {
        const { rows } = await observer.query<{ count: string }>(`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND cardinality(pg_blocking_pids(pid)) > 0`);
        return Number(rows[0]?.count);
      })
      .toBe(1);

  it.each([
    ["one card", (n: number) => `/${n}/commands`],
    ["several", () => "/bulk"],
  ])("a label put on %s leaves a status changed meanwhile", async (_, path) => {
    const card = await json(await post(`/${slug}/issues`, { title: "Card" }));
    await holder.query("BEGIN");
    await holder.query("UPDATE issues SET status_id = $1 WHERE id = $2", [
      next.id,
      card.id,
    ]);
    const url = path(card.number);
    const labelled = post(`/${slug}/issues${url}`, {
      ...(url === "/bulk" ? { numbers: [card.number] } : {}),
      commands: [{ type: "label_add", label_id: labelId }],
    });
    await waitsForLock();
    await holder.query("COMMIT");
    expect((await labelled).status).toBe(200);
    const after = await get(`/issues/${card.number}`);
    expect(after.labels.map((l: { id: number }) => l.id)).toEqual([labelId]);
    expect(after.status.id).toBe(next.id);
    // The change of status was written by hand, without its event.
    await settleInsights(t.ctx);
  });
});
