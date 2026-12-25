import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { constants, zstdCompressSync } from "node:zlib";
import { type ServerType, serve } from "@hono/node-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { TestHooks } from "../src/bootstrap.ts";
import { CLI_DOWNLOAD_SLOTS } from "../src/routes/cli-dist.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

/**
 * Over real sockets, because what is counted is connections that stopped
 * reading: under `app.request` there is no socket to fill (T-661).
 */

/** More than a loopback connection's kernel buffers swallow. */
const BIG = 32 << 20;
/**
 * Just under one 4 MiB chunk of the decompressor. A reader that stops after its
 * first bytes and the kernel take 3.91 MB between them (measured 2026-12-25).
 */
const TAIL = 4_190_000;

const BODIES = {
  // Random, so the stored bytes are as many as the served ones.
  big: randomBytes(BIG),
  // Zeros, so it leaves the decompressor as one chunk: the server is then
  // done reading it while all of it is still queued on the socket.
  tail: Buffer.alloc(TAIL),
};

function packDist(): string {
  const dir = testTmpDir("todou-cli-queue-");
  const artifacts = Object.entries(BODIES).map(([name, body]) => {
    const packed = zstdCompressSync(body, {
      params: { [constants.ZSTD_c_compressionLevel]: 1 },
    });
    writeFileSync(join(dir, `${name}.zst`), packed);
    return {
      name,
      os: "linux",
      arch: "amd64",
      kind: "binary",
      size: body.byteLength,
      compressed_size: packed.byteLength,
      sha256: createHash("sha256").update(body).digest("hex"),
    };
  });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ version: "v0", artifacts }),
  );
  return dir;
}

describe("CLI downloads under way at once", () => {
  let t: TestApp;
  const servers: ServerType[] = [];
  const sockets: Socket[] = [];

  beforeAll(async () => {
    t = await makeTestApp("shared", { cliDistDir: packDist() });
  });
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    for (const server of servers.splice(0)) {
      if ("closeAllConnections" in server) server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
  afterAll(() => t.cleanup());

  /** One app per test, all over one database: each has its own line. */
  const start = async (
    cliDownloads: NonNullable<TestHooks["cliDownloads"]> = {},
  ): Promise<number> => {
    const app = createApp({ ...t.ctx, testHooks: { cliDownloads } });
    const server = serve({ fetch: app.fetch, port: 0 });
    servers.push(server);
    if (!server.listening) await once(server, "listening");
    return (server.address() as AddressInfo).port;
  };

  const open = (port: number, head: string): Socket => {
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    sockets.push(socket);
    socket.write(head);
    return socket;
  };

  const getHead = (name: string, encoding = "identity") =>
    `GET /api/cli/${name} HTTP/1.1\r\nHost: todou.test\r\n` +
    `Accept-Encoding: ${encoding}\r\n\r\n`;

  /** A download that got its first bytes and then stopped reading. */
  const stall = async (port: number, name = "big", encoding?: string) => {
    const socket = open(port, getHead(name, encoding));
    const [first] = (await once(socket, "data")) as [Buffer];
    socket.pause();
    expect(first.toString("latin1")).toMatch(/^HTTP\/1\.1 200 /);
    return socket;
  };

  const fill = async (port: number) => {
    const stalled: Socket[] = [];
    for (let i = 0; i < CLI_DOWNLOAD_SLOTS; i++) {
      stalled.push(await stall(port));
    }
    return stalled;
  };

  type Answer = {
    status: number;
    headers: Record<string, unknown>;
    body: Buffer;
  };
  const ask = (
    port: number,
    options: {
      method?: string;
      path?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          port,
          host: "127.0.0.1",
          agent: false,
          method: options.method ?? "GET",
          path: options.path ?? "/api/cli/big",
          headers: options.headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(options.body);
    });

  const settledWithin = (promise: Promise<unknown>, ms: number) =>
    Promise.race([promise.then(() => true), delay(ms).then(() => false)]);

  /**
   * As many downloads at once as there are places. Only for a server with no
   * line, where one place still missing turns one of them away.
   */
  const everyPlaceFree = async (port: number) => {
    const all = Array.from({ length: CLI_DOWNLOAD_SLOTS }, () => 200);
    await expect
      .poll(() => Promise.all(all.map(async () => (await ask(port)).status)), {
        timeout: 5_000,
      })
      .toEqual(all);
  };

  it("makes one more wait, and serves it whole once a place is free", async () => {
    const port = await start();
    const [first] = await fill(port);
    const waiting = ask(port);
    expect(await settledWithin(waiting, 300)).toBe(false);
    first?.destroy();
    const answer = await waiting;
    expect(answer.status).toBe(200);
    expect(answer.body.byteLength).toBe(BIG);
  });

  it("answers 429 with Retry-After when the wait runs out", async () => {
    const port = await start({ queueWaitMs: 100 });
    await fill(port);
    const answer = await ask(port);
    expect(answer.status).toBe(429);
    expect(Number(answer.headers["retry-after"])).toBeGreaterThan(0);
    // The file's own headers must not describe the error.
    expect(answer.headers.etag).toBeUndefined();
    expect(answer.headers["content-disposition"]).toBeUndefined();
    expect(JSON.parse(answer.body.toString())).toMatchObject({
      error: { code: "rate_limited" },
    });
  });

  it("answers 429 at once when the line is full", async () => {
    const port = await start({ queueMax: 0 });
    await fill(port);
    expect((await ask(port)).status).toBe(429);
  });

  it("counts stored and decompressed downloads together", async () => {
    const port = await start({ queueWaitMs: 100 });
    await stall(port, "big", "zstd");
    await stall(port, "big", "zstd");
    await stall(port, "big", "identity");
    for (const encoding of ["zstd", "identity"]) {
      const answer = await ask(port, {
        headers: { "accept-encoding": encoding },
      });
      expect(answer.status).toBe(429);
    }
  });

  it("cuts a download nobody reads, and gives its place away", async () => {
    const port = await start({ stallMs: 300 });
    const stalled = await fill(port);
    // Not one of them reads again before this is answered, so a place can
    // only have come from the server giving up on them.
    expect((await ask(port)).status).toBe(200);
    for (const socket of stalled) {
      const close = once(socket, "close");
      let received = 0;
      socket.on("data", (chunk: Buffer) => {
        received += chunk.byteLength;
      });
      socket.resume();
      await close;
      expect(received).toBeLessThan(BIG);
    }
  });

  it("keeps the place until the tail has left or its reader has", async () => {
    const port = await start({ queueMax: 0 });
    const stalled: Socket[] = [];
    for (let i = 0; i < CLI_DOWNLOAD_SLOTS; i++) {
      stalled.push(await stall(port, "tail"));
    }
    await delay(200);
    expect((await ask(port)).status).toBe(429);
    for (const socket of stalled) socket.destroy();
    await everyPlaceFree(port);
  });

  it("lets a waiter that hangs up out of the line", async () => {
    const port = await start({ queueMax: 1 });
    const [first] = await fill(port);
    const quitter = open(port, getHead("big"));
    await expect
      .poll(async () => (await ask(port)).status, { timeout: 5_000 })
      .toBe(429);
    quitter.destroy();
    await delay(100);
    const waiting = ask(port);
    first?.destroy();
    expect((await waiting).status).toBe(200);
  });

  it("answers HEAD and 304 without a place, however often", async () => {
    const port = await start({ queueMax: 0 });
    const etag = (await ask(port, { method: "HEAD" })).headers.etag as string;
    await fill(port);
    for (let i = 0; i <= CLI_DOWNLOAD_SLOTS; i++) {
      const head = await ask(port, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers["content-length"]).toBe(String(BIG));
      const held = await ask(port, { headers: { "if-none-match": etag } });
      expect(held.status).toBe(304);
    }
  });

  it("takes back every place of a connection that pipelined its requests", async () => {
    const port = await start({ queueMax: 0 });
    const socket = open(port, getHead("big").repeat(CLI_DOWNLOAD_SLOTS));
    await once(socket, "data");
    socket.pause();
    await expect
      .poll(async () => (await ask(port)).status, { timeout: 5_000 })
      .toBe(429);
    socket.destroy();
    await everyPlaceFree(port);
  });

  it("takes back the places a batch asked for and threw away", async () => {
    const port = await start({ queueWaitMs: 2_000 });
    const requests = Array.from({ length: CLI_DOWNLOAD_SLOTS + 1 }, (_, i) => ({
      url: `/cli/big?n=${i}`,
    }));
    const batch = await ask(port, {
      method: "POST",
      path: "/api/batch",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requests }),
    });
    const { responses } = JSON.parse(batch.body.toString()) as {
      responses: Array<{ body: { error: { code: string } } }>;
    };
    expect(responses.map((r) => r.body.error.code)).toEqual(
      requests.map(() => "batch_target_not_json"),
    );
    expect((await ask(port)).status).toBe(200);
  });
});
