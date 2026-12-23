import { MACRO_LIST_MAX } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { macros } from "../src/db/system-schema.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Who = "owner" | "other" | "reader" | "reporter" | "writer" | "outsider";

/**
 * Macros (T-1002). One placement: they live in the system tier, which no
 * placement mode moves.
 */
describe("macros", () => {
  let t: TestApp;
  let cookie: string;
  const A = "macro-a";
  const B = "macro-b";
  const HIDDEN = "macro-hidden";
  const ids: Record<string, number> = {};
  const tokens = {} as Record<Who, string>;

  const req = (
    who: Who | "admin",
    path: string,
    init: { method?: string; body?: unknown } = {},
  ) =>
    t.app.request(`/api${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        ...(who === "admin" ? { cookie } : { authorization: tokens[who] }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

  const comment = (name: string, extra: Record<string, unknown> = {}) => ({
    kind: "comment",
    name,
    body: `${name}\n/approve`,
    ...extra,
  });

  const createProject = async (slug: string) => {
    const res = await req("admin", "/projects", {
      method: "POST",
      body: { slug, name: slug.toUpperCase() },
    });
    expect(res.status).toBe(201);
    ids[slug] = (await json(res)).id;
  };

  const addMember = async (slug: string, who: Who, role: string) => {
    const userId = ids[who] as number;
    const res = await req("admin", `/projects/${slug}/members/${userId}`, {
      method: "PUT",
      body: { role },
    });
    expect(res.status).toBe(204);
  };

  beforeAll(async () => {
    t = await makeTestApp("shared");
    cookie = await t.login();
    for (const slug of [A, B, HIDDEN]) await createProject(slug);
    for (const who of [
      "owner",
      "other",
      "reader",
      "reporter",
      "writer",
      "outsider",
    ] as const) {
      const added = await addUserWithToken(t.ctx, `${who}-of-macros`);
      tokens[who] = added.headers.authorization;
      ids[who] = added.user.id;
    }
    await addMember(A, "owner", "writer");
    await addMember(B, "owner", "reader");
    await addMember(A, "other", "writer");
    await addMember(A, "reader", "reader");
    await addMember(A, "reporter", "reporter");
    await addMember(A, "writer", "writer");
  });

  afterAll(async () => {
    await t.cleanup();
  });

  describe("a person's own", () => {
    it("creates, edits, moves between projects and deletes", async () => {
      const created = await req("owner", "/me/macros", {
        method: "POST",
        body: comment("LGTM"),
      });
      expect(created.status).toBe(201);
      const macro = await json(created);
      expect(macro).toMatchObject({
        kind: "comment",
        project: null,
        personal: true,
        name: "LGTM",
        title: null,
        body: "LGTM\n/approve",
        position: 0,
      });

      const moved = await req("owner", `/me/macros/${macro.id}`, {
        method: "PATCH",
        body: { project_id: ids[A], name: "  LGTM in A  " },
      });
      expect(moved.status).toBe(200);
      expect(await json(moved)).toMatchObject({
        name: "LGTM in A",
        project: { id: ids[A], slug: A, name: "MACRO-A" },
        position: 0,
      });

      const back = await req("owner", `/me/macros/${macro.id}`, {
        method: "PATCH",
        body: { project_id: null, body: "fine" },
      });
      expect(await json(back)).toMatchObject({ project: null, body: "fine" });

      const deleted = await req("owner", `/me/macros/${macro.id}`, {
        method: "DELETE",
      });
      expect(deleted.status).toBe(204);
      expect(await json(await req("owner", "/me/macros"))).toEqual([]);
    });

    it("lists comment macros first, each kind in its own order, with its project", async () => {
      const make = async (body: Record<string, unknown>) =>
        json(await req("other", "/me/macros", { method: "POST", body }));
      const issue = await make({
        kind: "issue",
        name: "Weekly",
        title: "Weekly sync",
        body: "/label kind:chore",
      });
      const first = await make(comment("first"));
      const second = await make(comment("second", { project_id: ids[A] }));
      expect([issue.position, first.position, second.position]).toEqual([
        0, 0, 1,
      ]);

      const listed = await json(await req("other", "/me/macros"));
      expect(listed.map((m: { name: string }) => m.name)).toEqual([
        "first",
        "second",
        "Weekly",
      ]);
      expect(listed[1].project).toEqual({
        id: ids[A],
        slug: A,
        name: "MACRO-A",
      });
      expect(listed[2].title).toBe("Weekly sync");
    });

    it("answers 404 for someone else's macro and for a shared one", async () => {
      const theirs = await json(
        await req("other", "/me/macros", {
          method: "POST",
          body: comment("theirs"),
        }),
      );
      const shared = await json(
        await req("writer", `/projects/${A}/macros`, {
          method: "POST",
          body: comment("shared"),
        }),
      );
      for (const id of [theirs.id, shared.id]) {
        expect(
          (
            await req("owner", `/me/macros/${id}`, {
              method: "PATCH",
              body: { name: "mine now" },
            })
          ).status,
        ).toBe(404);
        expect(
          (await req("owner", `/me/macros/${id}`, { method: "DELETE" })).status,
        ).toBe(404);
      }
      const mine = await json(await req("owner", "/me/macros"));
      expect(mine.map((m: { id: number }) => m.id)).not.toContain(theirs.id);
      expect(mine.map((m: { id: number }) => m.id)).not.toContain(shared.id);
    });

    it("refuses a project its owner cannot read with 422", async () => {
      for (const project_id of [ids[HIDDEN], 999_999]) {
        const created = await req("owner", "/me/macros", {
          method: "POST",
          body: comment("nope", { project_id }),
        });
        expect(created.status).toBe(422);
      }
      const macro = await json(
        await req("owner", "/me/macros", {
          method: "POST",
          body: comment("ok", { project_id: ids[B] }),
        }),
      );
      expect(macro.project.slug).toBe(B);
      const moved = await req("owner", `/me/macros/${macro.id}`, {
        method: "PATCH",
        body: { project_id: ids[HIDDEN] },
      });
      expect(moved.status).toBe(422);
      await req("owner", `/me/macros/${macro.id}`, { method: "DELETE" });
    });

    // T-1054: a non-goal of docs/threat-model.md.
    it("goes on naming the project it is kept for once its owner has left", async () => {
      const slug = "macro-left";
      await createProject(slug);
      await addMember(slug, "owner", "reader");
      const macro = await json(
        await req("owner", "/me/macros", {
          method: "POST",
          body: comment("left behind", { project_id: ids[slug] }),
        }),
      );
      const removed = await req(
        "admin",
        `/projects/${slug}/members/${ids.owner}`,
        { method: "DELETE" },
      );
      expect(removed.status).toBe(204);
      const renamed = await req("admin", `/projects/${slug}`, {
        method: "PATCH",
        body: { slug: "macro-renamed", name: "Renamed since" },
      });
      expect(renamed.status).toBe(200);
      expect((await req("owner", `/projects/${ids[slug]}`)).status).toBe(404);

      const mine = await json(await req("owner", "/me/macros"));
      const kept = mine.find((m: { id: number }) => m.id === macro.id);
      expect(kept.project).toEqual({
        id: ids[slug],
        slug: "macro-renamed",
        name: "Renamed since",
      });
      await req("owner", `/me/macros/${macro.id}`, { method: "DELETE" });
    });

    it("keeps titles to issue macros and stores an empty one as null", async () => {
      const titled = await req("owner", "/me/macros", {
        method: "POST",
        body: comment("titled", { title: "Nope" }),
      });
      expect(titled.status).toBe(422);

      const issue = await json(
        await req("owner", "/me/macros", {
          method: "POST",
          body: { kind: "issue", name: "Bug", title: "  ", body: "/label bug" },
        }),
      );
      expect(issue.title).toBeNull();

      const plain = await json(
        await req("owner", "/me/macros", {
          method: "POST",
          body: comment("plain"),
        }),
      );
      const retitled = await req("owner", `/me/macros/${plain.id}`, {
        method: "PATCH",
        body: { title: "Nope" },
      });
      expect(retitled.status).toBe(422);
      const cleared = await req("owner", `/me/macros/${issue.id}`, {
        method: "PATCH",
        body: { title: "" },
      });
      expect((await json(cleared)).title).toBeNull();

      for (const id of [issue.id, plain.id]) {
        await req("owner", `/me/macros/${id}`, { method: "DELETE" });
      }
    });

    it("holds a list to its limit with 409", async () => {
      const system = t.ctx.router.system();
      await system.insert(macros).values(
        Array.from({ length: MACRO_LIST_MAX }, (_, position) => ({
          userId: ids.outsider as number,
          kind: "comment" as const,
          name: `m${position}`,
          body: "x",
          position,
        })),
      );
      const over = await req("outsider", "/me/macros", {
        method: "POST",
        body: comment("one too many"),
      });
      expect(over.status).toBe(409);
      // The limit is per kind.
      const issue = await req("outsider", "/me/macros", {
        method: "POST",
        body: { kind: "issue", name: "fine", body: "x" },
      });
      expect(issue.status).toBe(201);
    });

    it("reorders a whole list and refuses any other set of ids with 422", async () => {
      const made: number[] = [];
      for (const name of ["one", "two", "three"]) {
        made.push(
          (
            await json(
              await req("reader", "/me/macros", {
                method: "POST",
                body: comment(name),
              }),
            )
          ).id,
        );
      }
      const [one, two, three] = made as [number, number, number];
      const theirs = (
        await json(
          await req("other", "/me/macros", {
            method: "POST",
            body: comment("not yours"),
          }),
        )
      ).id;
      const order = (ids: number[]) =>
        req("reader", "/me/macros/order", {
          method: "PUT",
          body: { kind: "comment", ids },
        });

      for (const wrong of [
        [three, two],
        [three, two, one, theirs],
        [three, two, two],
        [three, two, theirs],
      ]) {
        expect((await order(wrong)).status).toBe(422);
      }

      const ordered = await order([three, one, two]);
      expect(ordered.status).toBe(200);
      expect(
        (await json(ordered)).map((m: { id: number; position: number }) => [
          m.id,
          m.position,
        ]),
      ).toEqual([
        [three, 0],
        [one, 1],
        [two, 2],
      ]);
      const listed = await json(await req("reader", "/me/macros"));
      expect(listed.map((m: { id: number }) => m.id)).toEqual([
        three,
        one,
        two,
      ]);
    });
  });

  describe("a project's shared ones", () => {
    it("lets a reader list them and a reporter change nothing", async () => {
      const shared = await json(
        await req("writer", `/projects/${A}/macros`, {
          method: "POST",
          body: comment("for everyone"),
        }),
      );
      expect(shared).toMatchObject({
        personal: false,
        project: { id: ids[A], slug: A, name: "MACRO-A" },
      });

      const listed = await req("reader", `/projects/${A}/macros`);
      expect(listed.status).toBe(200);
      expect((await json(listed)).map((m: { id: number }) => m.id)).toContain(
        shared.id,
      );
      expect((await req("outsider", `/projects/${A}/macros`)).status).toBe(404);

      for (const [method, path, body] of [
        ["POST", `/projects/${A}/macros`, comment("nope")],
        ["PATCH", `/projects/${A}/macros/${shared.id}`, { name: "nope" }],
        ["DELETE", `/projects/${A}/macros/${shared.id}`, undefined],
        [
          "PUT",
          `/projects/${A}/macros/order`,
          { kind: "comment", ids: [shared.id] },
        ],
      ] as const) {
        expect(
          (await req("reporter", path, { method, body })).status,
          `${method} ${path}`,
        ).toBe(403);
      }
    });

    it("lets a writer create, edit, reorder and delete", async () => {
      const make = async (name: string) =>
        json(
          await req("writer", `/projects/${B}/macros`, {
            method: "POST",
            body: comment(name),
          }),
        );
      await addMember(B, "writer", "writer");
      const first = await make("first");
      const second = await make("second");
      expect([first.position, second.position]).toEqual([0, 1]);

      const edited = await req("writer", `/projects/${B}/macros/${first.id}`, {
        method: "PATCH",
        body: { body: "edited" },
      });
      expect((await json(edited)).body).toBe("edited");

      const ordered = await req("writer", `/projects/${B}/macros/order`, {
        method: "PUT",
        body: { kind: "comment", ids: [second.id, first.id] },
      });
      expect(ordered.status).toBe(200);
      const listed = await json(await req("owner", `/projects/${B}/macros`));
      expect(listed.map((m: { id: number }) => m.id)).toEqual([
        second.id,
        first.id,
      ]);

      const deleted = await req(
        "writer",
        `/projects/${B}/macros/${second.id}`,
        {
          method: "DELETE",
        },
      );
      expect(deleted.status).toBe(204);
    });

    it("answers 404 for a personal macro and for another project's", async () => {
      const personal = await json(
        await req("writer", "/me/macros", {
          method: "POST",
          body: comment("mine", { project_id: ids[A] }),
        }),
      );
      const elsewhere = await json(
        await req("writer", `/projects/${B}/macros`, {
          method: "POST",
          body: comment("in B"),
        }),
      );
      for (const id of [personal.id, elsewhere.id]) {
        expect(
          (
            await req("writer", `/projects/${A}/macros/${id}`, {
              method: "PATCH",
              body: { name: "x" },
            })
          ).status,
        ).toBe(404);
        expect(
          (
            await req("writer", `/projects/${A}/macros/${id}`, {
              method: "DELETE",
            })
          ).status,
        ).toBe(404);
      }
      const listed = await json(await req("writer", `/projects/${A}/macros`));
      expect(listed.map((m: { id: number }) => m.id)).not.toContain(
        personal.id,
      );
      expect(
        (
          await req("writer", `/projects/${A}/macros`, {
            method: "POST",
            body: comment("titled", { title: "x" }),
          })
        ).status,
      ).toBe(422);
    });
  });

  it("goes with its project: the shared ones and the personal ones kept for it", async () => {
    const slug = "macro-doomed";
    await createProject(slug);
    await addMember(slug, "owner", "writer");
    const shared = await json(
      await req("owner", `/projects/${slug}/macros`, {
        method: "POST",
        body: comment("shared"),
      }),
    );
    const personal = await json(
      await req("owner", "/me/macros", {
        method: "POST",
        body: comment("kept for it", { project_id: ids[slug] }),
      }),
    );
    const everywhere = await json(
      await req("owner", "/me/macros", {
        method: "POST",
        body: comment("everywhere"),
      }),
    );

    const deleted = await req("admin", `/projects/${slug}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);

    const left = (await t.ctx.router.system().select().from(macros)).map(
      (row) => row.id,
    );
    expect(left).not.toContain(shared.id);
    expect(left).not.toContain(personal.id);
    expect(left).toContain(everywhere.id);
  });
});
