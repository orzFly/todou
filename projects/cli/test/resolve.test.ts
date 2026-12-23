import { TodouClient } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { CliError } from "../src/errors.ts";
import {
  declaredPublicOrigin,
  fetchReferenceDirectory,
  fetchRefPrefix,
  fetchResolvedRef,
  fetchWebOrigin,
  isBareOrigin,
  resolveAssignees,
  resolveClosedStatus,
  resolveLabels,
  resolveStatus,
} from "../src/resolve.ts";
import { fakeFetch, type Route } from "./harness.ts";

const statuses = [
  { id: 1, name: "Todo", category: "open", color: "#6b7280", position: 0 },
  { id: 2, name: "Done", category: "closed", color: "#22c55e", position: 1 },
  { id: 3, name: "Wontfix", category: "closed", color: "#ef4444", position: 2 },
];
const labels = [
  { id: 7, name: "bug", color: "#ef4444" },
  { id: 8, name: "chore", color: "#3b82f6" },
];
const me = {
  id: 2,
  login: "claude",
  display_name: "Claude",
  kind: "machine",
  owner: null,
};
const members = [
  { user: me, role: "writer", created_at: "2026-08-11T00:00:00Z" },
  {
    user: { ...me, id: 1, login: "user", kind: "human" },
    role: "admin",
    created_at: "2026-08-11T00:00:00Z",
  },
];

function client() {
  const { fetchImpl } = fakeFetch([
    ["GET", "/api/projects/todou/statuses", statuses],
    ["GET", "/api/projects/todou/labels", labels],
    ["GET", "/api/projects/todou/members", members],
    ["GET", "/api/me", me],
  ]);
  return new TodouClient({ fetch: fetchImpl });
}

describe("resolveStatus", () => {
  it("matches case-insensitively", async () => {
    expect((await resolveStatus(client(), "todou", "done")).id).toBe(2);
  });

  it("lists alternatives on a miss", async () => {
    const err = await resolveStatus(client(), "todou", "nope").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).hint).toContain("Todo");
  });
});

describe("resolveClosedStatus", () => {
  it("picks the first closed status by position", async () => {
    expect((await resolveClosedStatus(client(), "todou")).name).toBe("Done");
  });

  it("honors the override", async () => {
    expect((await resolveClosedStatus(client(), "todou", "wontfix")).id).toBe(
      3,
    );
  });
});

describe("resolveLabels", () => {
  it("maps names to labels without fetching for an empty list", async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const empty = new TodouClient({ fetch: fetchImpl });
    expect(await resolveLabels(empty, "todou", [])).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(
      (await resolveLabels(client(), "todou", ["BUG"])).map((l) => l.id),
    ).toEqual([7]);
  });
});

describe("reference reads, memoized per client (T-214)", () => {
  const config = { format: { prefix: "T", history: [] }, autolinks: [] };
  const routes: Route[] = [
    ["GET", "/api/projects/todou/references/config", config],
    ["GET", "/api/me/reference-directory", { entries: [], contested: [] }],
  ];

  it("reads one config per client, however often it is asked", async () => {
    const { fetchImpl, calls } = fakeFetch(routes);
    const one = new TodouClient({ fetch: fetchImpl });
    expect(await fetchRefPrefix(one, "todou")).toBe("T");
    expect(await fetchRefPrefix(one, "todou")).toBe("T");
    await fetchReferenceDirectory(one);
    await fetchReferenceDirectory(one);
    expect(calls).toHaveLength(2);

    // A second command gets its own client, so nothing carries over.
    const two = new TodouClient({ fetch: fetchImpl });
    expect(await fetchRefPrefix(two, "todou")).toBe("T");
    expect(calls).toHaveLength(3);
  });

  it("caches a failure too, rather than retrying it at every call site", async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const client = new TodouClient({ fetch: fetchImpl });
    expect(await fetchRefPrefix(client, "todou")).toBeNull();
    expect(await fetchRefPrefix(client, "todou")).toBeNull();
    expect(await fetchReferenceDirectory(client)).toBeNull();
    expect(await fetchReferenceDirectory(client)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("resolves one ref per client per ref, misses included", async () => {
    const answer = {
      names: { project_ref: "68", number: 158 },
      at: { slug: "beta", number: 94 },
    };
    const { fetchImpl, calls } = fakeFetch([
      [
        "GET",
        "/api/me/refs/resolve",
        (_init: RequestInit, url: URL) =>
          url.searchParams.get("ref") === "CH-158" ? answer : { __status: 404 },
      ],
    ]);
    const client = new TodouClient({ fetch: fetchImpl });
    expect(await fetchResolvedRef(client, "CH-158")).toEqual(answer);
    expect(await fetchResolvedRef(client, "CH-158")).toEqual(answer);
    // The miss is the common answer — a mistyped prefix repeated across
    // positionals must not cost a request each.
    expect(await fetchResolvedRef(client, "FOO-1")).toBeNull();
    expect(await fetchResolvedRef(client, "FOO-1")).toBeNull();
    expect(calls).toHaveLength(2);
  });
});

describe("fetchWebOrigin", () => {
  const API = "http://gateway.test/todou";

  /** One client per case: `fetchVersion` memoizes per client instance. */
  const webOrigin = (version: unknown) => {
    const { fetchImpl } = fakeFetch([["GET", "/api/version", version]]);
    return fetchWebOrigin(new TodouClient({ fetch: fetchImpl }), API);
  };

  it("takes a bare http(s) origin, and normalizes a trailing slash", async () => {
    expect(
      await webOrigin({ version: "v0", public_origin: "https://public.test" }),
    ).toBe("https://public.test");
    expect(
      await webOrigin({ version: "v0", public_origin: "https://public.test/" }),
    ).toBe("https://public.test");
  });

  it.each([
    ["the field is absent", undefined],
    ["a path", "https://public.test/todou"],
    ["a query", "https://public.test/?a=1"],
    ["a fragment", "https://public.test/#x"],
    ["credentials", "https://u:p@public.test"],
    ["a non-http scheme", "ftp://public.test"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["something that is not a URL", "not a url"],
    ["an empty string", ""],
  ])("falls back to the API base on %s", async (_why, value) => {
    expect(
      await webOrigin(
        value === undefined
          ? { version: "v0" }
          : { version: "v0", public_origin: value },
      ),
    ).toBe(API);
  });

  it("falls back when the server will not answer at all", async () => {
    // Unstubbed: fakeFetch throws, which is the old-server and the blip case.
    const { fetchImpl } = fakeFetch([]);
    expect(
      await fetchWebOrigin(new TodouClient({ fetch: fetchImpl }), API),
    ).toBe(API);
  });
});

describe("isBareOrigin", () => {
  it.each([
    "https://todou.example",
    "http://todou.example:8080",
    "http://198.51.100.7",
    "http://[2001:db8::7]:3000",
    "http://todou_web:3000",
    "https://xn--gi8h42h.example",
  ])("takes %s", (origin) => {
    expect(isBareOrigin(origin)).toBe(true);
  });

  it.each([
    "",
    "null",
    "todou.example",
    "https://todou.example/",
    "https://todou.example/todou",
    "https://todou.example:443",
    "HTTPS://todou.example",
    "https://Todou.example",
    " https://todou.example",
    "https://user@todou.example",
    "blob:https://todou.example",
    "blob:https://todou.example/x",
    "ftp://todou.example",
    "https://a$(id).example",
    "https://a`id`.example",
    "https://a'b.example",
  ])("does not take %j", (text) => {
    expect(isBareOrigin(text)).toBe(false);
  });
});

describe("declaredPublicOrigin (T-311)", () => {
  /** One client per case: `fetchVersion` memoizes per client instance. */
  const declaredOrigin = (version: unknown) => {
    const { fetchImpl } = fakeFetch([["GET", "/api/version", version]]);
    return declaredPublicOrigin(new TodouClient({ fetch: fetchImpl }));
  };

  it("returns the server's own public origin", () => {
    return expect(
      declaredOrigin({
        version: "v0",
        public_origin: "https://public.test",
      }),
    ).resolves.toBe("https://public.test");
  });

  it("returns undefined when the server declares none", async () => {
    await expect(declaredOrigin({ version: "v0" })).resolves.toBeUndefined();
  });

  it("refuses a declared value carrying a path", async () => {
    // The server constrains public_origin to a bare origin, so there is no
    // prefix to strip — but an old or lying server does not get to hand the
    // caller a path.
    await expect(
      declaredOrigin({
        version: "v0",
        public_origin: "https://public.test/todou",
      }),
    ).resolves.toBeUndefined();
    await expect(
      declaredOrigin({
        version: "v0",
        public_origin: "https://public.test/?a=1",
      }),
    ).resolves.toBeUndefined();
    await expect(
      declaredOrigin({ version: "v0", public_origin: "not a url" }),
    ).resolves.toBeUndefined();
  });

  it.each(["https://a$(id).example", "https://a`id`.example", "https://a;b"])(
    "refuses a host with characters of a shell in it: %s",
    async (value) => {
      await expect(
        declaredOrigin({ version: "v0", public_origin: value }),
      ).resolves.toBeUndefined();
    },
  );

  it("shares the one read with fetchWebOrigin", async () => {
    // Two callers, one /api/version: the memoization is what makes the
    // reference resolver's fallback free on a run that asks both.
    const { fetchImpl, calls } = fakeFetch([
      [
        "GET",
        "/api/version",
        { version: "v0", public_origin: "https://public.test" },
      ],
    ]);
    const client = new TodouClient({ fetch: fetchImpl });
    expect(await declaredPublicOrigin(client)).toBe("https://public.test");
    expect(await fetchWebOrigin(client, "http://gateway.test/todou")).toBe(
      "https://public.test",
    );
    expect(calls).toHaveLength(1);
  });
});

describe("resolveAssignees", () => {
  it("resolves 'me' via /me and logins via members", async () => {
    expect(await resolveAssignees(client(), "todou", ["me", "user"])).toEqual([
      2, 1,
    ]);
  });

  it("rejects unknown logins with the member list", async () => {
    const err = await resolveAssignees(client(), "todou", ["ghost"]).catch(
      (e: unknown) => e,
    );
    expect((err as CliError).hint).toContain("user");
  });
});
