import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACT_AS_HEADER } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/**
 * Every route that lists, issues, rescopes or revokes a token, or approves a
 * CLI login — the credential routes, which only a session, a forward
 * identity or a human's token holding `auth` may call (T-640) — the
 * Administration routes that bind or remove a sign-in or grant instance
 * admin (T-909), each a new way in, and the two that make and revoke a
 * project's invite links (T-674). Adding a route whose path has `/tokens`
 * in it fails the first test below until it is listed here, which is the
 * point: its author has to decide.
 */
const CREDENTIAL_ROUTES = [
  "DELETE /api/admin/users/{ref}/identities/{provider}",
  "DELETE /api/agents/{id}/tokens/{tokenId}",
  "DELETE /api/me/tokens/{id}",
  "DELETE /api/projects/{slug}/invites/{id}",
  "GET /api/agents/{id}/tokens",
  "GET /api/me/tokens",
  "PATCH /api/me/tokens/{id}",
  "POST /api/agents/{id}/tokens",
  "POST /api/auth/cli/grants",
  "POST /api/auth/cli/requests/by-code/{code}/approve",
  "POST /api/me/tokens",
  "POST /api/projects/{slug}/invites",
  "PUT /api/admin/users/{ref}/identities/{provider}",
  "PUT /api/admin/users/{ref}/instance-admin",
];

/**
 * Named one by one, since nothing in these paths says "token". Listing a
 * project's invite links is not here: it reads out no credential.
 */
const NAMED_ROUTES = [
  "DELETE /api/admin/users/{ref}/identities/{provider}",
  "DELETE /api/projects/{slug}/invites/{id}",
  "POST /api/auth/cli/grants",
  "POST /api/auth/cli/requests/by-code/{code}/approve",
  "POST /api/projects/{slug}/invites",
  "PUT /api/admin/users/{ref}/identities/{provider}",
  "PUT /api/admin/users/{ref}/instance-admin",
];

/**
 * The files under `src` that reach a function minting, rescoping or
 * revoking a token or an invite link, or approving a CLI login. A new file reaching one fails
 * the census, so whoever wires it up sees this guard and the routes above.
 */
const MINTING_FILES = [
  "routes/cli-auth.ts",
  "routes/me.ts",
  "routes/projects.ts",
  "services/agents.ts",
  "services/cli-auth.ts",
  "services/invites.ts",
  "services/tokens.ts",
];
const MINTING_IDENTIFIERS =
  /\b(issueToken|revokeToken|rotateToken|updateTokenScopes|approveCliAuthRequest|createCliAuthGrant|createInvite|revokeInvite)\b/;

// Blind spots, neither of which either test can see: a route that issues a
// credential without `/tokens` in its path is invisible to the route list
// unless NAMED_ROUTES names it (the two CLI approvals, the three
// Administration routes and the two for invite links are in only because they
// are named), and a further
// call from a file already in MINTING_FILES is invisible to the census.
describe("credential routes need the auth capability (T-640)", () => {
  let t: TestApp;
  let routes: string[];
  let plain: Record<string, string>;
  let scoped: Record<string, string>;
  let actingAs: Record<string, string>;
  let agent: Record<string, string>;
  /** An instance admin's tokens: the admin routes refuse anyone else first. */
  let adminPlain: Record<string, string>;
  let adminScoped: Record<string, string>;

  beforeAll(async () => {
    t = await makeTestApp();
    // Holds token id 1, so `DELETE /me/tokens/1` from the callers below
    // finds no token of theirs rather than revoking the one it was sent with.
    await addUserWithToken(t.ctx, "bystander");
    plain = (await addUserWithToken(t.ctx, "alice")).headers;
    const owner = await addUserWithToken(t.ctx, "bob", {
      scopes: ["agents:act", "auth"],
    });
    scoped = owner.headers;
    const bot = await addUserWithToken(t.ctx, "bot-one", {
      kind: "machine",
      ownerId: owner.user.id,
    });
    agent = bot.headers;
    actingAs = { ...owner.headers, [ACT_AS_HEADER]: "bot-one" };
    adminPlain = (
      await addUserWithToken(t.ctx, "root", { instanceAdmin: true })
    ).headers;
    adminScoped = (
      await addUserWithToken(t.ctx, "root-auth", {
        instanceAdmin: true,
        scopes: ["auth"],
      })
    ).headers;

    const doc = await json(await t.app.request("/api/openapi.json"));
    routes = [];
    for (const [path, ops] of Object.entries<Record<string, unknown>>(
      doc.paths,
    )) {
      for (const method of Object.keys(ops)) {
        const route = `${method.toUpperCase()} ${path}`;
        if (path.includes("/tokens") || NAMED_ROUTES.includes(route)) {
          routes.push(route);
        }
      }
    }
    routes.sort();
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const isAdmin = (route: string) => route.includes(" /api/admin/");

  const send = (route: string, headers: Record<string, string>) => {
    const [method, path] = route.split(" ") as [string, string];
    const url = path.replace(/\{(\w+)\}/g, (_, k: string) =>
      k === "code" ? "AAAA-AAAA" : "1",
    );
    const hasBody = method !== "GET" && method !== "DELETE";
    return t.app.request(url, {
      method,
      headers: hasBody
        ? { ...headers, "content-type": "application/json" }
        : headers,
      body: hasBody ? "{}" : undefined,
    });
  };

  it("lists exactly the credential routes", () => {
    expect(routes).toEqual([...CREDENTIAL_ROUTES].sort());
  });

  it("refuses a human's token without auth, before reading the request", async () => {
    for (const route of routes) {
      const res = await send(route, isAdmin(route) ? adminPlain : plain);
      expect(res.status, route).toBe(403);
      const { error } = await json(res);
      expect(error.code, route).toBe("scope_required");
      expect(error.details, route).toEqual({ scope: "auth" });
    }
  });

  it("refuses an agent's own token", async () => {
    for (const route of routes) {
      const res = await send(route, agent);
      expect(res.status, route).toBe(403);
      expect((await json(res)).error.code, route).toBe("forbidden");
    }
  });

  it("refuses a human's token acting as their agent, auth or not", async () => {
    for (const route of routes) {
      const res = await send(route, actingAs);
      expect(res.status, route).toBe(403);
      expect((await json(res)).error.code, route).toBe("forbidden");
    }
  });

  it("lets a human's token with auth through to the route itself", async () => {
    for (const route of routes) {
      const res = await send(route, isAdmin(route) ? adminScoped : scoped);
      const status = res.status;
      // A single-mode server turns the sign-in routes away by mode, which it
      // only does from inside the route.
      const wrongMode =
        status === 400 &&
        (await json(res.clone())).error.code === "wrong_auth_mode";
      expect(
        (status >= 200 && status < 300) ||
          status === 404 ||
          status === 422 ||
          wrongMode,
        `${route} answered ${status}`,
      ).toBe(true);
    }
  });

  it("finds token minting only in the files it knows", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const found = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        MINTING_IDENTIFIERS.test(readFileSync(join(src, file), "utf8")),
      )
      .sort();
    expect(found).toEqual(MINTING_FILES);
  });
});
