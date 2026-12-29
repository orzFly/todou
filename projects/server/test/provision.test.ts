import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveLogin,
  type IdentityInput,
  ProvisionError,
  provisionUser,
  randomLoginSuffix,
  uniqueViolation,
  upstreamName,
} from "../src/auth/provision.ts";
import {
  BUILTIN_SUBJECT,
  ensureBuiltinUser,
  SINGLE_PROVIDER,
} from "../src/bootstrap.ts";
import type { Db } from "../src/db/driver.ts";
import type { DbRouter } from "../src/db/router.ts";
import { userIdentities, users } from "../src/db/system-schema.ts";
import { makeRouter } from "./helpers.ts";

let router: DbRouter;
let db: Db;

beforeEach(async () => {
  ({ router } = await makeRouter());
  db = router.system();
});

afterEach(() => router.close());

/** The provider every case below signs in through unless it says otherwise. */
const PROVIDER = "oidc";

/** An identity of PROVIDER whose upstream name is the login it asks for. */
function asIdentity(
  input: Omit<IdentityInput, "provider" | "upstreamName"> &
    Partial<IdentityInput>,
): IdentityInput {
  return { provider: PROVIDER, upstreamName: input.login, ...input };
}

/** `subject` seeds an identity under `provider` (PROVIDER by default). */
async function insertUser(
  values: Partial<typeof users.$inferInsert> & {
    login: string;
    subject?: string;
    provider?: string;
  },
) {
  const { subject, provider = PROVIDER, ...user } = values;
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
  if (subject !== undefined) {
    await db
      .insert(userIdentities)
      .values({ provider, subject, userId: row.id });
  }
  return row;
}

async function rowById(id: number) {
  const rows = await db.select().from(users).where(eq(users.id, id));
  return rows[0];
}

/** The account's subject under `provider`, or null without one. */
async function subjectOf(userId: number, provider = PROVIDER) {
  const rows = await db
    .select({ subject: userIdentities.subject })
    .from(userIdentities)
    .where(
      and(
        eq(userIdentities.userId, userId),
        eq(userIdentities.provider, provider),
      ),
    );
  return rows[0]?.subject ?? null;
}

describe("deriveLogin", () => {
  it("keeps a name that is already a login, lowercased", () => {
    expect(deriveLogin("Alice")).toBe("alice");
    expect(deriveLogin("  bob-2 ")).toBe("bob-2");
    // Valid today, so folding must not touch them: they key accounts.
    expect(deriveLogin("a--b-")).toBe("a--b-");
  });

  it("folds names a login cannot hold", () => {
    expect(deriveLogin("john.doe")).toBe("john-doe");
    expect(deriveLogin("John_Doe")).toBe("john-doe");
    expect(deriveLogin("John Doe!")).toBe("john-doe");
    expect(deriveLogin("-lead")).toBe("lead");
    expect(deriveLogin("José")).toBe("jose");
    expect(deriveLogin("a/b\\c")).toBe("a-b-c");
  });

  it("keeps only the handle of an email-shaped name", () => {
    expect(deriveLogin("Alice.Smith@example.com")).toBe("alice-smith");
    expect(deriveLogin("alice@github")).toBe("alice");
    expect(deriveLogin("@alice")).toBe("alice");
  });

  it("caps the folded login at 64 without a trailing dash", () => {
    const login = deriveLogin(`${"a".repeat(63)}.b.c`);
    expect(login).toBe("a".repeat(63));
  });

  it("falls back to a placeholder when nothing survives folding", () => {
    expect(deriveLogin("张三")).toBe("user");
    expect(deriveLogin("@@")).toBe("user");
  });

  it("leaves reserved names for provisionUser to suffix", () => {
    expect(deriveLogin("me")).toBe("me");
  });

  it("refuses only a blank name", () => {
    expect(deriveLogin("")).toBeNull();
    expect(deriveLogin("   ")).toBeNull();
  });
});

describe("upstreamName", () => {
  it("trims and lowercases, nothing else", () => {
    expect(upstreamName(" Alice ")).toBe("alice");
    expect(upstreamName("Alice.Smith@Example.com")).toBe(
      "alice.smith@example.com",
    );
  });
});

describe("randomLoginSuffix", () => {
  it("is four lowercase alphanumerics", () => {
    for (let i = 0; i < 20; i++) {
      expect(randomLoginSuffix()).toMatch(/^[a-z0-9]{4}$/);
    }
  });
});

describe("uniqueViolation", () => {
  it("reads node-postgres shaped errors (code + constraint)", () => {
    const err = Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "users_login_idx",
    });
    expect(uniqueViolation(err)).toBe("users_login_idx");
  });

  it("falls back to the canonical message text", () => {
    const err = new Error(
      'duplicate key value violates unique constraint "user_identities_pk"',
    );
    expect(uniqueViolation(err)).toBe("user_identities_pk");
  });

  it("walks the cause chain of wrapped errors", () => {
    const inner = Object.assign(new Error("dup"), {
      code: "23505",
      constraint: "users_login_idx",
    });
    const outer = new Error("query failed", { cause: inner });
    expect(uniqueViolation(outer)).toBe("users_login_idx");
  });

  it("returns null for anything else", () => {
    expect(uniqueViolation(new Error("connection refused"))).toBeNull();
    expect(uniqueViolation(undefined)).toBeNull();
  });
});

describe("provisionUser", () => {
  it("matches by subject first, regardless of login drift", async () => {
    const bound = await insertUser({ login: "alice", subject: "sub-1" });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "sub-1", login: "renamed-in-idp" }),
      { autoCreate: false },
    );
    expect(row.id).toBe(bound.id);
  });

  // The T-86 attack, constructed: an IdP-side registration of an existing
  // human's username must never take over that account.
  it("never adopts an unbound human whose login the IdP asserts", async () => {
    const victim = await insertUser({ login: "alice" });
    expect(await subjectOf(victim.id)).toBeNull();

    const row = await provisionUser(
      db,
      asIdentity({ subject: "attacker-sub", login: "alice" }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(victim.id);
    expect(row.login).toMatch(/^alice-[a-z0-9]{4}$/);
    expect(await subjectOf(row.id)).toBe("attacker-sub");

    // Field by field: the victim's account is untouched.
    expect(await rowById(victim.id)).toEqual(victim);
  });

  it("never adopts a human bound to a different subject", async () => {
    const bound = await insertUser({ login: "bob", subject: "sub-real" });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "sub-other", login: "bob" }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(bound.id);
    expect(row.login).toMatch(/^bob-[a-z0-9]{4}$/);
    expect(await rowById(bound.id)).toEqual(bound);
  });

  it("never adopts the ex-single-mode builtin account", async () => {
    await ensureBuiltinUser(db);
    const seeded = await db.select().from(users).where(eq(users.login, "user"));
    const builtin = seeded[0];
    if (!builtin) throw new Error("builtin user was not seeded");
    expect(builtin.isInstanceAdmin).toBe(true);

    const row = await provisionUser(
      db,
      asIdentity({ subject: "real-sub", login: "user" }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(builtin.id);
    expect(row.login).toMatch(/^user-[a-z0-9]{4}$/);
    const untouched = await rowById(builtin.id);
    expect(untouched).toEqual(builtin);
    expect(await subjectOf(builtin.id, SINGLE_PROVIDER)).toBe(BUILTIN_SUBJECT);
  });

  it("keeps one subject under two providers as two accounts", async () => {
    const viaForward = await provisionUser(
      db,
      asIdentity({ provider: "forward", subject: "same", login: "same" }),
      { autoCreate: true },
    );
    const viaOidc = await provisionUser(
      db,
      asIdentity({ subject: "same", login: "same" }),
      { autoCreate: true },
    );
    expect(viaOidc.id).not.toBe(viaForward.id);
    expect(await subjectOf(viaForward.id, "forward")).toBe("same");
    expect(await subjectOf(viaForward.id)).toBeNull();
    expect(await subjectOf(viaOidc.id)).toBe("same");
  });

  it("writes the upstream name back only when it changed", async () => {
    const upstream = async () => {
      const rows = await db
        .select({ name: userIdentities.upstreamName })
        .from(userIdentities)
        .where(eq(userIdentities.subject, "named-sub"));
      return rows[0]?.name;
    };
    const created = await provisionUser(
      db,
      asIdentity({
        subject: "named-sub",
        login: "dana",
        upstreamName: "Dana@example.com",
      }),
      { autoCreate: true },
    );
    expect(await upstream()).toBe("Dana@example.com");
    const renamed = await provisionUser(
      db,
      asIdentity({
        subject: "named-sub",
        login: "dana-k",
        upstreamName: "dana.k@example.com",
      }),
      { autoCreate: false },
    );
    expect(renamed.id).toBe(created.id);
    expect(await upstream()).toBe("dana.k@example.com");
    // The login it started from stays: the name is only shown.
    expect((await rowById(created.id))?.login).toBe("dana");
  });

  it("suffixes past a machine-held login instead of 403ing", async () => {
    const bot = await insertUser({ login: "bot", kind: "machine" });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "human-sub", login: "bot" }),
      { autoCreate: true },
    );
    expect(row.kind).toBe("human");
    expect(row.login).toMatch(/^bot-[a-z0-9]{4}$/);
    expect(await rowById(bot.id)).toEqual(bot);
  });

  it("keeps the identity when the login is renamed inside todou", async () => {
    const created = await provisionUser(
      db,
      asIdentity({ subject: "stable-sub", login: "carol" }),
      { autoCreate: true },
    );
    await db
      .update(users)
      .set({ login: "renamed" })
      .where(eq(users.id, created.id));
    const again = await provisionUser(
      db,
      asIdentity({ subject: "stable-sub", login: "carol" }),
      { autoCreate: false },
    );
    expect(again.id).toBe(created.id);
  });

  it("uses the bare login when it is free", async () => {
    const row = await provisionUser(
      db,
      asIdentity({ subject: "sub-a", login: "alice" }),
      { autoCreate: true },
    );
    expect(row.login).toBe("alice");
  });

  it("truncates a long base so the suffixed login fits the 64 cap", async () => {
    const long = "a".repeat(64);
    await insertUser({ login: long });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "long-sub", login: long }),
      { autoCreate: true },
    );
    expect(row.login).toMatch(/^a{59}-[a-z0-9]{4}$/);
    expect(row.login.length).toBe(64);
  });

  it("retries with a fresh suffix when the suffixed login collides", async () => {
    await insertUser({ login: "alice" });
    await insertUser({ login: "alice-aaaa" });
    const seq = ["aaaa", "bbbb"];
    const row = await provisionUser(
      db,
      asIdentity({ subject: "seq-sub", login: "alice" }),
      { autoCreate: true, suffix: () => seq.shift() ?? "zzzz" },
    );
    expect(row.login).toBe("alice-bbbb");
  });

  it("gives up after exhausting the suffix attempts", async () => {
    await insertUser({ login: "alice" });
    await insertUser({ login: "alice-aaaa" });
    await expect(
      provisionUser(db, asIdentity({ subject: "stuck-sub", login: "alice" }), {
        autoCreate: true,
        suffix: () => "aaaa",
      }),
    ).rejects.toThrow(/could not allocate a login/);
  });

  it("returns the winner of a same-subject race, not a duplicate", async () => {
    let raced = false;
    const row = await provisionUser(
      db,
      asIdentity({ subject: "race-sub", login: "alice" }),
      {
        autoCreate: true,
        // Runs between the subject lookup (miss) and the insert — the
        // interleaving a concurrent login would produce.
        beforeAttempt: async () => {
          if (raced) return;
          raced = true;
          await insertUser({ login: "winner", subject: "race-sub" });
        },
      },
    );
    expect(row.login).toBe("winner");
    const all = await db
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.subject, "race-sub"));
    expect(all).toHaveLength(1);
    // The loser's account rolled back with its identity.
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("rejects unknown identities when auto_create is off", async () => {
    const error = await provisionUser(
      db,
      asIdentity({ subject: "sub-x", login: "nobody" }),
      { autoCreate: false },
    ).catch((e) => e);
    expect(error).toMatchObject({ reason: "provision_denied", status: 403 });
    expect(error.message).toContain("nobody");
    expect(error.message).toContain("sub-x");
  });

  it("rejects disabled accounts on the subject match", async () => {
    await insertUser({
      login: "gone",
      subject: "sub-gone",
      disabledAt: new Date(),
    });
    await expect(
      provisionUser(
        db,
        asIdentity({ subject: "sub-gone", login: "whatever" }),
        { autoCreate: true },
      ),
    ).rejects.toMatchObject({ reason: "account_disabled" });
  });

  it("JIT-creates with claims applied and first-human-becomes-admin", async () => {
    const first = await provisionUser(
      db,
      asIdentity({
        subject: "sub-a",
        login: "alice",
        name: "Alice W",
        email: "alice@example.com",
      }),
      { autoCreate: true },
    );
    expect(first.kind).toBe("human");
    expect(first.displayName).toBe("Alice W");
    expect(first.email).toBe("alice@example.com");
    expect(await subjectOf(first.id)).toBe("sub-a");
    expect(first.isInstanceAdmin).toBe(true);

    const second = await provisionUser(
      db,
      asIdentity({ subject: "sub-b", login: "bob" }),
      { autoCreate: true },
    );
    expect(second.displayName).toBe("bob");
    expect(second.isInstanceAdmin).toBe(false);
  });

  it("does not count machine users towards the first-admin rule", async () => {
    await insertUser({ login: "bot", kind: "machine" });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "sub-a", login: "alice" }),
      { autoCreate: true },
    );
    expect(row.isInstanceAdmin).toBe(true);
  });

  it("drops an email the Me schema could not serialise", async () => {
    const row = await provisionUser(
      db,
      asIdentity({ subject: "sub-a", login: "alice", email: "not-an-email" }),
      { autoCreate: true },
    );
    expect(row.email).toBeNull();
  });

  it("exposes ProvisionError as a 403 DomainError", async () => {
    const error = await provisionUser(
      db,
      asIdentity({ subject: "sub-x", login: "nobody" }),
      { autoCreate: false },
    ).catch((e) => e);
    expect(error).toBeInstanceOf(ProvisionError);
    expect(error.status).toBe(403);
    expect(error.code).toBe("provision_denied");
    expect(error.details).toEqual({ subject: "sub-x" });
  });
});

// /users/<all-digits> resolves as an id only, so JIT must not mint a login
// a rename would refuse (T-637).
describe("provisionUser reserved logins", () => {
  it("suffixes a reserved login instead of minting it", async () => {
    for (const login of ["me", "ghost"]) {
      const row = await provisionUser(
        db,
        asIdentity({ subject: `s-${login}`, login }),
        { autoCreate: true },
      );
      expect(row.login).toMatch(new RegExp(`^${login}-[a-z0-9]{4}$`));
    }
  });
});

describe("provisionUser all-digit logins", () => {
  it("suffixes an all-digit login even when it is free", async () => {
    const row = await provisionUser(
      db,
      asIdentity({ subject: "12345", login: "12345" }),
      { autoCreate: true },
    );
    expect(row.login).toMatch(/^12345-[a-z0-9]{4}$/);
    expect(await subjectOf(row.id)).toBe("12345");
  });

  it("keeps an existing all-digit login matched by its subject", async () => {
    const old = await insertUser({ login: "12345", subject: "12345" });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "12345", login: "12345" }),
      { autoCreate: true },
    );
    expect(row.id).toBe(old.id);
    expect(row.login).toBe("12345");
  });
});

describe("provisionUser legacy subjects", () => {
  it("re-keys the account its legacy subject names, once", async () => {
    await insertUser({ login: "first", subject: "first" });
    const old = await insertUser({ login: "carol", subject: "carol" });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const row = await provisionUser(
        db,
        asIdentity({
          subject: "c-1",
          login: "carol",
          legacySubjects: ["carol"],
        }),
        { autoCreate: true },
      );
      expect(row.id).toBe(old.id);
      expect(await subjectOf(row.id)).toBe("c-1");
      expect(await rowById(old.id)).toEqual(old);
      const lines = logSpy.mock.calls.map((args) => String(args[0]));
      expect(lines).toContain(
        `provision: re-keyed account "carol" (id ${old.id}) from its legacy subject`,
      );
      expect(lines.join("\n")).not.toContain("c-1");
    } finally {
      logSpy.mockRestore();
    }

    // The username claims nothing any more: the legacy subject is gone.
    const reissued = await provisionUser(
      db,
      asIdentity({ subject: "c-2", login: "carol", legacySubjects: ["carol"] }),
      { autoCreate: true },
    );
    expect(reissued.id).not.toBe(old.id);
    expect(reissued.login).toMatch(/^carol-[a-z0-9]{4}$/);
  });

  it("never matches a legacy subject it was not given", async () => {
    const old = await insertUser({ login: "carol", subject: "carol" });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "c-1", login: "carol" }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(old.id);
    expect(row.login).toMatch(/^carol-[a-z0-9]{4}$/);
    expect(await rowById(old.id)).toEqual(old);
  });

  it("takes the first candidate that matches", async () => {
    const a = await insertUser({ login: "a-user", subject: "cand-a" });
    const b = await insertUser({ login: "b-user", subject: "cand-b" });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const row = await provisionUser(
        db,
        asIdentity({
          subject: "s-1",
          login: "whoever",
          legacySubjects: ["cand-a", "cand-b"],
        }),
        { autoCreate: true },
      );
      expect(row.id).toBe(a.id);
    } finally {
      logSpy.mockRestore();
    }
    expect(await rowById(b.id)).toEqual(b);
  });

  it("never re-keys the single-mode builtin account", async () => {
    await ensureBuiltinUser(db);
    const seeded = await db.select().from(users).where(eq(users.login, "user"));
    const builtin = seeded[0];
    if (!builtin) throw new Error("builtin user was not seeded");

    const row = await provisionUser(
      db,
      asIdentity({
        provider: "forward",
        subject: "x-1",
        login: "builtin",
        legacySubjects: [BUILTIN_SUBJECT],
      }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(builtin.id);
    expect(await rowById(builtin.id)).toEqual(builtin);
    expect(await subjectOf(builtin.id, SINGLE_PROVIDER)).toBe(BUILTIN_SUBJECT);
    expect(await subjectOf(builtin.id, "forward")).toBeNull();
  });

  it("never re-keys an identity of another provider", async () => {
    const elsewhere = await insertUser({
      login: "carol",
      subject: "carol",
      provider: "cloud",
    });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "c-1", login: "carol", legacySubjects: ["carol"] }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(elsewhere.id);
    expect(await subjectOf(elsewhere.id, "cloud")).toBe("carol");
  });

  it("never re-keys a machine account", async () => {
    const bot = await insertUser({
      login: "bot",
      kind: "machine",
      subject: "bot",
    });
    const row = await provisionUser(
      db,
      asIdentity({ subject: "b-1", login: "bot", legacySubjects: ["bot"] }),
      { autoCreate: true },
    );
    expect(row.id).not.toBe(bot.id);
    expect(await rowById(bot.id)).toEqual(bot);
  });

  it("refuses a disabled match without re-keying it", async () => {
    const gone = await insertUser({
      login: "gone",
      subject: "gone",
      disabledAt: new Date(),
    });
    await expect(
      provisionUser(
        db,
        asIdentity({ subject: "g-1", login: "gone", legacySubjects: ["gone"] }),
        { autoCreate: true },
      ),
    ).rejects.toBeInstanceOf(ProvisionError);
    expect(await rowById(gone.id)).toEqual(gone);
  });

  it("returns the concurrent re-key's row instead of creating one", async () => {
    const old = await insertUser({ login: "carol", subject: "carol" });
    const input = asIdentity({
      subject: "c-1",
      login: "carol",
      legacySubjects: ["carol"],
    });
    let raced = false;
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const row = await provisionUser(db, input, {
        autoCreate: true,
        // Runs between the candidate lookup and the update — where a
        // concurrent login of the same identity would re-key first.
        beforeRekey: async () => {
          if (raced) return;
          raced = true;
          await provisionUser(db, input, { autoCreate: true });
        },
      });
      expect(raced).toBe(true);
      expect(row.id).toBe(old.id);
      expect(await subjectOf(row.id)).toBe("c-1");
    } finally {
      logSpy.mockRestore();
    }
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("re-keys even when auto_create is off", async () => {
    const old = await insertUser({ login: "carol", subject: "carol" });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const row = await provisionUser(
        db,
        asIdentity({
          subject: "c-1",
          login: "carol",
          legacySubjects: ["carol"],
        }),
        { autoCreate: false },
      );
      expect(row.id).toBe(old.id);
    } finally {
      logSpy.mockRestore();
    }
  });
});
