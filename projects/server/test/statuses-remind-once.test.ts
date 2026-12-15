import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type StatusRow = {
  id: number;
  name: string;
  category: "open" | "closed";
  remind_once: boolean;
};

describe("a status's remind_once T-1001", () => {
  let t: TestApp;
  let cookie: string;
  const SLUG = "remind-statuses";
  const headers = () => ({ "content-type": "application/json", cookie });

  async function statuses(): Promise<StatusRow[]> {
    const res = await t.app.request(`/api/projects/${SLUG}/statuses`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    return json(res);
  }

  async function byName(name: string): Promise<StatusRow> {
    const row = (await statuses()).find((s) => s.name === name);
    if (!row) throw new Error(`no status ${name}`);
    return row;
  }

  async function create(body: Record<string, unknown>): Promise<StatusRow> {
    const res = await t.app.request(`/api/projects/${SLUG}/statuses`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(201);
    return json(res);
  }

  async function patch(
    id: number,
    body: Record<string, unknown>,
  ): Promise<StatusRow> {
    const res = await t.app.request(`/api/projects/${SLUG}/statuses/${id}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return json(res);
  }

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    const res = await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug: SLUG, name: SLUG }),
    });
    expect(res.status).toBe(201);
  });

  afterAll(async () => t.cleanup());

  it("seeds a new project with only Backlog reminding once", async () => {
    const rows = await statuses();
    expect(
      Object.fromEntries(rows.map((s) => [s.name, s.remind_once])),
    ).toEqual({
      Backlog: true,
      Todo: false,
      Next: false,
      "In Progress": false,
      "Ready to Ship": false,
      Shipped: false,
      Done: false,
      Invalid: false,
    });
  });

  it("stores what a create sends, false when it sends nothing", async () => {
    expect(
      (await create({ name: "Plain", category: "open" })).remind_once,
    ).toBe(false);
    expect(
      (await create({ name: "Later", category: "open", remind_once: true }))
        .remind_once,
    ).toBe(true);
    // Kept as sent on a closed status, where it does nothing until the
    // category goes back to open.
    expect(
      (await create({ name: "Parked", category: "closed", remind_once: true }))
        .remind_once,
    ).toBe(true);
    expect((await byName("Parked")).remind_once).toBe(true);
  });

  it("changes only what a patch names", async () => {
    const todo = await byName("Todo");
    const on = await patch(todo.id, { remind_once: true });
    expect(on).toMatchObject({
      name: "Todo",
      category: "open",
      remind_once: true,
    });

    const closed = await patch(todo.id, { category: "closed" });
    expect(closed).toMatchObject({ category: "closed", remind_once: true });
    const reopened = await patch(todo.id, { category: "open" });
    expect(reopened).toMatchObject({ category: "open", remind_once: true });

    const off = await patch(todo.id, { remind_once: false });
    expect(off.remind_once).toBe(false);
    expect((await byName("Todo")).remind_once).toBe(false);
  });

  it("travels with the status embedded in every card", async () => {
    const backlog = await byName("Backlog");
    const created = await t.app.request(`/api/projects/${SLUG}/issues`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title: "parked", status_id: backlog.id }),
    });
    expect(created.status).toBe(201);
    const card = await json(created);
    expect(card.status).toMatchObject({ name: "Backlog", remind_once: true });

    const list = await t.app.request(`/api/projects/${SLUG}/issues`, {
      headers: { cookie },
    });
    const item = (await json(list)).items.find(
      (i: { number: number }) => i.number === card.number,
    );
    expect(item.status.remind_once).toBe(true);

    const single = await t.app.request(
      `/api/projects/${SLUG}/issues/${card.number}`,
      { headers: { cookie } },
    );
    expect((await json(single)).status.remind_once).toBe(true);
  });
});
