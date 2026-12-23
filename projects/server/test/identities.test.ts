import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.ts";
import { userIdentities, users } from "../src/db/system-schema.ts";
import { LastSignInError } from "../src/errors.ts";
import { unlinkOwnIdentity } from "../src/services/identities.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { createTestDatabase, type TestDatabase } from "./postgres-database.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** Runs against PostgreSQL too when TODOU_TEST_POSTGRES_URL names one: the
 *  concurrent unlinks below race on real connections only there. */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;

/** Discovery is lazy, and nothing here signs in through an IdP, so the
 *  issuers never have to answer. */
const OIDC_TOML = [
  "[auth]",
  'mode = "oidc"',
  "[auth.oidc]",
  'issuer = "https://a.example"',
  'client_id = "todou"',
  'client_secret = "s"',
  "[auth.oidc.providers.b]",
  'issuer = "https://b.example"',
  'client_id = "todou"',
  'client_secret = "s"',
].join("\n");

describe.each([
  ["pglite", undefined],
  ["postgres", PG_URL],
] as const)("my identities on %s", (driver, systemUrl) => {
  let t: TestApp;
  let database: TestDatabase | undefined;
  const tag = `id${Date.now().toString(36)}`;

  beforeAll(async () => {
    if (driver === "postgres") {
      if (!systemUrl) return;
      // The other files share one database in single mode, and a start in
      // oidc mode there would end their sessions and tokens.
      database = await createTestDatabase(systemUrl, "identities");
    }
    t = await makeTestApp("shared", {
      publicOrigin: "https://todou.example",
      extraToml: OIDC_TOML,
      systemUrl: database?.url,
    });
  });

  afterAll(async () => {
    await t?.cleanup();
    await database?.drop();
  });

  /** An account with these identities (provider → subject), signed in. */
  async function account(name: string, identities: Record<string, string>) {
    const db = t.ctx.router.system();
    const [row] = await db
      .insert(users)
      .values({ kind: "human", login: `${tag}-${name}`, displayName: name })
      .returning();
    if (!row) throw new Error("user insert returned no row");
    for (const [provider, subject] of Object.entries(identities)) {
      await db.insert(userIdentities).values({
        provider,
        subject: `${tag}-${subject}`,
        userId: row.id,
        upstreamName: provider === "b" ? `${name}@b.example` : null,
      });
    }
    const session = await createSession(db, row.id);
    return { user: row, cookie: `__Host-todou_session=${session.value}` };
  }

  const list = (headers: Record<string, string>) =>
    t.app.request("/api/me/identities", { headers });
  const unlink = (provider: string, headers: Record<string, string>) =>
    t.app.request(`/api/me/identities/${provider}`, {
      method: "DELETE",
      headers,
    });
  const providersOf = async (cookie: string) =>
    (
      (await json(await list({ cookie }))).identities as { provider: string }[]
    ).map((i) => i.provider);

  it.skipIf(driver === "postgres" && !systemUrl)(
    "lists my identities by provider, to a session or a token",
    async () => {
      const me = await account("lister", {
        oidc: "a-1",
        b: "b-1",
        gone: "g-1",
      });
      const res = await list({ cookie: me.cookie });
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.identities).toEqual([
        {
          provider: "b",
          subject: `${tag}-b-1`,
          upstream_name: "lister@b.example",
          linked_at: expect.any(String),
        },
        {
          provider: "gone",
          subject: `${tag}-g-1`,
          upstream_name: null,
          linked_at: expect.any(String),
        },
        {
          provider: "oidc",
          subject: `${tag}-a-1`,
          upstream_name: null,
          linked_at: expect.any(String),
        },
      ]);
      const token = await addUserWithToken(t.ctx, `${tag}-reader`);
      const viaToken = await list(token.headers);
      expect(viaToken.status).toBe(200);
      expect(await json(viaToken)).toEqual({ identities: [] });
    },
  );

  it.skipIf(driver === "postgres" && !systemUrl)(
    "unlinks one provider while another configured one remains",
    async () => {
      const me = await account("two", { oidc: "a-2", b: "b-2" });
      const res = await unlink("b", { cookie: me.cookie });
      expect(res.status).toBe(204);
      expect(await providersOf(me.cookie)).toEqual(["oidc"]);
    },
  );

  it.skipIf(driver === "postgres" && !systemUrl)(
    "refuses the last sign-in on a configured provider",
    async () => {
      const me = await account("one", { oidc: "a-3" });
      const res = await unlink("oidc", { cookie: me.cookie });
      expect(res.status).toBe(409);
      expect((await json(res)).error.code).toBe("last_sign_in");
      expect(await providersOf(me.cookie)).toEqual(["oidc"]);
    },
  );

  it.skipIf(driver === "postgres" && !systemUrl)(
    "does not count an identity under a provider taken out of the config",
    async () => {
      const me = await account("stranded", { oidc: "a-4", gone: "g-4" });
      const res = await unlink("oidc", { cookie: me.cookie });
      expect(res.status).toBe(409);
      // The stranded one itself may go: oidc still signs in.
      expect((await unlink("gone", { cookie: me.cookie })).status).toBe(204);
      expect(await providersOf(me.cookie)).toEqual(["oidc"]);
    },
  );

  it.skipIf(driver === "postgres" && !systemUrl)(
    "404s a provider the account has no identity under",
    async () => {
      const me = await account("missing", { oidc: "a-5" });
      const res = await unlink("b", { cookie: me.cookie });
      expect(res.status).toBe(404);
    },
  );

  it.skipIf(driver === "postgres" && !systemUrl)(
    "refuses a token, and another site",
    async () => {
      const holder = await addUserWithToken(t.ctx, `${tag}-unlinker`);
      const db = t.ctx.router.system();
      await db.insert(userIdentities).values([
        { provider: "oidc", subject: `${tag}-a-6`, userId: holder.user.id },
        { provider: "b", subject: `${tag}-b-6`, userId: holder.user.id },
      ]);
      const byToken = await unlink("b", holder.headers);
      expect(byToken.status).toBe(403);
      expect((await json(byToken)).error.code).toBe("session_required");

      const me = await account("site", { oidc: "a-7", b: "b-7" });
      const crossSite = await unlink("b", {
        cookie: me.cookie,
        "sec-fetch-site": "cross-site",
      });
      expect(crossSite.status).toBe(403);
      expect((await json(crossSite)).error.code).toBe("cross_origin_request");
      expect(await providersOf(me.cookie)).toEqual(["b", "oidc"]);
    },
  );

  it.skipIf(driver === "postgres" && !systemUrl)(
    "lets at most one of two concurrent unlinks through",
    async () => {
      const me = await account("racer", { oidc: "a-8", b: "b-8" });
      const db = t.ctx.router.system();
      const configured = ["oidc", "b"];
      // Two requests sent together finish one after the other often enough
      // to prove nothing, so the second starts while the first sits between
      // its count and its delete. Unlocked, both counted two and both
      // deleted; locked, the second waits for the first and counts one.
      let second: Promise<unknown> | undefined;
      const first = unlinkOwnIdentity(
        db,
        { userId: me.user.id, provider: "oidc", configured },
        {
          beforeDelete: async () => {
            second = unlinkOwnIdentity(db, {
              userId: me.user.id,
              provider: "b",
              configured,
            }).catch((error: unknown) => error);
            await new Promise((resolve) => setTimeout(resolve, 300));
          },
        },
      );
      await first;
      expect(await second).toBeInstanceOf(LastSignInError);
      expect(await providersOf(me.cookie)).toEqual(["b"]);
    },
  );
});
