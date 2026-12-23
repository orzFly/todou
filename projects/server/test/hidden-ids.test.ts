import type { MemberRole } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addUserWithToken,
  makeTestApp,
  PLACEMENTS,
  type TestApp,
} from "./helpers.ts";
import { agent } from "./watchers-helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Who = Record<string, string>;
type Seed = { number: number; comment: number; attachment: number };

/** An id and a card number nobody used, whose answer everything else must be. */
const NEVER = 9_999_999;

const observe = async (res: Response) => ({
  status: res.status,
  body: await res.text(),
  headers: [...res.headers.entries()],
});

/**
 * T-1052. What a caller may not see answers, byte for byte, as an id nobody
 * ever used — whichever route names it, and whatever the reason it is hidden:
 * somebody else's card for a guest, a card in the trash, one that moved away.
 */
describe.each(PLACEMENTS)("hidden ids (%s placement)", (placement) => {
  let t: TestApp;
  let admin: Who;
  let guest: Who;
  let outsider: Who;
  let reader: Who;
  let writer: Who;
  const P = "here";
  const ELSEWHERE = "elsewhere";

  let live: Seed;
  let trashed: Seed;
  let moved: Seed;
  /** Moved away as well, and its comment deleted where it went. */
  let emptied: Seed;
  let own: Seed;
  let ownMoved: Seed;
  let draft = 0;

  const send = (method: string, path: string, who: Who, body?: unknown) =>
    t.app.request(`/api${path}`, {
      method,
      redirect: "manual",
      headers: {
        ...who,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function upload(number: number, who: Who, asDraft = false) {
    const form = new FormData();
    form.set("file", new File(["bytes"], "shot.txt"));
    form.set("issue_number", String(number));
    if (asDraft) form.set("draft", "true");
    const res = await t.app.request(`/api/projects/${P}/attachments`, {
      method: "POST",
      headers: who,
      body: form,
    });
    expect(res.status).toBe(201);
    return (await json(res)).id as number;
  }

  async function seed(who: Who, title: string): Promise<Seed> {
    const card = await send("POST", `/projects/${P}/issues`, who, { title });
    expect(card.status).toBe(201);
    const number = (await json(card)).number as number;
    const comment = await send(
      "POST",
      `/projects/${P}/issues/${number}/comments`,
      who,
      { body: `on ${title}` },
    );
    expect(comment.status).toBe(201);
    return {
      number,
      comment: (await json(comment)).id,
      attachment: await upload(number, who),
    };
  }

  async function move(card: Seed): Promise<number> {
    const res = await send(
      "POST",
      `/projects/${P}/issues/${card.number}/move`,
      admin,
      { to_project: ELSEWHERE },
    );
    expect(res.status).toBe(200);
    return (await json(res)).moved_to.number;
  }

  /** Every path in `hidden` answers exactly what `never` does. */
  async function likeNever(
    who: Who,
    never: string,
    hidden: string[],
    methods: string[] = ["GET", "HEAD"],
  ) {
    for (const method of methods) {
      const baseline = await observe(await send(method, never, who));
      for (const path of hidden) {
        expect(
          await observe(await send(method, path, who)),
          `${method} ${path}`,
        ).toEqual(baseline);
      }
    }
  }

  const bare = (id: number) => `/projects/${P}/comments/${id}`;
  const onCard = (number: number, id: number) =>
    `/projects/${P}/issues/${number}/comments/${id}`;
  const file = (id: number, tail = "") =>
    `/projects/${P}/attachments/${id}${tail}`;
  const FILE_TAILS = [
    "",
    "/download",
    "/download/shot.txt",
    "/view",
    "/view/shot.txt",
    "/raw",
    "/raw/shot.txt",
  ];

  beforeAll(async () => {
    // With the image proxy on, so that its route has something to refuse.
    t = await makeTestApp(placement, {
      publicOrigin: "https://todou.test",
      extraToml:
        '[external_content.image_proxy]\norigin = "https://img.todou.test"',
    });
    admin = { cookie: await t.login() };
    for (const slug of [P, ELSEWHERE]) {
      const res = await send("POST", "/projects", admin, { slug, name: slug });
      expect(res.status).toBe(201);
    }
    const seat = async (login: string, role: MemberRole) => {
      const added = await addUserWithToken(t.ctx, login);
      const res = await send(
        "PUT",
        `/projects/${P}/members/${added.user.id}`,
        admin,
        { role },
      );
      expect(res.status).toBe(204);
      return added.headers;
    };
    outsider = (await addUserWithToken(t.ctx, "an-outsider")).headers;
    guest = await seat("one-guest", "guest");
    reader = await seat("one-reader", "reader");
    writer = await seat("one-writer", "writer");

    live = await seed(admin, "live");
    draft = await upload(live.number, admin, true);
    trashed = await seed(admin, "trashed");
    moved = await seed(admin, "moved");
    emptied = await seed(admin, "emptied");
    own = await seed(guest, "the guest's own");
    ownMoved = await seed(guest, "the guest's own, moved");

    await move(moved);
    await move(ownMoved);
    const there = await move(emptied);
    const { items } = await json(
      await send(
        "GET",
        `/projects/${ELSEWHERE}/issues/${there}/timeline?limit=100`,
        admin,
      ),
    );
    const arrived = items.find((i: { type: string }) => i.type === "comment");
    expect(
      (
        await send(
          "DELETE",
          `/projects/${ELSEWHERE}/issues/${there}/comments/${arrived.id}`,
          admin,
        )
      ).status,
    ).toBe(204);
    expect(
      (await send("DELETE", `/projects/${P}/issues/${trashed.number}`, admin))
        .status,
    ).toBe(204);
  });

  afterAll(async () => {
    t.ctx.watchers.dispose();
    await t.cleanup();
  });

  const hiddenFromGuest = () => [live, trashed, moved, emptied];

  it("a comment by id alone, for a guest", async () => {
    await likeNever(
      guest,
      bare(NEVER),
      hiddenFromGuest().map((card) => bare(card.comment)),
    );
    expect((await send("GET", bare(own.comment), guest)).status).toBe(200);
  });

  it("a comment under a card that is not the guest's", async () => {
    const ids = [...hiddenFromGuest().map((card) => card.comment), NEVER];
    for (const tail of ["", "/revisions"]) {
      await likeNever(
        guest,
        `${onCard(NEVER, NEVER)}${tail}`,
        hiddenFromGuest().flatMap((card) =>
          ids.map((id) => `${onCard(card.number, id)}${tail}`),
        ),
      );
    }
  });

  it("someone else's comment under the guest's own card, moved or not", async () => {
    for (const card of [own, ownMoved]) {
      for (const tail of ["", "/revisions"]) {
        await likeNever(
          guest,
          `${onCard(card.number, NEVER)}${tail}`,
          hiddenFromGuest().map(
            (other) => `${onCard(card.number, other.comment)}${tail}`,
          ),
        );
      }
    }
    // Their own still say where they went, or are simply there.
    expect(
      (await send("GET", onCard(own.number, own.comment), guest)).status,
    ).toBe(200);
    const gone = await send(
      "GET",
      onCard(ownMoved.number, ownMoved.comment),
      guest,
    );
    expect(gone.status).toBe(410);
  });

  it("an attachment, for a guest", async () => {
    const ids = [...hiddenFromGuest().map((card) => card.attachment), draft];
    for (const tail of [...FILE_TAILS, "/references"]) {
      await likeNever(
        guest,
        file(NEVER, tail),
        ids.map((id) => file(id, tail)),
      );
      expect(
        (await send("GET", file(own.attachment, tail), guest)).status,
        tail,
      ).toBe(200);
    }
    await likeNever(
      guest,
      file(NEVER),
      ids.map((id) => file(id)),
      ["DELETE"],
    );
  });

  it("what hangs off a card in the trash, for the other members", async () => {
    for (const who of [reader, writer]) {
      await likeNever(who, bare(NEVER), [bare(trashed.comment)]);
      for (const tail of FILE_TAILS) {
        await likeNever(who, file(NEVER, tail), [
          file(trashed.attachment, tail),
          file(draft, tail),
        ]);
      }
    }
    await likeNever(writer, file(NEVER, "/references"), [
      file(trashed.attachment, "/references"),
    ]);
    await likeNever(
      writer,
      file(NEVER),
      [file(trashed.attachment)],
      ["DELETE"],
    );
    // The admin can put the card back, so it still reads what hangs off it.
    expect((await send("GET", bare(trashed.comment), admin)).status).toBe(200);
    expect((await send("GET", file(trashed.attachment), admin)).status).toBe(
      200,
    );
  });

  it("every other route that names a card by its number", async () => {
    const question = { answers: [{ key: "q1", selected: [0] }] };
    const push = { files: [{ path: "a.md", body: "# a" }], message: "v1" };
    const routes: Array<[string, (n: number) => string, unknown?]> = [
      ["GET", (n) => `issues/${n}`],
      ["PATCH", (n) => `issues/${n}`, { title: "renamed" }],
      ["DELETE", (n) => `issues/${n}`],
      ["POST", (n) => `issues/${n}/restore`],
      ["GET", (n) => `issues/${n}/timeline`],
      ["GET", (n) => `issues/${n}/references`],
      ["GET", (n) => `issues/${n}/revisions`],
      ["GET", (n) => `issues/${n}/questions`],
      ["POST", (n) => `issues/${n}/comments`, { body: "hello" }],
      [
        "POST",
        (n) => `issues/${n}/commands`,
        { commands: [{ type: "status", status_id: 1 }] },
      ],
      [
        "POST",
        (n) => `issues/${n}/comments/hide`,
        { comment_ids: [trashed.comment], hidden: true },
      ],
      ["PATCH", (n) => `issues/${n}/comments/${live.comment}`, { body: "x" }],
      ["DELETE", (n) => `issues/${n}/comments/${live.comment}`],
      ["POST", (n) => `issues/${n}/comments/${live.comment}/answers`, question],
      [
        "POST",
        (n) => `issues/${n}/comments/${live.comment}/questions/withdraw`,
        {},
      ],
      ["GET", (n) => `issues/${n}/metadata?namespace=orch`],
      ["GET", (n) => `issues/${n}/metadata/namespaces`],
      [
        "PATCH",
        (n) => `issues/${n}/metadata`,
        { entries: [{ namespace: "orch", key: "k", value: "v" }] },
      ],
      ["GET", (n) => `issues/${n}/spec`],
      ["GET", (n) => `issues/${n}/spec/files?version=1`],
      ["GET", (n) => `issues/${n}/spec/comments`],
      ["POST", (n) => `issues/${n}/spec/push`, push],
      ["POST", (n) => `issues/${n}/spec/withdraw`, { version: 1 }],
      [
        "POST",
        (n) => `issues/${n}/spec/reviews`,
        { version: 1, verdict: "approve" },
      ],
      [
        "POST",
        (n) => `issues/${n}/spec/comments/resolve`,
        { comment_ids: [live.comment] },
      ],
      ["POST", (n) => `issues/${n}/blocked-by`, { ref: `#${live.number}` }],
      ["POST", (n) => `issues/${n}/blocks`, { ref: `#${live.number}` }],
      ["DELETE", (n) => `issues/${n}/blocked-by/1`],
      ["DELETE", (n) => `issues/${n}/blocks/1`],
      ["PUT", (n) => `issues/${n}/read`, {}],
      ["PUT", (n) => `issues/${n}/mute`, { mode: "forever" }],
      ["DELETE", (n) => `issues/${n}/mute`],
      ["PUT", (n) => `issues/${n}/watch`],
      ["DELETE", (n) => `issues/${n}/watch`],
      ["GET", (n) => `attachments?issue_number=${n}`],
      ["GET", (n) => `attachments/deleted?issue_number=${n}`],
      ["POST", (n) => `issues/${n}/move`, { to_project: ELSEWHERE }],
    ];
    for (const [who, hidden] of [
      [guest, hiddenFromGuest().map((card) => card.number)],
      [writer, [trashed.number]],
    ] as const) {
      for (const [method, path, body] of routes) {
        const ask = async (n: number) =>
          observe(
            await send(
              method,
              `/projects/${P}/${path(n)}`,
              // A watch is an agent session's to set.
              { ...who, ...agent("hidden-s1") },
              body,
            ),
          );
        const baseline = await ask(NEVER);
        // Decided by the card or the role, not by a body that fails first.
        // Taking back a watch that was never set is the one 204.
        expect([204, 403, 404], `${method} ${path(NEVER)}`).toContain(
          baseline.status,
        );
        for (const n of hidden) {
          expect(await ask(n), `${method} ${path(n)}`).toEqual(baseline);
        }
      }
      // Named by a write to a card the caller does hold.
      const naming = async (n: number) =>
        observe(
          await send(
            "POST",
            `/projects/${P}/issues/${live.number}/blocked-by`,
            who,
            { ref: `#${n}` },
          ),
        );
      const baseline = await naming(NEVER);
      for (const n of hidden) {
        expect(await naming(n), `blocked-by #${n}`).toEqual(baseline);
      }
    }
  });

  describe("a text whose outside images are asked for", () => {
    type Source = Record<string, unknown>;
    const sign = async (who: Who, project: string, ...sources: Source[]) =>
      observe(
        await send("POST", `/projects/${project}/external-image-urls`, who, {
          in: sources,
          urls: ["https://pics.example/a.png"],
        }),
      );
    const issue = (n: number) => ({ kind: "issue", issue: n });
    const comment = (n: number, id: number) => ({
      kind: "comment",
      issue: n,
      comment: id,
    });
    const spec = (n: number) => ({
      kind: "spec",
      issue: n,
      version: 1,
      path: "design.md",
    });
    const attached = (id: number) => ({ kind: "attachment", attachment: id });

    it("in a project the caller does not belong to", async () => {
      const absent = await sign(outsider, "never-a-project", issue(1));
      expect(absent.status).toBe(404);
      expect(JSON.parse(absent.body).error.message).toBe("project not found");
      for (const source of [
        issue(live.number),
        issue(moved.number),
        issue(trashed.number),
        issue(NEVER),
        comment(live.number, live.comment),
        comment(moved.number, moved.comment),
        spec(live.number),
        attached(live.attachment),
        attached(moved.attachment),
        attached(NEVER),
      ]) {
        for (const project of [P, ELSEWHERE]) {
          expect(
            await sign(outsider, project, source),
            JSON.stringify(source),
          ).toEqual(absent);
        }
      }
    });

    it("on a card the caller may not see", async () => {
      for (const [who, hidden] of [
        [guest, hiddenFromGuest()],
        [writer, [trashed]],
      ] as const) {
        const like = async (never: Source[], ...asked: Source[][]) => {
          const baseline = await sign(who, P, ...never);
          expect(baseline.status).toBe(404);
          for (const sources of asked) {
            expect(
              await sign(who, P, ...sources),
              JSON.stringify(sources),
            ).toEqual(baseline);
          }
        };
        await like([issue(NEVER)], ...hidden.map((c) => [issue(c.number)]));
        await like(
          [comment(NEVER, NEVER)],
          ...hidden.map((c) => [comment(c.number, c.comment)]),
        );
        await like([spec(NEVER)], ...hidden.map((c) => [spec(c.number)]));
        await like(
          [attached(NEVER)],
          ...hidden.map((c) => [attached(c.attachment)]),
        );
        // Of two that are refused, the first named is the one spoken of.
        await like(
          [attached(NEVER), issue(NEVER)],
          ...hidden.map((c) => [attached(c.attachment), issue(NEVER)]),
        );
        await like(
          [issue(NEVER), attached(NEVER)],
          ...hidden.map((c) => [issue(NEVER), attached(c.attachment)]),
        );
      }
    });

    it("still says what is missing to a member, and signs their own", async () => {
      const said = async (source: Source) =>
        JSON.parse((await sign(reader, P, source)).body).error.message;
      expect(await said(issue(NEVER))).toBe("issue not found");
      expect(await said(comment(live.number, NEVER))).toBe("comment not found");
      expect(await said(attached(NEVER))).toBe("attachment not found");
      expect((await sign(guest, P, issue(own.number))).status).toBe(200);
      expect((await sign(reader, P, issue(live.number))).status).toBe(200);
    });
  });

  it("a card in the trash named among several", async () => {
    const bulk = async (number: number) =>
      observe(
        await send("POST", `/projects/${P}/issues/bulk`, writer, {
          numbers: [live.number, number],
          commands: [{ type: "status", status_id: 1 }],
        }),
      );
    const said = (seen: { status: number; body: string }, number: number) => ({
      status: seen.status,
      body: seen.body.replaceAll(String(number), "N"),
    });
    expect(said(await bulk(trashed.number), trashed.number)).toEqual(
      said(await bulk(NEVER), NEVER),
    );
  });

  it("members still hear what is missing, and that a card moved", async () => {
    const message = async (path: string) =>
      (await json(await send("GET", path, reader))).error.message;
    expect(await message(bare(NEVER))).toBe("comment not found");
    expect(await message(onCard(live.number, NEVER))).toBe("comment not found");
    expect(await message(onCard(NEVER, NEVER))).toBe("issue not found");
    expect(await message(file(NEVER))).toBe("attachment not found");
    // Gone from where it was, and nothing at the address it went to.
    expect(await message(bare(emptied.comment))).toBe("comment not found");
    expect((await send("GET", bare(moved.comment), reader)).status).toBe(410);
    expect((await send("GET", file(moved.attachment), reader)).status).toBe(
      410,
    );
  });
});
