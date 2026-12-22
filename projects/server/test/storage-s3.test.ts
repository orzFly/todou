import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { type Config, ConfigError, loadConfig } from "../src/config.ts";
import { NotFoundError, UpstreamError } from "../src/errors.ts";
import { S3Storage } from "../src/storage/s3.ts";
import { type FakeS3, startFakeS3 } from "./fake-s3.ts";

function s3Config(
  endpoint: string,
  extra: Record<string, string> = {},
): Config {
  const entries: Record<string, string> = {
    endpoint: `'${endpoint}'`,
    bucket: "'test-bucket'",
    access_key_id: "'test-ak'",
    secret_access_key: "'test-sk'",
    retries: "2",
    request_timeout_ms: "2000",
    ...extra,
  };
  return loadConfig({
    tomlSource: [
      "[storage]",
      'backend = "s3"',
      "[storage.s3]",
      ...Object.entries(entries).map(([k, v]) => `${k} = ${v}`),
    ].join("\n"),
    env: {},
  });
}

function makeStorage(
  endpoint: string,
  extra: Record<string, string> = {},
): S3Storage {
  const config = s3Config(endpoint, extra);
  if (!config.s3Credentials) throw new Error("credentials not resolved");
  return new S3Storage(config.storage.s3, config.s3Credentials);
}

describe("S3Storage against fake S3", () => {
  let fake: FakeS3;
  let storage: S3Storage;

  beforeAll(async () => {
    fake = await startFakeS3();
    storage = makeStorage(fake.url);
  });

  afterAll(async () => {
    await fake.close();
  });

  it("round-trips put → head → getStream → delete", async () => {
    const data = new TextEncoder().encode("hello blob");
    await storage.put("aa/bb/roundtrip", data);
    expect(fake.objects.get("aa/bb/roundtrip")?.toString()).toBe("hello blob");

    expect(await storage.head("aa/bb/roundtrip")).toEqual({ size: 10 });

    const { stream, size } = await storage.getStream("aa/bb/roundtrip");
    expect(size).toBe(10);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("hello blob");

    await storage.delete("aa/bb/roundtrip");
    expect(await storage.head("aa/bb/roundtrip")).toBeNull();
  });

  it("reads one span of an object by Range (T-806)", async () => {
    await storage.put("aa/bb/span", new TextEncoder().encode("hello blob"));
    const { stream, size } = await storage.getStream("aa/bb/span", {
      start: 1,
      end: 3,
    });
    expect(size).toBe(3);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("ell");
    expect(fake.requests.at(-1)).toEqual({
      method: "GET",
      key: "aa/bb/span",
      range: "bytes=1-3",
    });
  });

  // Relaying a 200 as the requested span would send the whole object under a
  // Content-Range naming three bytes of it.
  it("refuses a store that answers a ranged get with the whole object", async () => {
    const whole = createServer((_req, res) => {
      res.writeHead(200, { "content-length": "10" });
      res.end("hello blob");
    });
    await new Promise<void>((r) => whole.listen(0, "127.0.0.1", r));
    const { port } = whole.address() as AddressInfo;
    const storage = makeStorage(`http://127.0.0.1:${port}`, { retries: "0" });
    await expect(
      storage.getStream("aa/bb/ignored", { start: 0, end: 1 }),
    ).rejects.toBeInstanceOf(UpstreamError);
    whole.close();
  });

  it("maps a missing object to NotFoundError on get", async () => {
    await expect(storage.getStream("aa/bb/ghost")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("treats deleting the absent as success", async () => {
    await expect(storage.delete("aa/bb/ghost")).resolves.toBeUndefined();
  });

  it("presigns download URLs carrying disposition and type", async () => {
    await storage.put("aa/bb/pretty", new TextEncoder().encode("body"));
    const presigned = await storage.urlFor("aa/bb/pretty", {
      filename: 'na"me.txt',
      contentType: "text/plain",
    });
    expect(presigned).not.toBeNull();
    const url = presigned?.url as string;
    const parsed = new URL(url);
    expect(parsed.searchParams.get("X-Amz-Signature")).toBeTruthy();
    expect(parsed.searchParams.get("response-content-disposition")).toBe(
      "attachment; filename=\"na_me.txt\"; filename*=UTF-8''na%22me.txt",
    );

    // The fake verifies the signature for real, so a plain unauthenticated
    // fetch proves the presign is valid end to end.
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(
      "attachment; filename=\"na_me.txt\"; filename*=UTF-8''na%22me.txt",
    );
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(await res.text()).toBe("body");
  });

  it("presigns an inline disposition when asked to (T-934)", async () => {
    await storage.put("aa/bb/inline", new TextEncoder().encode("shown"));
    const presigned = await storage.urlFor("aa/bb/inline", {
      filename: "shot.png",
      contentType: "image/png",
      disposition: "inline",
    });
    const url = presigned?.url as string;
    expect(new URL(url).searchParams.get("response-content-disposition")).toBe(
      'inline; filename="shot.png"',
    );
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(
      'inline; filename="shot.png"',
    );
  });

  it("presigns no disposition without a filename (T-934)", async () => {
    await storage.put("aa/bb/bare", new TextEncoder().encode("bare"));
    const presigned = await storage.urlFor("aa/bb/bare", {
      contentType: "text/plain",
    });
    const url = new URL(presigned?.url as string);
    expect(url.searchParams.has("response-content-disposition")).toBe(false);
    expect(url.searchParams.get("response-content-type")).toBe("text/plain");
  });

  it("enforces the signed content-length on presigned PUTs", async () => {
    const { url } = await storage.presignPut("aa/bb/sized", 9);
    const wrong = await fetch(url, {
      method: "PUT",
      body: "far too many bytes",
    });
    expect(wrong.status).toBe(403);
    expect(fake.objects.has("aa/bb/sized")).toBe(false);

    const right = await fetch(url, { method: "PUT", body: "nine byte" });
    expect(right.status).toBe(200);
    expect(fake.objects.get("aa/bb/sized")?.toString()).toBe("nine byte");
  });

  it("pins the client checksum when provided", async () => {
    const body = "checksummed content";
    const sha256 = createHash("sha256").update(body).digest("base64");
    const { url, headers } = await storage.presignPut(
      "aa/bb/checked",
      body.length,
      sha256,
    );
    expect(headers["x-amz-checksum-sha256"]).toBe(sha256);

    const tampered = await fetch(url, {
      method: "PUT",
      headers,
      body: "checksummed CONTENT",
    });
    expect(tampered.status).toBe(400);

    const ok = await fetch(url, { method: "PUT", headers, body });
    expect(ok.status).toBe(200);
  });

  it("retries transient 5xx and succeeds", async () => {
    await storage.put("aa/bb/retry", new TextEncoder().encode("x"));
    const before = fake.requests.length;
    fake.failNext(2, 500);
    const { size } = await storage.getStream("aa/bb/retry");
    expect(size).toBe(1);
    expect(fake.requests.length - before).toBe(3);
  });

  it("gives up after configured retries with UpstreamError", async () => {
    fake.failNext(3, 500);
    await expect(storage.head("aa/bb/retry")).rejects.toBeInstanceOf(
      UpstreamError,
    );
  });

  it("does not retry non-429 4xx", async () => {
    const before = fake.requests.length;
    fake.failNext(1, 403);
    await expect(storage.head("aa/bb/retry")).rejects.toBeInstanceOf(
      UpstreamError,
    );
    expect(fake.requests.length - before).toBe(1);
  });

  it("passes checkBucket against a live bucket", async () => {
    await expect(storage.checkBucket()).resolves.toBeUndefined();
  });
});

describe("S3Storage key prefix and public endpoint", () => {
  let fake: FakeS3;

  beforeAll(async () => {
    fake = await startFakeS3();
  });

  afterAll(async () => {
    await fake.close();
  });

  it("prefixes object keys without touching stored keys", async () => {
    const storage = makeStorage(fake.url, { key_prefix: "'todou/prod'" });
    await storage.put("aa/bb/k", new TextEncoder().encode("v"));
    expect(fake.objects.has("todou/prod/aa/bb/k")).toBe(true);
    expect(await storage.head("aa/bb/k")).toEqual({ size: 1 });
  });

  it("signs presigned URLs against the public endpoint", async () => {
    const storage = makeStorage(fake.url, {
      public_endpoint: "'https://files.example.com'",
    });
    await storage.put("aa/bb/pub", new TextEncoder().encode("v"));
    const presigned = await storage.urlFor("aa/bb/pub");
    expect(presigned?.url).toMatch(/^https:\/\/files\.example\.com\//);
  });
});

describe("S3Storage as a CSP source (T-1021)", () => {
  it("names the bucket where it is in the path, on the endpoint browsers use", () => {
    expect(
      makeStorage("http://127.0.0.1:9000", {
        public_endpoint: "'https://store.example/s3/'",
      }).browserSource(),
    ).toBe("https://store.example/s3/test-bucket/");
    expect(makeStorage("http://127.0.0.1:9000").browserSource()).toBe(
      "http://127.0.0.1:9000/test-bucket/",
    );
  });

  it("is the bucket's own host where the bucket is in the name", () => {
    expect(
      makeStorage("https://s3.example:8443", {
        force_path_style: "false",
      }).browserSource(),
    ).toBe("https://test-bucket.s3.example:8443");
  });
});

describe("S3Storage download presigns aligned to a window (T-932)", () => {
  // 2026-01-01T00:00:00Z: a UTC midnight, so a multiple of 8 hours.
  const S = 1_767_225_600;
  const W = S + 28_800;
  let fake: FakeS3;

  beforeAll(async () => {
    fake = await startFakeS3();
  });

  afterAll(async () => {
    await fake.close();
  });

  beforeEach(() => {
    // Date only: the fake store checks expiry against Date.now(), and real
    // timers keep the requests' own timeouts working.
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const at = (seconds: number) => vi.setSystemTime(seconds * 1000);

  it("hands out one URL per window, dated at the window's start", async () => {
    const storage = makeStorage(fake.url);
    at(S);
    await storage.put("aa/bb/same", new TextEncoder().encode("v"));
    const opts = { filename: "shot.png", contentType: "image/png" };
    const signed = [];
    for (const second of [S, S + 1, W - 1]) {
      at(second);
      signed.push(await storage.urlFor("aa/bb/same", opts));
    }
    const [first] = signed;
    for (const each of signed) expect(each?.url).toBe(first?.url);
    expect(first?.cacheableUntil).toEqual(new Date(W * 1000));
    const params = new URL(first?.url as string).searchParams;
    expect(params.get("X-Amz-Date")).toBe("20260101T000000Z");
    expect(params.get("X-Amz-Expires")).toBe("86400");
    expect(params.get("response-cache-control")).toBe(
      "private, max-age=28800, immutable",
    );

    at(W);
    const next = await storage.urlFor("aa/bb/same", opts);
    expect(next?.url).not.toBe(first?.url);
    expect(new URL(next?.url as string).searchParams.get("X-Amz-Date")).toBe(
      "20260101T080000Z",
    );
  });

  it("keeps a link signed at the window's end valid until start + expiry", async () => {
    const storage = makeStorage(fake.url);
    at(S);
    await storage.put("aa/bb/late", new TextEncoder().encode("late"));
    at(W - 1);
    const url = (await storage.urlFor("aa/bb/late"))?.url as string;

    at(S + 86_400 - 1);
    const live = await fetch(url);
    expect(live.status).toBe(200);
    expect(live.headers.get("cache-control")).toBe(
      "private, max-age=28800, immutable",
    );
    expect(await live.text()).toBe("late");

    at(S + 86_400 + 1);
    const dead = await fetch(url);
    expect(dead.status).toBe(403);
    await dead.body?.cancel();
  });

  it("signs at the current second when alignment is off", async () => {
    const storage = makeStorage(fake.url, { presign_align_seconds: "0" });
    at(S + 1234);
    const presigned = await storage.urlFor("aa/bb/now");
    expect(presigned?.cacheableUntil).toBeNull();
    const params = new URL(presigned?.url as string).searchParams;
    expect(params.get("X-Amz-Date")).toBe("20260101T002034Z");
    expect(params.has("response-cache-control")).toBe(false);
  });
});

describe("S3Storage upstream failures", () => {
  it("times out a stalled upstream and reports UpstreamError", async () => {
    const stalled = createServer(() => {
      // Never respond; the client's AbortSignal has to cut the cord.
    });
    await new Promise<void>((r) => stalled.listen(0, "127.0.0.1", r));
    const { port } = stalled.address() as AddressInfo;
    const storage = makeStorage(`http://127.0.0.1:${port}`, {
      request_timeout_ms: "200",
      retries: "0",
    });
    await expect(storage.head("aa/bb/never")).rejects.toBeInstanceOf(
      UpstreamError,
    );
    stalled.close();
  });

  it("fails checkBucket with ConfigError when unreachable", async () => {
    const storage = makeStorage("http://127.0.0.1:1", {
      request_timeout_ms: "300",
      retries: "0",
    });
    await expect(storage.checkBucket()).rejects.toBeInstanceOf(ConfigError);
  });
});
