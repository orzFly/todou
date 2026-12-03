import { asc } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { loadConfig } from "../src/config.ts";
import type { Db } from "../src/db/driver.ts";
import type { DbRouter } from "../src/db/router.ts";
import { userIdentities, users } from "../src/db/system-schema.ts";
import { assignLegacyIdentities } from "../src/services/identities.ts";
import { makeRouter } from "./helpers.ts";

let router: DbRouter;
let db: Db;
let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  ({ router } = await makeRouter());
  db = router.system();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  warn.mockRestore();
  await router.close();
});

const OIDC_CLIENT = [
  'issuer = "https://auth.example.com"',
  'client_id = "todou"',
  'client_secret = "s"',
];
const CONFIGS = {
  single: [],
  forward: [
    "[auth]",
    'mode = "forward"',
    "[auth.forward]",
    'user_header = "Remote-User"',
  ],
  oidc: [
    "[http]",
    'public_origin = "https://todou.example"',
    "[auth]",
    'mode = "oidc"',
    "[auth.oidc]",
    ...OIDC_CLIENT,
  ],
  "providers only": [
    "[http]",
    'public_origin = "https://todou.example"',
    "[auth]",
    'mode = "oidc"',
    "[auth.oidc.providers.cloud]",
    ...OIDC_CLIENT,
  ],
} as const;

const configFor = (name: keyof typeof CONFIGS) =>
  loadConfig({ tomlSource: CONFIGS[name].join("\n"), env: {} });

async function seed(login: string, identities: Record<string, string>) {
  const [row] = await db
    .insert(users)
    .values({ kind: "human", login, displayName: login })
    .returning();
  if (!row) throw new Error("user insert returned no row");
  for (const [provider, subject] of Object.entries(identities)) {
    await db
      .insert(userIdentities)
      .values({ provider, subject, userId: row.id });
  }
  return row;
}

async function identities() {
  const rows = await db
    .select({
      provider: userIdentities.provider,
      subject: userIdentities.subject,
      userId: userIdentities.userId,
    })
    .from(userIdentities)
    .orderBy(asc(userIdentities.userId), asc(userIdentities.provider));
  return rows;
}

const warnings = () => warn.mock.calls.map((args) => String(args[0]));

describe("assignLegacyIdentities", () => {
  it("hands every legacy identity to forward in forward mode", async () => {
    const a = await seed("a", { legacy: "alice", single: "builtin" });
    const b = await seed("b", { legacy: "bob" });
    const result = await assignLegacyIdentities(db, configFor("forward"));
    expect(result).toEqual({
      target: "forward",
      assigned: 2,
      skipped: [],
      remaining: 0,
    });
    expect(await identities()).toEqual([
      { provider: "forward", subject: "alice", userId: a.id },
      { provider: "single", subject: "builtin", userId: a.id },
      { provider: "forward", subject: "bob", userId: b.id },
    ]);
    expect(warnings()).toEqual([]);
  });

  it("hands them to oidc when [auth.oidc] is a provider", async () => {
    const a = await seed("a", { legacy: "sub-a" });
    const result = await assignLegacyIdentities(db, configFor("oidc"));
    expect(result).toMatchObject({ target: "oidc", assigned: 1, remaining: 0 });
    expect(await identities()).toEqual([
      { provider: "oidc", subject: "sub-a", userId: a.id },
    ]);
  });

  it("leaves them alone, with one warning, when no provider is called oidc", async () => {
    await seed("a", { legacy: "sub-a" });
    await seed("b", { legacy: "sub-b" });
    const before = await identities();
    const result = await assignLegacyIdentities(
      db,
      configFor("providers only"),
    );
    expect(result).toEqual({
      target: null,
      assigned: 0,
      skipped: [],
      remaining: 2,
    });
    expect(await identities()).toEqual(before);
    expect(warnings()).toEqual([
      "2 sign-in(s) from before this upgrade are not tied to any provider yet: run `todou-server user move-provider --from legacy --to <id>` with the provider they belong to",
    ]);
  });

  it("leaves them alone in single mode, without a warning", async () => {
    await seed("a", { legacy: "sub-a" });
    const before = await identities();
    const result = await assignLegacyIdentities(db, configFor("single"));
    expect(result).toMatchObject({ target: null, remaining: 1 });
    expect(await identities()).toEqual(before);
    expect(warnings()).toEqual([]);
  });

  it("skips a row whose subject or account the target already has, and says so", async () => {
    const taken = await seed("taken", { legacy: "dup" });
    await seed("holder", { forward: "dup" });
    const twice = await seed("twice", { legacy: "old", forward: "new" });
    const free = await seed("free", { legacy: "fine" });
    const result = await assignLegacyIdentities(db, configFor("forward"));
    expect(result).toEqual({
      target: "forward",
      assigned: 1,
      skipped: [
        { login: "taken", subject: "dup" },
        { login: "twice", subject: "old" },
      ],
      remaining: 2,
    });
    const rows = await identities();
    expect(rows).toContainEqual({
      provider: "legacy",
      subject: "dup",
      userId: taken.id,
    });
    expect(rows).toContainEqual({
      provider: "legacy",
      subject: "old",
      userId: twice.id,
    });
    expect(rows).toContainEqual({
      provider: "forward",
      subject: "fine",
      userId: free.id,
    });
    expect(warnings()).toEqual([
      'legacy sign-in "dup" of "taken" left unassigned: forward already has it or the account already has a forward sign-in',
      'legacy sign-in "old" of "twice" left unassigned: forward already has it or the account already has a forward sign-in',
    ]);
  });

  it("changes nothing on a second run", async () => {
    await seed("a", { legacy: "sub-a" });
    await assignLegacyIdentities(db, configFor("forward"));
    const after = await identities();
    const again = await assignLegacyIdentities(db, configFor("forward"));
    expect(again).toEqual({
      target: "forward",
      assigned: 0,
      skipped: [],
      remaining: 0,
    });
    expect(await identities()).toEqual(after);
  });
});
