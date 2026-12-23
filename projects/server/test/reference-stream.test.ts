import type { MemberRole } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";
import { openFeed } from "./watchers-helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Caller = Awaited<ReturnType<typeof addUserWithToken>>;
type Change = {
  entity: string;
  id: number;
  action: string;
  issue_number?: number;
  project: string;
};

const HERE = "quoted";
const SOURCE = "quoting";

/**
 * T-1058. The streams announce a reference to exactly the readers whose
 * timeline shows it: those who can read the card it was written on.
 */
describe.each(PLACEMENTS)("references on the streams (%s)", (placement) => {
  let t: TestApp;
  let cookie: string;
  /** Reads the quoted project alone. */
  let reader: Caller;
  /** Reads both. */
  let both: Caller;
  /** A guest of the quoted project. */
  let guest: Caller;
  let labels = 0;

  const send = (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) =>
    t.app.request(`/api${path}`, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function seat(slug: string, who: Caller, role: MemberRole | null) {
    const path = `/projects/${slug}/members/${who.user.id}`;
    const res = await (role === null
      ? send("DELETE", path, { cookie })
      : send("PUT", path, { cookie }, { role }));
    expect(res.status).toBe(204);
  }

  async function open(
    slug: string,
    body = "",
    headers: Record<string, string> = { cookie },
  ) {
    const res = await send("POST", `/projects/${slug}/issues`, headers, {
      title: "a card",
      body,
    });
    expect(res.status).toBe(201);
    return (await json(res)).number as number;
  }

  async function say(slug: string, number: number, body: string) {
    const res = await send(
      "POST",
      `/projects/${slug}/issues/${number}/comments`,
      { cookie },
      { body },
    );
    expect(res.status).toBe(201);
    return (await json(res)).id as number;
  }

  /**
   * What `who`'s stream carries of `act`, up to a label made after it, which
   * every member is sent. Not an entry on the card: a comment and an event
   * may share an id.
   */
  async function during(
    who: Caller,
    path: string,
    act: () => Promise<unknown>,
  ): Promise<Change[]> {
    const feed = await openFeed(t, `/api${path}`, who.headers);
    try {
      await act();
      labels += 1;
      const made = await send(
        "POST",
        `/projects/${HERE}/labels`,
        { cookie },
        { name: `mark-${labels}`, color: "#123456" },
      );
      expect(made.status).toBe(201);
      const last = (await json(made)).id as number;
      const seen: Change[] = [];
      for (;;) {
        const change = (await feed.nextChange()) as Change;
        if (change.entity === "label" && change.id === last) return seen;
        seen.push(change);
      }
    } finally {
      feed.abort();
    }
  }

  /** The entries `who` reads on the card, by id. */
  async function shown(who: Caller, number: number): Promise<Set<number>> {
    const res = await send(
      "GET",
      `/projects/${HERE}/issues/${number}/timeline?limit=100`,
      who.headers,
    );
    expect(res.status).toBe(200);
    return new Set(
      (await json(res)).items.map((item: { id: number }) => item.id),
    );
  }

  const about = (changes: Change[], number: number) =>
    changes.filter(
      (c) =>
        c.entity === "timeline" &&
        c.project === HERE &&
        c.issue_number === number,
    );

  beforeAll(async () => {
    t = await makeTestApp(placement);
    cookie = await t.login();
    for (const slug of [HERE, SOURCE]) {
      const res = await send(
        "POST",
        "/projects",
        { cookie },
        { slug, name: slug },
      );
      expect(res.status).toBe(201);
    }
    reader = await addUserWithToken(t.ctx, "quoted-reader");
    both = await addUserWithToken(t.ctx, "both-reader");
    guest = await addUserWithToken(t.ctx, "quoted-guest");
    await seat(HERE, reader, "reader");
    await seat(HERE, both, "reader");
    await seat(SOURCE, both, "reader");
    await seat(HERE, guest, "guest");
  });

  afterAll(async () => {
    t.ctx.watchers.dispose();
    await t.cleanup();
  });

  const STREAMS = [
    ["the user stream", "/events"],
    ["the user stream with the inbox", "/events?inbox=1"],
    ["the project stream", `/projects/${HERE}/events`],
  ] as const;

  for (const [name, path] of STREAMS) {
    it(`${name} announces a reference from another project to its readers only`, async () => {
      const target = await open(HERE);
      const elsewhere = await open(SOURCE);
      const write = async () => {
        // From a body, a comment, and an edit of each.
        const card = await open(SOURCE, `see ${HERE}#${target}`);
        await say(SOURCE, elsewhere, `see ${HERE}#${target}`);
        await send(
          "PATCH",
          `/projects/${SOURCE}/issues/${card}`,
          { cookie },
          { body: `again ${HERE}#${target}` },
        );
      };
      expect(about(await during(reader, path, write), target)).toEqual([]);

      const told = about(await during(both, path, write), target);
      expect(told.length).toBeGreaterThan(0);
      const theirs = await shown(both, target);
      for (const change of told) {
        expect(theirs.has(change.id)).toBe(true);
        // What the event was written on stays in the process.
        expect(Object.keys(change).sort()).toEqual(
          [
            "action",
            "entity",
            "id",
            "issue_number",
            "project",
            ...(path.includes("inbox") ? ["inbox_row"] : []),
          ].sort(),
        );
      }
    });

    it(`${name} follows a membership of the other project as it changes`, async () => {
      const target = await open(HERE);
      const mention = () => open(SOURCE, `see ${HERE}#${target}`);
      const left = await during(both, path, async () => {
        await seat(SOURCE, both, null);
        await mention();
      });
      expect(about(left, target)).toEqual([]);
      const joined = await during(both, path, async () => {
        await seat(SOURCE, both, "reader");
        await mention();
      });
      expect(about(joined, target)).toHaveLength(1);
    });

    it(`${name} tells a guest of references from its own cards only`, async () => {
      const own = await open(HERE, "", guest.headers);
      const hidden = await during(guest, path, () => open(HERE, `see #${own}`));
      expect(about(hidden, own)).toEqual([]);

      const mine = await during(guest, path, () =>
        open(HERE, `see #${own}`, guest.headers),
      );
      const told = about(mine, own);
      expect(told).toHaveLength(1);
      expect((await shown(guest, own)).has(told[0]?.id as number)).toBe(true);
    });
  }
});
