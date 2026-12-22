import { randomUUID } from "node:crypto";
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
import type { Db } from "../src/db/driver.ts";
import { attachments } from "../src/db/project-schema.ts";
import {
  backfillDimensions,
  runDimensionBackfill,
} from "../src/services/dimension-backfill.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { JPEG, PNG, pngDeclaring } from "./image-fixtures.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type GetStream = TestApp["ctx"]["storage"]["getStream"];

const NEVER = new AbortController().signal;
const NOTHING = { measured: 0, unreadable: 0, notImages: 0, failed: 0 };

/** Two projects in a database each, so a pass has to visit both. */
describe("backfillDimensions", () => {
  let t: TestApp;
  let first: { id: number; db: Db };
  let second: { id: number; db: Db };
  let getStream: MockInstance<GetStream>;
  /** The store's own read, for a stub to fall through to. */
  let read: GetStream;

  beforeEach(async () => {
    t = await makeTestApp("dedicated");
    const cookie = await t.login();
    const create = async (slug: string) => {
      const project = await json(
        await t.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ slug, name: slug }),
        }),
      );
      const id = project.id as number;
      return { id, db: await t.ctx.router.forProject({ id, slug }) };
    };
    first = await create("first");
    second = await create("second");
    read = t.ctx.storage.getStream.bind(t.ctx.storage);
    getStream = vi.spyOn(t.ctx.storage, "getStream");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await t.cleanup();
  });

  /**
   * A file uploaded before sizes were kept: the row the migration leaves.
   * Loose drafts, which need no card; the pass does not tell them apart.
   */
  async function old(
    where: { id: number; db: Db },
    filename: string,
    bytes: Uint8Array | null,
    contentType = "image/png",
  ): Promise<string> {
    const storageKey = randomUUID();
    if (bytes !== null) await t.ctx.storage.put(storageKey, bytes);
    await where.db.insert(attachments).values({
      projectId: where.id,
      uploaderId: 1,
      filename,
      contentType,
      size: bytes?.byteLength ?? 10,
      storageKey,
      draft: true,
    });
    return storageKey;
  }

  const sizes = async (db: Db) =>
    (await db.select().from(attachments).orderBy(asc(attachments.id))).map(
      (row) => [row.filename, row.width, row.height, row.measured],
    );

  it("gives old images their size, in every project's database", async () => {
    await old(first, "a.png", PNG);
    await old(first, "b.jpg", JPEG, "image/jpeg");
    await old(second, "c.png", pngDeclaring(1280, 900));

    expect(await backfillDimensions(t.ctx, NEVER)).toEqual({
      ...NOTHING,
      measured: 3,
    });
    expect(await sizes(first.db)).toEqual([
      ["a.png", 40, 24, true],
      ["b.jpg", 40, 24, true],
    ]);
    expect(await sizes(second.db)).toEqual([["c.png", 1280, 900, true]]);
  });

  it("settles a file that is no image without opening it", async () => {
    await old(first, "notes.txt", PNG, "text/plain");
    expect(await backfillDimensions(t.ctx, NEVER)).toEqual({
      ...NOTHING,
      notImages: 1,
    });
    expect(await sizes(first.db)).toEqual([["notes.txt", null, null, true]]);
    expect(getStream).not.toHaveBeenCalled();
  });

  it("settles an image that is gone or cannot be read", async () => {
    await old(first, "gone.png", null);
    await old(first, "broken.png", PNG.subarray(0, 20));
    await old(first, "empty.png", new Uint8Array());
    expect(await backfillDimensions(t.ctx, NEVER)).toEqual({
      ...NOTHING,
      unreadable: 3,
    });
    expect(await sizes(first.db)).toEqual([
      ["gone.png", null, null, true],
      ["broken.png", null, null, true],
      ["empty.png", null, null, true],
    ]);
  });

  it("leaves a file the store would not give up, and goes on", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const stuck = await old(first, "stuck.png", PNG);
    await old(first, "after.png", PNG);
    await old(second, "other.png", PNG);
    getStream.mockImplementation((key, range) =>
      key === stuck
        ? Promise.reject(new Error("store is away"))
        : read(key, range),
    );

    expect(await backfillDimensions(t.ctx, NEVER)).toEqual({
      ...NOTHING,
      measured: 2,
      failed: 1,
    });
    expect(logged).toHaveBeenCalledOnce();
    expect(await sizes(first.db)).toEqual([
      ["stuck.png", null, null, false],
      ["after.png", 40, 24, true],
    ]);
    expect(await sizes(second.db)).toEqual([["other.png", 40, 24, true]]);

    getStream.mockImplementation(read);
    expect(await backfillDimensions(t.ctx, NEVER)).toEqual({
      ...NOTHING,
      measured: 1,
    });
  });

  it("reads nothing the second time", async () => {
    await old(first, "a.png", PNG);
    await old(first, "gone.png", null);
    await old(first, "notes.txt", PNG, "text/plain");
    await backfillDimensions(t.ctx, NEVER);
    getStream.mockClear();
    expect(await backfillDimensions(t.ctx, NEVER)).toEqual(NOTHING);
    expect(getStream).not.toHaveBeenCalled();
  });

  it("stops after the batch in hand, and the next run does the rest", async () => {
    for (let i = 0; i < 130; i++) await old(first, `${i}.png`, PNG);
    await old(second, "other.png", PNG);
    const stop = new AbortController();
    getStream.mockImplementation((key, range) => {
      stop.abort();
      return read(key, range);
    });

    expect((await backfillDimensions(t.ctx, stop.signal)).measured).toBe(100);
    const cut = await sizes(first.db);
    expect(cut.filter(([, , , measured]) => measured)).toHaveLength(100);
    expect(await sizes(second.db)).toEqual([["other.png", null, null, false]]);

    expect((await backfillDimensions(t.ctx, NEVER)).measured).toBe(31);
    expect((await sizes(first.db)).every(([, width]) => width === 40)).toBe(
      true,
    );
  });

  it("reads at most four files at a time", async () => {
    for (let i = 0; i < 12; i++) await old(first, `${i}.png`, PNG);
    let open = 0;
    let most = 0;
    getStream.mockImplementation(async (key, range) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open--;
      return read(key, range);
    });
    await backfillDimensions(t.ctx, NEVER);
    expect(most).toBe(4);
  });

  it("reports once at the end, and says nothing when there was nothing to do", async () => {
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDimensionBackfill(t.ctx);
    expect(said).not.toHaveBeenCalled();

    await old(first, "a.png", PNG);
    await old(first, "gone.png", null);
    await runDimensionBackfill(t.ctx);
    expect(said.mock.calls).toEqual([
      [
        "attachment sizes: 1 image(s) measured, 1 without a readable size, " +
          "0 failed; 0 other file(s) skipped",
      ],
    ]);
  });
});
