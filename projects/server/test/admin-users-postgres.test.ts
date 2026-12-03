import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "../src/db/system-schema.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/**
 * That a demotion really waits for the acting admin's row, and judges the
 * admin as that row stands once the lock is released (T-909).
 *
 * The barrier has to come from outside the app: two requests fired at each
 * other together are put in order above this code, so a test built that way
 * passes with the lock removed. Here the test holds the actor's row itself
 * and demotes them in its own transaction while the request waits.
 *
 * Needs a real server: PGlite is one embedded connection, so the holding
 * transaction would block the request whether or not it asked for the row.
 *
 *   TODOU_TEST_POSTGRES_URL=postgres://postgres:pg@127.0.0.1:54329/postgres \
 *     pnpm --filter @todou/server exec vitest run test/admin-users-postgres.test.ts
 */
const PG_URL = process.env.TODOU_TEST_POSTGRES_URL;

describe.skipIf(!PG_URL)("an admin write waits for the actor's row", () => {
  let t: TestApp;
  // The database persists across runs; a unique suffix isolates each one.
  const tag = `admpg-${Date.now().toString(36)}`;

  beforeAll(async () => {
    t = await makeTestApp("shared", { systemUrl: PG_URL });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("reads the actor after the lock is released, and refuses a disabled one", async () => {
    const root = await addUserWithToken(t.ctx, `${tag}-root`, {
      instanceAdmin: true,
      scopes: ["auth"],
    });
    const other = await addUserWithToken(t.ctx, `${tag}-other`, {
      instanceAdmin: true,
    });
    const system = t.ctx.router.system();

    let release!: () => void;
    let acquired!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const holder = system.transaction(async (tx) => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, root.user.id))
        .for("update");
      await tx
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, root.user.id));
      acquired();
      await held;
    });
    await locked;

    // Authenticates against the committed row — still a live admin — and
    // then has to take the same row's lock to write.
    let settled = false;
    const write = Promise.resolve(
      t.app.request(`/api/admin/users/${other.user.id}/instance-admin`, {
        method: "PUT",
        headers: { ...root.headers, "content-type": "application/json" },
        body: JSON.stringify({ instance_admin: false }),
      }),
    ).then((res) => {
      settled = true;
      return res;
    });

    await new Promise((resolve) => setTimeout(resolve, 400));
    // The discriminating assertion: without `for update` the write does not
    // care that this transaction sits on the row, and has long finished.
    expect(settled).toBe(false);

    release();
    await holder;
    const res = await write;
    expect(res.status).toBe(403);
    expect((await json(res)).error.message).toBe("instance admin required");

    const [after] = await system
      .select()
      .from(users)
      .where(eq(users.id, other.user.id));
    expect(after?.isInstanceAdmin).toBe(true);
  });
});
