import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { MovedError, TodouClient } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CliContext, serverFetch } from "../src/api-command.ts";
import { runCli } from "./harness.ts";

const SENT = {
  authorization: "Bearer todou_pat_test",
  "x-todou-act-as": "bot-one",
  "x-todou-agent-context": "{}",
  accept: "application/json",
};

type Hop = [status: number, location: string | null];
type Seen = { method: string; url: string; headers: Headers; body: unknown };

/** The fetch a command gets, over a runtime that answers from `hops`. */
function over(hops: Record<string, Hop>, final: () => Response) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    seen.push({
      method: init.method ?? "GET",
      url,
      headers: new Headers(init.headers),
      body: init.body ?? null,
    });
    const hop = hops[url];
    if (hop === undefined) return final();
    const [status, location] = hop;
    return new Response(null, {
      status,
      headers: location === null ? {} : { location },
    });
  }) as typeof fetch;
  return { fetch: serverFetch({ fetchImpl } as CliContext), seen };
}

const ok = () => Response.json({});
const HOME = "http://todou.example/api/x";

describe("where a redirect takes the caller's identity (T-1045)", () => {
  const identity = (seen: Seen | undefined) =>
    [...(seen?.headers.keys() ?? [])].filter((name) => name !== "accept");
  const all = ["authorization", "x-todou-act-as", "x-todou-agent-context"];

  it.each([
    ["a path", "/api/y", "http://todou.example/api/y"],
    ["the default port", "http://todou.example:80/y", "http://todou.example/y"],
    ["another case", "HTTP://TODOU.example/y", "http://todou.example/y"],
  ])("stays with the server: %s", async (_, location, landed) => {
    const { fetch, seen } = over({ [HOME]: [302, location] }, ok);
    const res = await fetch(HOME, { headers: SENT });
    expect(seen[1]?.url).toBe(landed);
    expect(identity(seen[1])).toEqual(all);
    expect(res.redirected).toBe(true);
    expect(res.url).toBe(landed);
  });

  it.each([
    ["another host", "http://store.example/y"],
    ["a host below it", "http://files.todou.example/y"],
    ["another port", "http://todou.example:8080/y"],
    ["http to https", "https://todou.example/y"],
    ["no scheme", "//store.example/y"],
  ])("is left behind: %s", async (_, location) => {
    const { fetch, seen } = over({ [HOME]: [302, location] }, ok);
    await fetch(HOME, { headers: SENT });
    expect(seen).toHaveLength(2);
    expect(identity(seen[0])).toEqual(all);
    expect(identity(seen[1])).toEqual([]);
    expect(seen[1]?.headers.get("accept")).toBe("application/json");
  });

  it("is left behind: https to http", async () => {
    const { fetch, seen } = over(
      { "https://todou.example/x": [307, "http://todou.example/x"] },
      ok,
    );
    await fetch("https://todou.example/x", { headers: SENT });
    expect(identity(seen[1])).toEqual([]);
  });

  it("does not come back with a redirect that returns", async () => {
    const { fetch, seen } = over(
      {
        [HOME]: [302, "http://store.example/y"],
        "http://store.example/y": [302, "http://todou.example/z"],
      },
      ok,
    );
    await fetch(HOME, { headers: SENT });
    expect(seen[2]?.url).toBe("http://todou.example/z");
    expect(identity(seen[2])).toEqual([]);
  });
});

describe("what a redirect does to the request (T-1045)", () => {
  it.each([
    [301, "POST", "GET"],
    [302, "POST", "GET"],
    [303, "POST", "GET"],
    [303, "DELETE", "GET"],
    [303, "HEAD", "HEAD"],
    [301, "DELETE", "DELETE"],
    [302, "PATCH", "PATCH"],
    [307, "POST", "POST"],
    [308, "PUT", "PUT"],
  ])("%i turns %s into %s", async (status, method, then) => {
    const body = method === "HEAD" || method === "DELETE" ? undefined : "{}";
    const { fetch, seen } = over({ [HOME]: [status, "/y"] }, ok);
    await fetch(HOME, {
      method,
      body,
      headers: { ...SENT, "content-type": "application/json" },
    });
    expect(seen[1]?.method).toBe(then);
    const kept = then === method;
    expect(seen[1]?.body).toBe(kept ? (body ?? null) : null);
    expect(seen[1]?.headers.has("content-type")).toBe(kept);
  });

  it("is sent on once what the redirect says has been read", async () => {
    // Cancelled, it would take the connection down with it.
    const steps: string[] = [];
    const fetch = serverFetch({
      fetchImpl: (async (input: unknown) => {
        steps.push(String(input));
        if (input !== HOME) return ok();
        const body = new ReadableStream({
          pull(controller) {
            steps.push("read");
            controller.close();
          },
          cancel: () => void steps.push("cancelled"),
        });
        return new Response(body, { status: 302, headers: { location: "/y" } });
      }) as typeof globalThis.fetch,
    } as CliContext);
    await fetch(HOME);
    expect(steps).toEqual([HOME, "read", "http://todou.example/y"]);
  });

  it("answers with a 3xx that names no address, or is no redirect", async () => {
    for (const hop of [
      [302, null],
      [304, "/y"],
    ] as Hop[]) {
      const { fetch, seen } = over({ [HOME]: hop }, ok);
      expect((await fetch(HOME)).status).toBe(hop[0]);
      expect(seen).toHaveLength(1);
    }
  });

  it("leaves a caller that asked for the redirect itself to have it", async () => {
    const { fetch, seen } = over({ [HOME]: [302, "/y"] }, ok);
    const res = await fetch(HOME, { redirect: "manual" });
    expect(res.headers.get("location")).toBe("/y");
    expect(seen).toHaveLength(1);
  });

  it.each([
    "file:///etc/hostname",
    "data:text/plain,x",
    "http://user@todou.example/y",
    "http://user:80@todou.example/y",
    "http://",
  ])("fails instead of following %s", async (location) => {
    const { fetch, seen } = over({ [HOME]: [302, location] }, ok);
    await expect(fetch(HOME, { headers: SENT })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(seen).toHaveLength(1);
  });

  it("stops after 20", async () => {
    const { fetch, seen } = over({ [HOME]: [302, HOME] }, ok);
    await expect(fetch(HOME)).rejects.toThrow("more than 20 times");
    expect(seen).toHaveLength(21);
  });

  it("says why a server behind another address turns the caller away", async () => {
    const denied = () => Response.json({}, { status: 401 });
    const away = over({ [HOME]: [308, "https://todou.example/api/x"] }, denied);
    await expect(away.fetch(HOME, { headers: SENT })).rejects.toMatchObject({
      message:
        "http://todou.example redirects to https://todou.example, which is not sent the token for http://todou.example",
      hint: expect.stringContaining("todou login 'https://todou.example'"),
    });
    // A plain 401 where the token did go, or where there was none, is one.
    const same = over({ [HOME]: [308, "/y"] }, denied);
    expect((await same.fetch(HOME, { headers: SENT })).status).toBe(401);
    const anonymous = over({ [HOME]: [308, "https://a.example/"] }, denied);
    expect((await anonymous.fetch(HOME)).status).toBe(401);
  });
});

describe("a redirect between two servers (T-1045)", () => {
  type Handler = (req: IncomingMessage) => {
    status?: number;
    location?: string;
    body?: unknown;
  };
  const servers: Server[] = [];
  const asked: string[] = [];
  let home = "";
  let store = "";
  let atHome: Handler;

  async function serve(name: string, handler: Handler, host: string) {
    const server = createServer((req, res) => {
      const identity = Object.keys(req.headers).filter(
        (header) => header === "authorization" || header.startsWith("x-todou-"),
      );
      asked.push(`${name} ${req.url} ${identity.sort().join(",")}`);
      const { status = 200, location, body } = handler(req);
      res.writeHead(status, location === undefined ? {} : { location });
      res.end(typeof body === "string" ? body : JSON.stringify(body ?? {}));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    servers.push(server);
    return `http://${host}:${(server.address() as AddressInfo).port}`;
  }

  beforeAll(async () => {
    home = await serve("home", (req) => atHome(req), "127.0.0.1");
    store = await serve("store", () => ({ body: "stored bytes" }), "localhost");
  });
  afterAll(() => {
    for (const server of servers) server.close();
  });

  it("downloads from the store without telling it who asked", async () => {
    asked.length = 0;
    atHome = (req) =>
      req.url?.endsWith("/download")
        ? { status: 302, location: `${store}/key?X-Amz-Signature=a%2Fb` }
        : {
            body: [
              {
                id: 42,
                filename: "f.txt",
                size: 12,
                content_type: "text/plain",
              },
            ],
          };
    const result = await runCli(
      ["attach", "download", "1", "42", "-p", "p", "-o", "-"],
      {
        env: {
          TODOU_SERVER: home,
          TODOU_TOKEN: "todou_pat_test",
          CODEX_THREAD_ID: "01900000-0000-7000-8000-000000000001",
        },
      },
    );
    expect(result.stdout).toBe("stored bytes");
    expect(asked).toEqual([
      "home /api/projects/p/attachments?issue_number=1 authorization,x-todou-agent-context",
      "home /api/projects/p/attachments/42/download authorization,x-todou-agent-context",
      "store /key?X-Amz-Signature=a%2Fb ",
    ]);
  });

  it("still tells a moved card from the one asked for", async () => {
    asked.length = 0;
    atHome = (req) =>
      req.url === "/api/projects/p/issues/1"
        ? { status: 301, location: "/api/projects/q/issues/4" }
        : { body: { number: 4 } };
    const client = new TodouClient({
      baseUrl: home,
      token: "todou_pat_test",
      fetch: serverFetch({} as CliContext),
    });
    const error = await client.getIssue("p", 1).catch((e) => e);
    expect(error).toBeInstanceOf(MovedError);
    expect(error.movedTo).toEqual({ slug: "q", number: 4 });
    expect(asked[1]).toBe("home /api/projects/q/issues/4 authorization");
  });
});
