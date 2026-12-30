import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BATCH_MAX_REQUESTS } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cliAuthRequests } from "../src/db/system-schema.ts";
import { imageProxyApp } from "../src/services/external-image/app.ts";
import { usercontentApp } from "../src/usercontent/app.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

/**
 * Every route that answers a caller with no credential, in the order
 * `createApp` registers them. The list is closed: docs/threat-model.md
 * names these entries under "The anonymous surface", and any other endpoint
 * that answers an anonymous caller is a vulnerability.
 */
const ANONYMOUS = [
  "GET /api/auth/mode",
  "POST /api/auth/login",
  "GET /api/auth/login",
  "GET /api/auth/login/:provider",
  "GET /api/auth/callback",
  "GET /api/auth/callback/:provider",
  "GET /api/auth/link/:provider",
  "POST /api/auth/logout",
  "POST /api/auth/cli/requests",
  "POST /api/auth/cli/requests/:id/poll",
  "GET /api/version",
  "GET /api/branding/:image",
  "GET /api/cli",
  "GET /api/cli/:name",
  "POST /api/invites/preview",
  "POST /api/batch",
  "GET /api/openapi.json",
  // The web client, and the middleware that runs ahead of everything.
  "ALL /*",
  "ALL /assets/*",
  "GET /*",
  "HEAD /*",
];

const guard = vi.hoisted(() => ({ reached: false }));

// The real guard, plus a note that the request got as far as it. The status
// alone cannot tell: a handler registered ahead of the guard may well answer
// 401 of its own accord.
vi.mock("../src/auth/middleware.ts", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../src/auth/middleware.ts")>();
  const authMiddleware: typeof real.authMiddleware = (ctx) => {
    const check = real.authMiddleware(ctx);
    return (c, next) => {
      guard.reached = true;
      return check(c, next);
    };
  };
  return { ...real, authMiddleware };
});

const MODES = {
  single: "",
  // Nothing listens there, so a sign-in stops at the first request to it.
  oidc: [
    "[auth]",
    'mode = "oidc"',
    "[auth.oidc]",
    'issuer = "http://127.0.0.1:1"',
    'client_id = "todou"',
    'client_secret = "todou-secret"',
  ].join("\n"),
  forward: '[auth]\nmode = "forward"\n[auth.forward]\nuser_header = "X-User"',
};

function staticDir(): string {
  const dir = testTmpDir("todou-static-");
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html>");
  return dir;
}

/** One request without a credential to an address the route matches. */
async function probe(t: TestApp, method: string, path: string) {
  const url = path.replaceAll(/:\w+(\{[^}]*\})?/g, "1").replaceAll("*", "x");
  const verb = method === "ALL" ? "GET" : method;
  guard.reached = false;
  const res = await t.app.request(
    url,
    verb === "GET" || verb === "HEAD"
      ? { method: verb }
      : {
          method: verb,
          headers: { "content-type": "application/json" },
          body: "{}",
        },
  );
  await res.body?.cancel();
  return { guarded: guard.reached, status: res.status };
}

describe.each(Object.entries(MODES))(
  "what an anonymous caller reaches in %s mode",
  (_mode, extraToml) => {
    let t: TestApp;
    const open: string[] = [];
    const guarded: string[] = [];
    const admitted: string[] = [];

    beforeAll(async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      t = await makeTestApp("shared", {
        extraToml,
        staticDir: staticDir(),
        publicOrigin: "https://todou.example",
      });
      const routes = new Set(t.app.routes.map((r) => `${r.method} ${r.path}`));
      for (const route of routes) {
        const [method = "", path = ""] = route.split(" ");
        const answer = await probe(t, method, path);
        (answer.guarded ? guarded : open).push(route);
        if (answer.guarded && answer.status !== 401) admitted.push(route);
      }
      errors.mockRestore();
    });

    afterAll(async () => {
      await t.cleanup();
    });

    it("is the closed list and nothing else", () => {
      expect(
        open.filter((route) => !ANONYMOUS.includes(route)),
        "These answer without a credential. Register them after " +
          "authMiddleware in src/app.ts; or, if that is what they are for, " +
          'add them to "The anonymous surface" in docs/threat-model.md and ' +
          "then to ANONYMOUS",
      ).toEqual([]);
      expect(
        ANONYMOUS.filter((route) => !open.includes(route)),
        "These are in ANONYMOUS and no longer answer without a credential",
      ).toEqual([]);
    });

    it("gets a 401 from everything else", () => {
      // Without this the check above would pass on a route table read empty.
      expect(guarded).toContain("GET /api/me");
      expect(guarded).toContain("GET /api/projects/:slug/issues/:number");
      expect(guarded.length).toBeGreaterThan(100);
      expect(admitted).toEqual([]);
    });

    // Creating one is limited per address, and that is a POST; a batch only
    // ever sends GETs.
    it("cannot create CLI login requests through a batch", async () => {
      const requests = Array.from({ length: BATCH_MAX_REQUESTS }, (_, i) => ({
        url: `/auth/cli/requests?n=${i}`,
      }));
      const db = t.ctx.router.system();
      const before = (await db.select().from(cliAuthRequests)).length;
      const res = await t.app.request("/api/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requests }),
      });
      const { responses } = (await res.json()) as {
        responses: { status: number }[];
      };
      expect(new Set(responses.map((r) => r.status))).toEqual(new Set([401]));
      expect(await db.select().from(cliAuthRequests)).toHaveLength(before);
    });
  },
);

describe("the user content site", () => {
  // No guard stands in front of this app, so nothing would stop a second
  // route from answering anybody. The one there is asks for the card's own
  // session itself; usercontent.test.ts has what it answers without one.
  it("has no route beside the one that checks each request itself", async () => {
    const t = await makeTestApp("shared", {
      publicOrigin: "https://todou.example",
      usercontentOrigin: "https://uc.example",
    });
    try {
      const routes = usercontentApp(t.ctx).routes;
      expect([...new Set(routes.map((r) => `${r.method} ${r.path}`))]).toEqual([
        "ALL /*",
      ]);
    } finally {
      await t.cleanup();
    }
  });
});

describe("the image proxy's host", () => {
  // The same reason: this app stands ahead of every guard. What its one route
  // asks of a request is a valid signature; external-image.test.ts has what
  // it answers without one.
  it("has no route beside the one that checks a signature", async () => {
    const t = await makeTestApp("shared", {
      publicOrigin: "https://todou.example",
      extraToml:
        '[external_content.image_proxy]\norigin = "https://img.todou.example"',
    });
    try {
      const routes = imageProxyApp(t.ctx).routes;
      expect([...new Set(routes.map((r) => `${r.method} ${r.path}`))]).toEqual([
        "ALL /*",
        "GET /*",
      ]);
    } finally {
      await t.cleanup();
    }
  });
});
