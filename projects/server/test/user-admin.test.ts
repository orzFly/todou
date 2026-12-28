import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/driver.ts";
import type { DbRouter } from "../src/db/router.ts";
import { userIdentities, users } from "../src/db/system-schema.ts";
import {
  adoptUser,
  assertProviderId,
  bindIdentity,
  listUsers,
  moveProvider,
  setInstanceAdmin,
  UserAdminError,
  unbindIdentity,
} from "../src/services/user-admin.ts";
import {
  addUserWithToken,
  makeRouter,
  makeTestApp,
  type TestApp,
} from "./helpers.ts";

let router: DbRouter;
let db: Db;

beforeEach(async () => {
  ({ router } = await makeRouter());
  db = router.system();
});

afterEach(() => router.close());

/** `identities` maps provider → subject. */
async function insertUser(
  values: Partial<typeof users.$inferInsert> & {
    login: string;
    identities?: Record<string, string>;
  },
) {
  const { identities = {}, ...user } = values;
  const rows = await db
    .insert(users)
    .values({
      kind: "human",
      displayName: user.login,
      ...user,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error("user insert returned no row");
  for (const [provider, subject] of Object.entries(identities)) {
    await db
      .insert(userIdentities)
      .values({ provider, subject, userId: row.id });
  }
  return row;
}

async function rowById(id: number) {
  const rows = await db.select().from(users).where(eq(users.id, id));
  const row = rows[0];
  if (!row) throw new Error(`no row ${id}`);
  return row;
}

/** provider → subject, for one account. */
async function identitiesOf(userId: number) {
  const rows = await db
    .select()
    .from(userIdentities)
    .where(eq(userIdentities.userId, userId));
  return Object.fromEntries(rows.map((r) => [r.provider, r.subject]));
}

describe("listUsers", () => {
  it("returns every account in id order, each with its identities by provider", async () => {
    await insertUser({
      login: "alice",
      identities: { oidc: "a-1", cloud: "a-2", forward: "alice" },
    });
    await insertUser({ login: "bot", kind: "machine" });
    const rows = await listUsers(db);
    expect(rows.map((r) => [r.login, r.identities])).toEqual([
      [
        "alice",
        [
          { provider: "cloud", subject: "a-2" },
          { provider: "forward", subject: "alice" },
          { provider: "oidc", subject: "a-1" },
        ],
      ],
      ["bot", []],
    ]);
  });
});

describe("bindIdentity", () => {
  it("binds an unbound human", async () => {
    const alice = await insertUser({ login: "alice" });
    const { user, identity, displaced } = await bindIdentity(db, {
      login: "alice",
      provider: "oidc",
      subject: "sub-1",
    });
    expect(user.id).toBe(alice.id);
    expect(identity).toMatchObject({
      provider: "oidc",
      subject: "sub-1",
      userId: alice.id,
    });
    expect(displaced).toBeUndefined();
    expect(await identitiesOf(alice.id)).toEqual({ oidc: "sub-1" });
  });

  it("is a no-op when the binding already matches", async () => {
    const alice = await insertUser({
      login: "alice",
      identities: { oidc: "sub-1" },
    });
    const before = await db.select().from(userIdentities);
    const { identity } = await bindIdentity(db, {
      login: "alice",
      provider: "oidc",
      subject: "sub-1",
    });
    expect(identity.subject).toBe("sub-1");
    expect(await db.select().from(userIdentities)).toEqual(before);
    expect(await identitiesOf(alice.id)).toEqual({ oidc: "sub-1" });
  });

  it("binds beside the account's identities under other providers", async () => {
    const alice = await insertUser({
      login: "alice",
      identities: { single: "builtin", oidc: "sub-1" },
    });
    await bindIdentity(db, {
      login: "alice",
      provider: "cloud",
      subject: "c-1",
    });
    expect(await identitiesOf(alice.id)).toEqual({
      single: "builtin",
      oidc: "sub-1",
      cloud: "c-1",
    });
  });

  it("refuses machine accounts outright", async () => {
    await insertUser({ login: "bot", kind: "machine" });
    await expect(
      bindIdentity(db, {
        login: "bot",
        provider: "oidc",
        subject: "sub-1",
        replace: true,
        move: true,
      }),
    ).rejects.toThrow(/machine account/);
  });

  it("refuses to replace the account's binding under that provider without --force", async () => {
    const alice = await insertUser({
      login: "alice",
      identities: { oidc: "sub-old" },
    });
    await expect(
      bindIdentity(db, {
        login: "alice",
        provider: "oidc",
        subject: "sub-new",
      }),
    ).rejects.toThrow(
      '"alice" already has a oidc sign-in ("sub-old") — rerun with --force to replace it',
    );
    await bindIdentity(db, {
      login: "alice",
      provider: "oidc",
      subject: "sub-new",
      replace: true,
      move: true,
    });
    expect(await identitiesOf(alice.id)).toEqual({ oidc: "sub-new" });
  });

  it("refuses to displace another holder without --force, moves with it", async () => {
    const holder = await insertUser({
      login: "bob",
      identities: { oidc: "sub-1", cloud: "b-2" },
    });
    const alice = await insertUser({ login: "alice" });
    await expect(
      bindIdentity(db, { login: "alice", provider: "oidc", subject: "sub-1" }),
    ).rejects.toThrow(
      'oidc subject "sub-1" is already bound to "bob" — rerun with --force to move it',
    );

    const moved = await bindIdentity(db, {
      login: "alice",
      provider: "oidc",
      subject: "sub-1",
      replace: true,
      move: true,
    });
    expect(moved.displaced?.id).toBe(holder.id);
    expect(await identitiesOf(alice.id)).toEqual({ oidc: "sub-1" });
    expect(await identitiesOf(holder.id)).toEqual({ cloud: "b-2" });
  });

  it("moves only with `move`: `replace` alone refuses another holder's subject, coded", async () => {
    const holder = await insertUser({
      login: "bob",
      identities: { oidc: "sub-1" },
    });
    const alice = await insertUser({
      login: "alice",
      identities: { oidc: "sub-old" },
    });
    const error = await bindIdentity(db, {
      login: "alice",
      provider: "oidc",
      subject: "sub-1",
      replace: true,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UserAdminError);
    expect(error).toMatchObject({
      code: "identity_held",
      details: { holder: "bob" },
    });
    expect(await identitiesOf(alice.id)).toEqual({ oidc: "sub-old" });
    expect(await identitiesOf(holder.id)).toEqual({ oidc: "sub-1" });
  });

  it("replaces only with `replace`: `move` alone refuses an account that has one there, coded", async () => {
    const alice = await insertUser({
      login: "alice",
      identities: { oidc: "sub-old" },
    });
    const error = await bindIdentity(db, {
      login: "alice",
      provider: "oidc",
      subject: "sub-new",
      move: true,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UserAdminError);
    expect(error).toMatchObject({ code: "identity_exists" });
    expect(await identitiesOf(alice.id)).toEqual({ oidc: "sub-old" });
  });

  it("refuses legacy and malformed providers", async () => {
    await insertUser({ login: "alice" });
    await expect(
      bindIdentity(db, { login: "alice", provider: "legacy", subject: "s" }),
    ).rejects.toThrow(
      '"legacy" only holds sign-ins from before the upgrade; bind to a real provider',
    );
    await expect(
      bindIdentity(db, { login: "alice", provider: "Cloud", subject: "s" }),
    ).rejects.toThrow(
      '"Cloud" is not a provider id (lowercase letters, digits and "-", starting with a letter)',
    );
  });

  it("errors on unknown logins", async () => {
    await expect(
      bindIdentity(db, {
        login: "ghost-login",
        provider: "oidc",
        subject: "s",
      }),
    ).rejects.toThrow('no account with login "ghost-login"');
  });
});

describe("unbindIdentity", () => {
  it("removes the account's identity under one provider only", async () => {
    const alice = await insertUser({
      login: "alice",
      identities: { oidc: "sub-1", cloud: "c-1" },
    });
    const { removed } = await unbindIdentity(db, {
      login: "alice",
      provider: "oidc",
    });
    expect(removed?.subject).toBe("sub-1");
    expect(await identitiesOf(alice.id)).toEqual({ cloud: "c-1" });
  });

  it("is a no-op without one, the last one included", async () => {
    const alice = await insertUser({
      login: "alice",
      identities: { cloud: "c-1" },
    });
    expect(
      (await unbindIdentity(db, { login: "alice", provider: "oidc" })).removed,
    ).toBeNull();
    // An operator may strand an account; only the self-service unlink
    // refuses the last sign-in.
    await unbindIdentity(db, { login: "alice", provider: "cloud" });
    expect(await identitiesOf(alice.id)).toEqual({});
  });
});

describe("assertProviderId", () => {
  it("takes configured shapes, single and forward, and legacy only when allowed", () => {
    for (const id of ["oidc", "cloud-sso", "single", "forward"]) {
      expect(() => assertProviderId(id)).not.toThrow();
    }
    expect(() => assertProviderId("legacy")).toThrow(UserAdminError);
    expect(() =>
      assertProviderId("legacy", { allowLegacy: true }),
    ).not.toThrow();
    for (const id of ["", "1x", "a_b", "x".repeat(33)]) {
      expect(() => assertProviderId(id)).toThrow(UserAdminError);
    }
  });
});

describe("adoptUser", () => {
  // The single → oidc migration: "user" holds the history, "newcomer" is the
  // freshly JIT-created shell from the first oidc login.
  it("moves every identity and the login onto the history account and retires the shell", async () => {
    const history = await insertUser({
      login: "user",
      isInstanceAdmin: true,
      identities: { single: "builtin" },
    });
    const shell = await insertUser({
      login: "newcomer",
      identities: { oidc: "sub-9", cloud: "c-9" },
    });

    // No --force needed: the single-mode sentinel competes with nothing.
    const result = await adoptUser(db, { into: "user", from: "newcomer" });

    expect(result.into.id).toBe(history.id);
    expect(result.into.login).toBe("newcomer");
    expect(result.into.isInstanceAdmin).toBe(true);
    expect(result.into.identities).toEqual([
      { provider: "cloud", subject: "c-9" },
      { provider: "oidc", subject: "sub-9" },
      { provider: "single", subject: "builtin" },
    ]);
    expect(result.moved.map((i) => i.provider).sort()).toEqual([
      "cloud",
      "oidc",
    ]);
    expect(await identitiesOf(history.id)).toEqual({
      single: "builtin",
      oidc: "sub-9",
      cloud: "c-9",
    });

    expect(result.retired.id).toBe(shell.id);
    expect(result.retired.login).toBe(`newcomer-retired-${shell.id}`);
    expect(result.retired.disabledAt).not.toBeNull();
    expect(await identitiesOf(shell.id)).toEqual({});
  });

  it("keeps the current login with --keep-login", async () => {
    await insertUser({ login: "history" });
    await insertUser({ login: "fresh", identities: { oidc: "sub-9" } });
    const result = await adoptUser(db, {
      into: "history",
      from: "fresh",
      keepLogin: true,
    });
    expect(result.into.login).toBe("history");
    expect(result.into.identities).toEqual([
      { provider: "oidc", subject: "sub-9" },
    ]);
    expect(result.retired.login).toMatch(/^fresh-retired-\d+$/);
  });

  it("truncates the retired login to the 64-char cap", async () => {
    const long = "b".repeat(64);
    await insertUser({ login: "history" });
    const shell = await insertUser({
      login: long,
      identities: { oidc: "sub-9" },
    });
    const result = await adoptUser(db, { into: "history", from: long });
    expect(result.retired.login.length).toBeLessThanOrEqual(64);
    expect(result.retired.login.endsWith(`-retired-${shell.id}`)).toBe(true);
  });

  it("refuses: donor without identities, competing receiver without --force, machines, self", async () => {
    await insertUser({ login: "nosub" });
    await insertUser({ login: "target" });
    await expect(
      adoptUser(db, { into: "target", from: "nosub" }),
    ).rejects.toThrow(
      '"nosub" has no sign-in to adopt — it never signed in through oidc/forward',
    );

    const bound = await insertUser({
      login: "bound",
      identities: { oidc: "sub-a" },
    });
    await insertUser({ login: "donor", identities: { oidc: "sub-b" } });
    await expect(
      adoptUser(db, { into: "bound", from: "donor" }),
    ).rejects.toThrow(
      '"bound" already has a oidc sign-in ("sub-a") — rerun with --force to replace it',
    );
    expect(await identitiesOf(bound.id)).toEqual({ oidc: "sub-a" });

    await insertUser({ login: "bot", kind: "machine" });
    await expect(adoptUser(db, { into: "bot", from: "donor" })).rejects.toThrow(
      /machine account/,
    );

    await expect(
      adoptUser(db, { into: "donor", from: "donor" }),
    ).rejects.toThrow(/same account/);
  });

  it("replaces the receiver's competing identity with --force, keeping the rest", async () => {
    const bound = await insertUser({
      login: "bound",
      identities: { oidc: "sub-old", forward: "bound" },
    });
    await insertUser({ login: "donor", identities: { oidc: "sub-new" } });
    const result = await adoptUser(db, {
      into: "bound",
      from: "donor",
      force: true,
    });
    expect(result.into.login).toBe("donor");
    expect(await identitiesOf(bound.id)).toEqual({
      oidc: "sub-new",
      forward: "bound",
    });
  });
});

describe("moveProvider", () => {
  it("re-files every identity under one provider as another", async () => {
    const a = await insertUser({
      login: "a",
      identities: { legacy: "s-a", single: "builtin" },
    });
    const b = await insertUser({ login: "b", identities: { legacy: "s-b" } });
    const c = await insertUser({ login: "c", identities: { cloud: "s-c" } });
    expect(await moveProvider(db, { from: "legacy", to: "oidc" })).toEqual({
      moved: 2,
    });
    expect(await identitiesOf(a.id)).toEqual({
      oidc: "s-a",
      single: "builtin",
    });
    expect(await identitiesOf(b.id)).toEqual({ oidc: "s-b" });
    expect(await identitiesOf(c.id)).toEqual({ cloud: "s-c" });
  });

  it("moves nothing when one subject is already there", async () => {
    await insertUser({ login: "a", identities: { legacy: "same" } });
    await insertUser({ login: "b", identities: { legacy: "free" } });
    await insertUser({ login: "holder", identities: { oidc: "same" } });
    const before = await db.select().from(userIdentities);
    await expect(
      moveProvider(db, { from: "legacy", to: "oidc" }),
    ).rejects.toThrow(
      "moving legacy to oidc would collide for: a\nnothing was moved",
    );
    expect(await db.select().from(userIdentities)).toEqual(before);
  });

  it("moves nothing when an account already has an identity there", async () => {
    await insertUser({
      login: "both",
      identities: { legacy: "old", oidc: "new" },
    });
    await insertUser({ login: "b", identities: { legacy: "free" } });
    const before = await db.select().from(userIdentities);
    await expect(
      moveProvider(db, { from: "legacy", to: "oidc" }),
    ).rejects.toThrow("would collide for: both\nnothing was moved");
    expect(await db.select().from(userIdentities)).toEqual(before);
  });

  it("names at most 20 colliding accounts", async () => {
    for (let i = 0; i < 23; i++) {
      await insertUser({
        login: `u${String(i).padStart(2, "0")}`,
        identities: { legacy: `s${i}`, oidc: `o${i}` },
      });
    }
    const error = await moveProvider(db, { from: "legacy", to: "oidc" }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UserAdminError);
    const names = Array.from(
      { length: 20 },
      (_, i) => `u${String(i).padStart(2, "0")}`,
    );
    expect((error as Error).message).toBe(
      `moving legacy to oidc would collide for: ${names.join(", ")} and 3 more\nnothing was moved`,
    );
  });

  it("refuses the same provider twice and legacy as the target", async () => {
    await expect(
      moveProvider(db, { from: "oidc", to: "oidc" }),
    ).rejects.toThrow("--from and --to name the same provider");
    await expect(
      moveProvider(db, { from: "oidc", to: "legacy" }),
    ).rejects.toThrow(/"legacy" only holds/);
  });
});

describe("setInstanceAdmin", () => {
  it("promotes and demotes, reporting what is left", async () => {
    const first = await insertUser({ login: "first", isInstanceAdmin: true });
    const alice = await insertUser({ login: "alice" });

    const up = await setInstanceAdmin(db, "alice", true);
    expect(up).toMatchObject({ changed: true, admins: 2 });
    expect((await rowById(alice.id)).isInstanceAdmin).toBe(true);

    const down = await setInstanceAdmin(db, "first", false);
    expect(down).toMatchObject({ changed: true, admins: 1 });
    expect((await rowById(first.id)).isInstanceAdmin).toBe(false);
  });

  it("is a no-op on an account already in that state", async () => {
    const alice = await insertUser({ login: "alice" });
    const result = await setInstanceAdmin(db, "alice", false);
    expect(result).toMatchObject({ changed: false, admins: 0 });
    expect(await rowById(alice.id)).toEqual(alice);
  });

  it("refuses machines, disabled accounts and unknown logins", async () => {
    await insertUser({ login: "bot", kind: "machine" });
    await expect(setInstanceAdmin(db, "bot", true)).rejects.toThrow(
      /machine account/,
    );
    await insertUser({ login: "gone", disabledAt: new Date() });
    await expect(setInstanceAdmin(db, "gone", true)).rejects.toThrow(
      /deactivated/,
    );
    await expect(setInstanceAdmin(db, "nobody", true)).rejects.toThrow(
      UserAdminError,
    );
  });

  it("codes its refusals of machines and disabled accounts", async () => {
    await insertUser({ login: "bot", kind: "machine" });
    await insertUser({ login: "gone", disabledAt: new Date() });
    await expect(setInstanceAdmin(db, "bot", true)).rejects.toMatchObject({
      code: "machine_account",
    });
    await expect(setInstanceAdmin(db, "gone", true)).rejects.toMatchObject({
      code: "account_disabled",
    });
  });

  it("lets a disabled account be demoted", async () => {
    const gone = await insertUser({
      login: "gone",
      isInstanceAdmin: true,
      disabledAt: new Date(),
    });
    await setInstanceAdmin(db, "gone", false);
    expect((await rowById(gone.id)).isInstanceAdmin).toBe(false);
  });
});

describe("instance admin bit on a running app", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await makeTestApp();
  });

  afterEach(() => t.cleanup());

  it("opens and closes every private project on the next request", async () => {
    const owner = {
      cookie: await t.login(),
      "content-type": "application/json",
    };
    const created = await t.app.request("/api/projects", {
      method: "POST",
      headers: owner,
      body: JSON.stringify({ slug: "secret", name: "secret" }),
    });
    expect(created.status).toBe(201);
    const mallory = await addUserWithToken(t.ctx, "mallory");
    const system = t.ctx.router.system();
    const sees = async () => {
      const res = await t.app.request("/api/projects/secret", {
        headers: mallory.headers,
      });
      return res.status;
    };

    expect(await sees()).toBe(404);
    await setInstanceAdmin(system, "mallory", true);
    expect(await sees()).toBe(200);
    await setInstanceAdmin(system, "mallory", false);
    expect(await sees()).toBe(404);
  });
});
