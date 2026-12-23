import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { asc } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attachments } from "../src/db/project-schema.ts";
import { EncodedObjectError } from "../src/errors.ts";
import { backfillDimensions } from "../src/services/dimension-backfill.ts";
import { HEAD_BYTES, measureStored } from "../src/services/image-dimensions.ts";
import { copyMissing } from "../src/services/storage-admin.ts";
import { FsStorage } from "../src/storage/fs.ts";
import { readStart } from "../src/storage/read.ts";
import type { S3Storage } from "../src/storage/s3.ts";
import type { StorageBackend } from "../src/storage/types.ts";
import { type FakeS3, startFakeS3 } from "./fake-s3.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { PNG } from "./image-fixtures.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** A stream of `total` 64 KiB chunks that counts the ones asked of it. */
function counted(total: number) {
  const chunk = Buffer.alloc(64 * 1024);
  let given = 0;
  const stream = Readable.from(
    (function* () {
      while (given < total) {
        given++;
        yield chunk;
      }
    })(),
  );
  return { stream, given: () => given };
}

describe("reading the start of a stored object (T-1047)", () => {
  it("stops at the limit and closes the stream", async () => {
    const { stream, given } = counted(1000);
    // The length alone: a failure would print a Buffer byte by byte.
    expect((await readStart(stream, 100_000)).length).toBe(100_000);
    expect(stream.destroyed).toBe(true);
    // Two chunks cover the limit; the rest is what a stream reads ahead.
    expect(given()).toBeLessThan(40);
  });

  it("gives a shorter object whole", async () => {
    const short = await readStart(Readable.from([Buffer.from("abc")]), 10);
    expect(short.toString()).toBe("abc");
    expect((await readStart(Readable.from([]), 10)).length).toBe(0);
  });

  it("measures an image from no more than its head, whatever the store sends", async () => {
    const { stream, given } = counted(1000);
    const storage = {
      getStream: async () => ({ stream, size: 10 }),
    } as unknown as StorageBackend;
    expect(await measureStored(storage, "k", 10)).toBeNull();
    expect(stream.destroyed).toBe(true);
    expect(given()).toBeLessThan(HEAD_BYTES / (64 * 1024) + 40);
  });
});

describe("objects stored with a Content-Encoding (T-1047)", () => {
  let fake: FakeS3;
  let t: TestApp;
  let storage: S3Storage;
  let cookie: string;
  const packed = brotliCompressSync(PNG);

  beforeAll(async () => {
    fake = await startFakeS3();
    t = await makeTestApp("shared", { s3: { endpoint: fake.url } });
    storage = t.ctx.storage as S3Storage;
    cookie = await t.login();
    const created = await api("/projects", { slug: "enc", name: "Enc" });
    expect(created.status).toBe(201);
  });

  afterAll(async () => {
    await t.cleanup();
    await fake.close();
  });

  const api = (path: string, body?: unknown) =>
    t.app.request(`/api${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  function stored(key: string, bytes: Uint8Array, encoding?: string) {
    fake.objects.set(key, Buffer.from(bytes));
    if (encoding !== undefined) fake.encodings.set(key, encoding);
  }

  it.each([
    ["br", packed],
    ["gzip", gzipSync(PNG)],
    ["GZIP", gzipSync(PNG)],
    ["aws-chunked, gzip", gzipSync(PNG)],
    ["not-a-coding", PNG],
  ])("refuses one under %s, whole or in part", async (encoding, bytes) => {
    stored("coded", bytes, encoding);
    await expect(storage.getStream("coded")).rejects.toBeInstanceOf(
      EncodedObjectError,
    );
    await expect(
      storage.getStream("coded", { start: 0, end: bytes.length - 1 }),
    ).rejects.toBeInstanceOf(EncodedObjectError);
  });

  it.each([undefined, "identity", "aws-chunked", "AWS-Chunked"])(
    "reads one under %s as it is",
    async (encoding) => {
      stored("plain", PNG, encoding);
      const { stream, size } = await storage.getStream("plain");
      expect(size).toBe(PNG.length);
      expect(await buffer(stream)).toEqual(Buffer.from(PNG));
      fake.encodings.delete("plain");
    },
  );

  it("copies the bytes and none of the headers they were sent with", async () => {
    const { url } = await storage.presignPut("from", packed.length);
    const put = await fetch(url, {
      method: "PUT",
      body: packed,
      headers: { "content-encoding": "br" },
    });
    expect(put.status).toBe(200);
    expect(fake.encodings.get("from")).toBe("br");

    await storage.copy("from", "to");

    expect(fake.encodings.has("to")).toBe(false);
    const { stream, size } = await storage.getStream("to");
    expect(size).toBe(packed.length);
    expect(await buffer(stream)).toEqual(packed);
  });

  it("registers a direct upload as the bytes that were sent", async () => {
    const requested = await api("/projects/enc/attachments/direct-uploads", {
      filename: "a.png",
      content_type: "image/png",
      size: packed.length,
      draft: true,
    });
    expect(requested.status).toBe(201);
    const ticket = await json(requested);
    const put = await fetch(ticket.url, {
      method: "PUT",
      body: packed,
      headers: { ...ticket.headers, "content-encoding": "br" },
    });
    expect(put.status).toBe(200);
    const completed = await api(
      `/projects/enc/attachments/direct-uploads/${ticket.upload_id}/complete`,
    );
    expect(completed.status).toBe(201);
    const attachment = await json(completed);
    // Those bytes are no PNG, and nothing unpacks them to find one.
    expect(attachment).toMatchObject({ size: packed.length });
    expect(attachment.width ?? null).toBeNull();

    const raw = await t.app.request(
      `/api/projects/enc/attachments/${attachment.id}/raw`,
      { headers: { cookie } },
    );
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-length")).toBe(String(packed.length));
    expect(Buffer.from(await raw.arrayBuffer())).toEqual(packed);
  });

  it("answers 502 for one an earlier version registered, sending none of it", async () => {
    const found = await registered("early.png", packed, "br");
    const raw = await t.app.request(
      `/api/projects/enc/attachments/${found}/raw`,
      { headers: { cookie } },
    );
    expect(raw.status).toBe(502);
    expect((await json(raw)).error.code).toBe("upstream_storage");
  });

  it("settles the size of such an image once, instead of at every start", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await registered("unmeasured.png", packed, "br");
      const signal = new AbortController().signal;
      expect(await backfillDimensions(t.ctx, signal)).toMatchObject({
        failed: 0,
        measured: 0,
      });
      expect(logged).not.toHaveBeenCalled();
      const rows = await (await db())
        .select()
        .from(attachments)
        .orderBy(asc(attachments.id));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.measured && row.width === null)).toBe(
        true,
      );
    } finally {
      logged.mockRestore();
    }
  });

  it("counts one as failed when moving the storage, and writes nothing", async () => {
    stored("moving", packed, "br");
    const root = new FsStorage(testTmpDir("todou-stored-bytes-"));
    const lines: string[] = [];
    expect(
      await copyMissing(storage, root, [{ key: "moving", origin: "x" }], {
        dryRun: false,
        log: (line) => lines.push(line),
      }),
    ).toEqual({ copied: 0, skipped: 0, failed: 1 });
    expect(lines.join("\n")).toContain("encoded object");
    expect(await root.head("moving")).toBeNull();
  });

  const db = async () => {
    const project = await json(
      await t.app.request("/api/projects/enc", { headers: { cookie } }),
    );
    return t.ctx.router.forProject({ id: project.id, slug: "enc" });
  };

  /** An attachment row over an object that still carries its coding. */
  async function registered(
    filename: string,
    bytes: Uint8Array,
    encoding: string,
  ): Promise<number> {
    const project = await json(
      await t.app.request("/api/projects/enc", { headers: { cookie } }),
    );
    stored(filename, bytes, encoding);
    const [row] = await (await db())
      .insert(attachments)
      .values({
        projectId: project.id,
        uploaderId: 1,
        filename,
        contentType: "image/png",
        size: bytes.length,
        storageKey: filename,
        draft: true,
      })
      .returning({ id: attachments.id });
    return row?.id as number;
  }
});
