import { EventEmitter } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { Readable } from "node:stream";
import type { ExternalImages, ExternalImageUrls } from "@todou/shared";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { STALL_MS } from "../src/http/slot-queue.ts";
import { EXTERNAL_IMAGE_URLS_LIMIT } from "../src/routes/external-image-urls.ts";
import {
  IMAGE_PROXY_LIMIT,
  IMAGE_PROXY_SLOTS,
} from "../src/services/external-image/app.ts";
import {
  FETCH_TIMEOUT_MS,
  MAX_IMAGE_BYTES,
} from "../src/services/external-image/fetch.ts";
import { imageAddresses } from "../src/services/external-image/scan.ts";
import { imageSigner } from "../src/services/external-image/sign.ts";
import {
  addUserWithToken,
  type ConfigOverrides,
  makeTestApp,
  type TestApp,
} from "./helpers.ts";

/** The image proxy (T-1021): who gets an address on it, and what it fetches. */

vi.mock("../src/services/external-image/scan.ts", async (original) => {
  const actual =
    await original<typeof import("../src/services/external-image/scan.ts")>();
  return { ...actual, imageAddresses: vi.fn(actual.imageAddresses) };
});

/**
 * A public address on one of this machine's own interfaces. The public ones
 * here are example.com's, and its neighbours: the ranges reserved for
 * documentation are refused as private ones are. None is ever dialled.
 */
const INTERFACE = "93.184.216.99";
vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return {
    ...actual,
    networkInterfaces: () => ({
      ...actual.networkInterfaces(),
      test0: [{ address: INTERFACE }],
    }),
  };
});

const TODOU = "https://todou.test";
const PROXY = "https://img.todou.test";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const jsonType = { "content-type": "application/json" };
// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** The outside world: names, what they resolve to, and who listens there. */
class World {
  readonly names = new Map<string, string[] | (() => string[])>();
  readonly hosts = new Map<string, number>();
  readonly lookups: string[] = [];
  readonly dialled: string[] = [];
  readonly #servers: Server[] = [];
  timeoutMs = 2_000;

  readonly network = {
    resolve: async (hostname: string) => {
      this.lookups.push(hostname);
      const entry = this.names.get(hostname);
      if (entry === undefined) throw new Error(`ENOTFOUND ${hostname}`);
      return typeof entry === "function" ? entry() : entry;
    },
    dial: (address: string, port: number) => {
      this.dialled.push(`${address}:${port}`);
      return {
        address: "127.0.0.1",
        // Nobody listens on 1, so an address nobody serves is refused.
        port: this.hosts.get(address) ?? 1,
      };
    },
    get timeoutMs() {
      return world.timeoutMs;
    },
  };

  async serve(
    name: string,
    address: string,
    listener: RequestListener,
  ): Promise<void> {
    const server = createServer(listener);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    this.#servers.push(server);
    this.names.set(name, [address]);
    this.hosts.set(address, (server.address() as AddressInfo).port);
  }

  async close(): Promise<void> {
    for (const server of this.#servers) {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  }
}

const world = new World();

async function deployment(
  overrides: ConfigOverrides & { proxy?: string[] } = {},
): Promise<TestApp> {
  const { proxy = [], ...rest } = overrides;
  return makeTestApp(
    "shared",
    {
      publicOrigin: TODOU,
      extraToml: [
        "[external_content.image_proxy]",
        `origin = "${PROXY}"`,
        ...proxy,
      ].join("\n"),
      ...rest,
    },
    { imageNetwork: world.network },
  );
}

const png: RequestListener = (_req, res) =>
  void res.writeHead(200, { "content-type": "image/png" }).end(PNG);

/** One request as it reached a host. */
type Seen = { url: string; headers: Record<string, unknown> };
const seen: Seen[] = [];
let intranetHits = 0;

beforeAll(async () => {
  await world.serve("pics.example", "93.184.216.34", (req, res) => {
    const headers: Record<string, unknown> = {};
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      headers[req.rawHeaders[i] as string] = req.rawHeaders[i + 1];
    }
    seen.push({ url: req.url ?? "", headers });
    const to = /^\/to\/(.+)$/.exec(req.url ?? "")?.[1];
    if (to !== undefined) {
      return void res
        .writeHead(302, { location: decodeURIComponent(to) })
        .end();
    }
    const loop = /^\/loop\/(\d+)$/.exec(req.url ?? "")?.[1];
    if (loop !== undefined && loop !== "0") {
      return void res
        .writeHead(302, { location: `/loop/${Number(loop) - 1}` })
        .end();
    }
    switch (req.url) {
      case "/page.png":
        return void res
          .writeHead(200, { "content-type": "image/png" })
          .end("<html><b>not an image</b></html>");
      case "/missing.png":
        return void res.writeHead(404).end(PNG);
      case "/slow.png":
        res.writeHead(200, { "content-type": "image/png" });
        return void res.write(PNG.subarray(0, 8));
      case "/declared-big.png":
        res.writeHead(200, { "content-length": MAX_IMAGE_BYTES + 1 });
        return void res.write(PNG);
      case "/big.png": {
        res.writeHead(200);
        res.write(PNG);
        res.on("error", () => {});
        return void res.end(Buffer.alloc(MAX_IMAGE_BYTES));
      }
      case "/draw.svg":
        return void res
          .writeHead(200, { "content-type": "text/plain" })
          .end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      default:
        return png(req, res);
    }
  });
  const intranet: RequestListener = (req, res) => {
    intranetHits++;
    if (req.url === "/to-other") {
      return void res
        .writeHead(302, { location: "http://other.corp.example/a.png" })
        .end();
    }
    png(req, res);
  };
  await world.serve("intranet.example", "10.0.0.5", intranet);
  await world.serve("img.corp.example", "10.0.0.6", intranet);
  await world.serve("other.corp.example", "10.0.0.7", intranet);
  // Where todou itself is: a reverse proxy's public address.
  await world.serve("todou.test", "93.184.216.50", intranet);
  world.names.set("front.example", ["93.184.216.50"]);
  world.names.set("iface.example", [INTERFACE]);
  world.names.set("mixed.example", ["93.184.216.34", "10.0.0.5"]);
});

afterAll(() => world.close());

beforeEach(() => {
  seen.length = 0;
  intranetHits = 0;
  world.lookups.length = 0;
  world.dialled.length = 0;
});

/** A card on `t`, and the requests a reader and the proxy take. */
class Card {
  readonly t: TestApp;
  readonly cookie: string;
  number = 0;

  constructor(t: TestApp, cookie: string) {
    this.t = t;
    this.cookie = cookie;
  }

  static async on(t: TestApp, body = ""): Promise<Card> {
    const card = new Card(t, await t.login());
    await card.api("POST", "/api/projects", { slug: "ext", name: "Ext" });
    card.number = (
      await json(
        await card.api("POST", "/api/projects/ext/issues", {
          title: "with images",
          body,
        }),
      )
    ).number;
    return card;
  }

  api(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = { cookie: this.cookie },
  ): Promise<Response> {
    return Promise.resolve(
      this.t.app.request(path, {
        method,
        headers: { ...headers, ...(body === undefined ? {} : jsonType) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  }

  get path(): string {
    return `/api/projects/ext/issues/${this.number}`;
  }

  async comment(body: string, component?: unknown): Promise<number> {
    const res = await this.api("POST", `${this.path}/comments`, {
      body,
      ...(component === undefined ? {} : { component }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).id;
  }

  async upload(name: string, type: string, body: string): Promise<number> {
    const form = new FormData();
    form.set("file", new File([body], name, { type }));
    form.set("issue_number", String(this.number));
    const res = await this.t.app.request("/api/projects/ext/attachments", {
      method: "POST",
      headers: { cookie: this.cookie },
      body: form,
    });
    expect(res.status).toBe(201);
    return (await json(res)).id;
  }

  sign(
    sources: unknown[],
    urls: string[],
    headers?: Record<string, string>,
  ): Promise<Response> {
    return this.api(
      "POST",
      "/api/projects/ext/external-image-urls",
      { in: sources, urls },
      headers,
    );
  }

  /** Signs one address the card's body is known to hold. */
  async signed(href: string): Promise<string> {
    const body = `![x](<${href}>)`;
    const patched = await this.api("PATCH", this.path, { body });
    expect(patched.status).toBe(200);
    const res = await this.sign(
      [{ kind: "issue", issue: this.number }],
      [href],
    );
    expect(res.status).toBe(200);
    const url = ((await json(res)) as ExternalImageUrls).urls[href];
    expect(url, `${href} was not signed`).toEqual(expect.any(String));
    return url as string;
  }
}

const fetchImage = (
  t: TestApp,
  url: string,
  init: { headers?: Record<string, string>; method?: string } = {},
  peer = "198.51.100.7",
): Promise<Response> =>
  Promise.resolve(
    t.app.request(url, init, {
      incoming: { socket: { remoteAddress: peer } },
    }),
  );

/** The status, once the body is read: until then an image holds its place. */
const statusOf = async (answer: Promise<Response>): Promise<number> => {
  const res = await answer;
  await res.arrayBuffer();
  return res.status;
};

describe("fetching for the image proxy", () => {
  let t: TestApp;
  let card: Card;
  let warned: MockInstance<typeof console.warn>;

  beforeAll(async () => {
    t = await deployment({
      proxy: ['allow_private_hosts = ["img.corp.example"]'],
    });
    card = await Card.on(t);
  });
  afterAll(() => t.cleanup());
  beforeEach(() => {
    warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    world.timeoutMs = 2_000;
  });

  const get = async (href: string) => fetchImage(t, await card.signed(href));

  it("hands over the image as what its bytes are, and nothing of todou's", async () => {
    const res = await get("http://pics.example/a.png");
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(Object.fromEntries(res.headers)).toEqual({
      "content-type": "image/png",
      "content-length": String(PNG.length),
      "cache-control": "private, max-age=28800",
      "content-security-policy":
        "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "cross-origin",
    });
    const svg = await get("http://pics.example/draw.svg");
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
  });

  it("tells the other host nothing about the reader", async () => {
    const url = await card.signed("http://pics.example/a.png?q=1");
    await fetchImage(t, url, {
      headers: {
        cookie: card.cookie,
        referer: `${TODOU}/projects/ext/issues/1`,
        "user-agent": "Reader/1.0",
        "accept-language": "eo",
        "x-forwarded-for": "198.51.100.7",
        authorization: "Bearer todou_pat_fallback",
      },
    });
    expect(seen).toEqual([
      {
        url: "/a.png?q=1",
        headers: {
          host: "pics.example",
          accept: "image/*",
          "user-agent": "todou",
          Connection: "close",
        },
      },
    ]);
  });

  it.each([
    "http://127.0.0.1/a.png",
    "http://[::1]/a.png",
    "http://10.0.0.5/a.png",
    "http://169.254.169.254/latest/meta-data",
    "http://[::ffff:10.0.0.1]/a.png",
    "http://100.64.0.1/a.png",
    // The URL parser's own spelling of 2130706433 is 127.0.0.1.
    new URL("http://2130706433/a.png").href,
    "http://intranet.example/a.png",
    "http://mixed.example/a.png",
    `http://${INTERFACE}/a.png`,
    "http://iface.example/a.png",
    "http://todou.test/a.png",
    "http://front.example/a.png",
    "http://img.todou.test/a.png",
    "http://pics.example:8080/a.png",
    "http://nowhere.example/a.png",
  ])("does not reach %s", async (href) => {
    const res = await get(href);
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("");
    expect(world.dialled).toEqual([]);
    expect(intranetHits).toBe(0);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it("checks every hop of a redirect, and follows three", async () => {
    const inward = await get(
      `http://pics.example/to/${encodeURIComponent("http://intranet.example/a.png")}`,
    );
    expect(inward.status).toBe(502);
    expect(intranetHits).toBe(0);
    const scheme = await get(
      `http://pics.example/to/${encodeURIComponent("file:///etc/passwd")}`,
    );
    expect(scheme.status).toBe(502);

    expect((await get("http://pics.example/loop/3")).status).toBe(200);
    expect((await get("http://pics.example/loop/4")).status).toBe(502);
  });

  it("resolves each hop once, and dials what it checked", async () => {
    let answers = 0;
    world.names.set("rebind.example", () =>
      answers++ === 0 ? ["93.184.216.34"] : ["10.0.0.5"],
    );
    const res = await get("http://rebind.example/a.png");
    expect(res.status).toBe(200);
    expect(answers).toBe(1);
    expect(world.lookups.filter((name) => name === "rebind.example")).toEqual([
      "rebind.example",
    ]);
    expect(world.dialled).toEqual(["93.184.216.34:80"]);
    expect(intranetHits).toBe(0);
  });

  it("answers alike whatever went wrong", async () => {
    world.timeoutMs = 300;
    for (const path of [
      "page.png",
      "missing.png",
      "slow.png",
      "declared-big.png",
      "big.png",
    ]) {
      const res = await get(`http://pics.example/${path}`);
      expect(res.status, path).toBe(502);
      expect(await res.text(), path).toBe("");
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(res.headers.get("content-type"), path).toBeNull();
    }
    const reasons = warned.mock.calls.map(([line]) => String(line));
    expect(reasons.map((line) => line.split(": ").slice(2).join(": "))).toEqual(
      [
        "not an image",
        "status 404",
        "timed out",
        `over ${MAX_IMAGE_BYTES} bytes`,
        `over ${MAX_IMAGE_BYTES} bytes`,
      ],
    );
  });

  it("gives a host ten seconds and ten megabytes", () => {
    expect(FETCH_TIMEOUT_MS).toBe(10_000);
    expect(MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
    expect(IMAGE_PROXY_SLOTS).toBe(16);
  });

  it("fetches sixteen at a time and lets the rest wait", async () => {
    let open = 0;
    let most = 0;
    const held: (() => void)[] = [];
    await world.serve("busy.example", "93.184.216.35", (req, res) => {
      most = Math.max(most, ++open);
      held.push(() => {
        open--;
        png(req, res);
      });
    });
    const url = await card.signed("http://busy.example/a.png");
    const all = Array.from({ length: 20 }, () => statusOf(fetchImage(t, url)));
    await vi.waitFor(() => expect(held).toHaveLength(16));
    for (let done = 0; done < 20; done++) {
      await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
      (held.shift() as () => void)();
    }
    expect(await Promise.all(all)).toEqual(Array(20).fill(200));
    expect(most).toBe(16);
  });

  it("gives every place back, whatever became of the fetch", async () => {
    world.timeoutMs = 200;
    const slow = await card.signed("http://pics.example/slow.png");
    const all = Array.from({ length: 24 }, () => fetchImage(t, slow));
    for (const res of await Promise.all(all)) expect(res.status).toBe(502);
    world.timeoutMs = 2_000;
    const url = await card.signed("http://pics.example/a.png");
    const after = Array.from({ length: 20 }, () =>
      statusOf(fetchImage(t, url)),
    );
    expect(await Promise.all(after)).toEqual(Array(20).fill(200));
  });

  it("holds an image's place until its reader has taken it", async () => {
    world.timeoutMs = 300;
    const url = await card.signed("http://pics.example/a.png");
    // The connection of a reader that takes nothing: `finish` never comes.
    const connection = () =>
      Object.assign(new EventEmitter(), {
        writableFinished: false,
        setTimeout: vi.fn(),
      });
    const stopped = Array.from({ length: 16 }, connection);
    const ask = (outgoing: EventEmitter) =>
      Promise.resolve(
        t.app.request(
          url,
          {},
          { incoming: { socket: { remoteAddress: "198.51.100.7" } }, outgoing },
        ),
      );
    const answers = await Promise.all(stopped.map(ask));
    expect(answers.map((res) => res.status)).toEqual(Array(16).fill(200));
    for (const { setTimeout } of stopped) {
      expect(setTimeout).toHaveBeenCalledWith(STALL_MS);
    }
    for (const res of answers) await res.arrayBuffer();
    expect((await ask(connection())).status).toBe(502);
    expect(warned.mock.calls.at(-1)?.[0]).toMatch(/: timed out$/);
    for (const outgoing of stopped) outgoing.emit("finish");
    expect((await ask(connection())).status).toBe(200);
  });

  it("fetches nothing for a HEAD, which would never read it", async () => {
    const url = await card.signed("http://pics.example/a.png");
    const res = await fetchImage(t, url, { method: "HEAD" });
    expect(res.status).toBe(404);
    expect(seen).toEqual([]);
  });

  it("reaches a private host the operator allows, and only that one", async () => {
    const res = await get("http://img.corp.example/a.png");
    expect(res.status).toBe(200);
    expect(intranetHits).toBe(1);
    const onward = await get("http://img.corp.example/to-other");
    expect(onward.status).toBe(502);
    expect(intranetHits).toBe(2);
    expect(world.dialled).not.toContain("10.0.0.7:80");
  });
});

describe("addresses on the image proxy", () => {
  let t: TestApp;
  let card: Card;

  beforeAll(async () => {
    t = await deployment();
    card = await Card.on(t);
  });
  afterAll(() => t.cleanup());
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses one with any part of it changed", async () => {
    const url = new URL(await card.signed("http://pics.example/a.png"));
    const [, mac, expires, address, name] = url.pathname.split("/") as string[];
    expect(name).toBe("a.png");
    const other = (char: string) =>
      /\d/.test(char)
        ? String((Number(char) + 1) % 10)
        : char === "A"
          ? "B"
          : "A";
    const changed = (part: string) =>
      [...part].map(
        (char, i) => part.slice(0, i) + other(char) + part.slice(i + 1),
      );
    const paths = [
      ...changed(mac as string).map((m) => `/${m}/${expires}/${address}/a.png`),
      ...changed(expires as string).map((e) => `/${mac}/${e}/${address}/a.png`),
      ...changed(address as string).map((a) => `/${mac}/${expires}/${a}/a.png`),
    ];
    for (const path of paths) {
      const res = await fetchImage(t, `${PROXY}${path}`, {}, "");
      expect(res.status, path).toBe(403);
    }
    expect(seen).toEqual([]);
    const renamed = `${PROXY}/${mac}/${expires}/${address}/anything`;
    expect((await fetchImage(t, renamed)).status).toBe(200);
  });

  it("dates them like the store's links: one per window, good for a day from its start", async () => {
    const start = Math.floor(Date.now() / 1000 / 28_800) * 28_800;
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = (seconds: number) => vi.setSystemTime(seconds * 1000);
    at(start + 100);
    const first = await card.signed("http://pics.example/a.png");
    at(start + 28_799);
    expect(await card.signed("http://pics.example/a.png")).toBe(first);
    at(start + 28_800);
    expect(await card.signed("http://pics.example/a.png")).not.toBe(first);
    at(start + 86_399);
    expect((await fetchImage(t, first)).status).toBe(200);
    at(start + 86_400);
    expect((await fetchImage(t, first)).status).toBe(403);
    at(start + 86_401);
    expect((await fetchImage(t, first)).status).toBe(403);
  });

  it("spells one the same from every process on one database", async () => {
    const href = "http://pics.example/a.png";
    const now = Date.now();
    const here = await imageSigner(t.ctx, now);
    const there = await imageSigner({ ...t.ctx }, now);
    expect(there?.sign(href)).toBe(here?.sign(href));
  });

  it("signs at the current second and keeps nothing with the alignment off", async () => {
    const plain = await deployment({ proxy: ["presign_align_seconds = 0"] });
    try {
      const own = await Card.on(plain);
      const url = await own.signed("http://pics.example/a.png");
      const res = await fetchImage(plain, url);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const expires = Number(url.split("/")[4]);
      expect(expires - Date.now() / 1000).toBeGreaterThan(86_390);
      expect(expires - Date.now() / 1000).toBeLessThanOrEqual(86_400);
    } finally {
      await plain.cleanup();
    }
  });

  it("has a host with nothing else on it, and todou has none of it", async () => {
    const url = await card.signed("http://pics.example/a.png");
    for (const path of [
      "/",
      "/api/me",
      "/api/version",
      "/api/projects/ext/issues",
      "/assets/x.js",
      "/index.html",
      "/projects/ext",
    ]) {
      for (const headers of [undefined, { cookie: card.cookie }]) {
        const res = await fetchImage(t, `${PROXY}${path}`, { headers });
        expect(res.status, path).toBe(404);
        expect(await res.text(), path).toBe("");
        expect(res.headers.get("set-cookie"), path).toBeNull();
      }
    }
    const posted = await fetchImage(t, url, { method: "POST" });
    expect(posted.status).toBe(404);
    for (const origin of [TODOU, "https://img.todou.test.example"]) {
      const res = await fetchImage(t, url.replace(PROXY, origin));
      expect(res.status, origin).toBe(404);
    }
    const image = await fetchImage(t, url, {
      headers: { cookie: card.cookie },
    });
    expect(image.status).toBe(200);
    expect(image.headers.get("set-cookie")).toBeNull();
    // The same name with a dot at the end is the same host.
    expect((await fetchImage(t, `https://img.todou.test./api/me`)).status).toBe(
      404,
    );
  });

  it("limits how many one address may have a minute", async () => {
    const url = await card.signed("http://pics.example/missing.png");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = url.replace(/\/[^/]{43}\//, `/${"A".repeat(43)}/`);
    for (let i = 0; i < IMAGE_PROXY_LIMIT; i++) {
      expect((await fetchImage(t, bad, {}, "192.0.2.1")).status).toBe(403);
    }
    const over = await fetchImage(t, url, {}, "192.0.2.1");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await fetchImage(t, url, {}, "192.0.2.2")).status).toBe(502);
    warned.mockRestore();
  });
});

const A = "http://pics.example/a.png";
const B = "http://pics.example/b.png";
const markdown = (href: string) => `![shot](${href})`;

describe("addresses handed out with a text", () => {
  let t: TestApp;
  let card: Card;

  beforeAll(async () => {
    t = await deployment();
    card = await Card.on(t, markdown(A));
  });
  afterAll(() => t.cleanup());

  /** The one address of `images`, fetched to prove it is good. */
  const expectOnly = async (
    images: ExternalImages | undefined,
    href: string,
    where: string,
  ) => {
    expect(Object.keys(images?.urls ?? {}), where).toEqual([href]);
    expect(Date.parse(images?.expires_at ?? ""), where).toBeGreaterThan(
      Date.now(),
    );
    const res = await fetchImage(t, images?.urls[href] as string);
    expect(res.status, where).toBe(200);
  };

  it("come with a card, however it is answered", async () => {
    await expectOnly(
      (await json(await card.api("GET", card.path))).external_images,
      A,
      "reading it",
    );
    await expectOnly(
      (await json(await card.api("PATCH", card.path, { title: "renamed" })))
        .external_images,
      A,
      "editing it",
    );
    await expectOnly(
      (
        await json(
          await card.api("POST", "/api/projects/ext/issues", {
            title: "another",
            body: markdown(B),
          }),
        )
      ).external_images,
      B,
      "opening it",
    );
  });

  it("come with a comment, alone and on every timeline", async () => {
    const created = await json(
      await card.api("POST", `${card.path}/comments`, { body: markdown(B) }),
    );
    await expectOnly(created.external_images, B, "posting it");
    const one = await json(
      await card.api("GET", `${card.path}/comments/${created.id}`),
    );
    await expectOnly(one.external_images, B, "reading it");
    for (const path of [
      `${card.path}/timeline?last=true`,
      "/api/projects/ext/activity?limit=100",
      "/api/activity?limit=100",
    ]) {
      const res = await card.api("GET", path);
      expect(res.status, path).toBe(200);
      const item = (await json(res)).items.find(
        (i: { type: string; id: number }) =>
          i.type === "comment" && i.id === created.id,
      );
      await expectOnly(item?.external_images, B, path);
    }
  });

  it("cover the questions of a comment", async () => {
    const id = await card.comment("which one?", {
      type: "questions",
      questions: [
        {
          question: markdown(A),
          options: [
            { label: markdown(B) },
            { label: "neither", description: markdown(`${A}?c`) },
          ],
        },
      ],
    });
    const { external_images } = await json(
      await card.api("GET", `${card.path}/comments/${id}`),
    );
    expect(Object.keys(external_images.urls)).toEqual([A, B, `${A}?c`]);
  });

  it("come with a spec's files and its annotations", async () => {
    const pushed = await card.api("POST", `${card.path}/spec/push`, {
      files: [
        { path: "design.md", body: `# Design\n\n${markdown(A)}\n` },
        { path: "plan.md", body: "no images\n" },
      ],
    });
    expect(pushed.status).toBe(200);
    const { files } = await json(
      await card.api("GET", `${card.path}/spec/files`),
    );
    await expectOnly(files[0].external_images, A, "design.md");
    expect(files[1]).not.toHaveProperty("external_images");

    const reviewed = await card.api("POST", `${card.path}/spec/reviews`, {
      version: 1,
      verdict: "comment",
      comments: [
        {
          anchor: { path: "design.md", version: 1, line_start: 1, line_end: 1 },
          body: markdown(B),
        },
      ],
    });
    expect(reviewed.status).toBeLessThan(300);
    const { items } = await json(
      await card.api("GET", `${card.path}/spec/comments`),
    );
    await expectOnly(items[0].external_images, B, "annotation");
  });

  it("stay behind with a hidden comment's body", async () => {
    const secret = "http://pics.example/hidden-one.png";
    const id = await card.comment(markdown(secret));
    const hidden = await card.api("POST", `${card.path}/comments/hide`, {
      hidden: true,
      comment_ids: [id],
    });
    expect(hidden.status).toBe(200);
    const res = await card.api("GET", `${card.path}/timeline?last=true`);
    const raw = await res.text();
    const item = JSON.parse(raw).items.find(
      (i: { type: string; id: number }) => i.type === "comment" && i.id === id,
    );
    expect(item.body).toBe("");
    expect(item).not.toHaveProperty("external_images");
    expect(raw).not.toContain("hidden-one");
    expect(raw).not.toContain(
      Buffer.from(secret).toString("base64url").slice(0, 40),
    );
    // Asked for by itself it comes whole, as its body does.
    const one = await json(
      await card.api("GET", `${card.path}/comments/${id}`),
    );
    await expectOnly(one.external_images, secret, "by id");
  });

  it("are not in a list, or beside a text with no outside image", async () => {
    vi.mocked(imageAddresses).mockClear();
    const list = await json(
      await card.api("GET", "/api/projects/ext/issues?limit=50"),
    );
    expect(list.items.length).toBeGreaterThan(1);
    for (const item of list.items) {
      expect(item).not.toHaveProperty("external_images");
    }
    expect(imageAddresses).not.toHaveBeenCalled();
    const id = await card.comment("plain text");
    expect(
      await json(await card.api("GET", `${card.path}/comments/${id}`)),
    ).not.toHaveProperty("external_images");
  });

  it("are neither made nor looked for with the proxy off", async () => {
    const off = await makeTestApp("shared", { publicOrigin: TODOU });
    try {
      vi.mocked(imageAddresses).mockClear();
      const own = await Card.on(off, markdown(A));
      await own.comment(markdown(B));
      for (const path of [own.path, `${own.path}/timeline?last=true`]) {
        const raw = await (await own.api("GET", path)).text();
        expect(raw).toContain("pics.example");
        expect(raw).not.toContain("external_images");
      }
      expect(imageAddresses).not.toHaveBeenCalled();
      const asked = await own.sign([{ kind: "issue", issue: own.number }], [A]);
      expect(asked.status).toBe(404);
    } finally {
      await off.cleanup();
    }
  });

  it("go to nobody who may not read the text", async () => {
    const outsider = await addUserWithToken(t.ctx, "ext-outsider");
    for (const path of [card.path, `${card.path}/timeline?last=true`]) {
      const res = await card.api("GET", path, undefined, outsider.headers);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("img.todou.test");
    }
  });
});

describe("POST /external-image-urls", () => {
  let t: TestApp;
  let card: Card;

  beforeAll(async () => {
    t = await deployment();
    card = await Card.on(t, `![r][r]\n\n[r]: ${A}`);
  });
  afterAll(() => t.cleanup());

  const urlsOf = async (res: Response) => {
    expect(res.status).toBe(200);
    return ((await json(res)) as ExternalImageUrls).urls;
  };

  it("signs what the scan of a text missed", async () => {
    const issue = await json(await card.api("GET", card.path));
    expect(issue).not.toHaveProperty("external_images");
    const urls = await urlsOf(
      await card.sign([{ kind: "issue", issue: card.number }], [A]),
    );
    expect((await fetchImage(t, urls[A] as string)).status).toBe(200);
  });

  it("signs only what is written there, in the one request", async () => {
    const id = await card.comment(markdown(B));
    const urls = await urlsOf(
      await card.sign(
        [{ kind: "comment", issue: card.number, comment: id }],
        [B, A, "http://pics.example/b.pn", "http://user:pw@pics.example/b.png"],
      ),
    );
    expect(urls).toEqual({
      [B]: expect.stringMatching(/^https:\/\/img\.todou\.test\//),
      [A]: null,
      "http://pics.example/b.pn": null,
      "http://user:pw@pics.example/b.png": null,
    });
  });

  it("looks in questions and in the answers to them", async () => {
    const id = await card.comment("which?", {
      type: "questions",
      questions: [
        {
          key: "q1",
          question: markdown(A),
          options: [{ label: "a" }, { label: "b" }],
        },
      ],
    });
    const source = [{ kind: "comment", issue: card.number, comment: id }];
    expect(await urlsOf(await card.sign(source, [A, B]))).toEqual({
      [A]: expect.any(String),
      [B]: null,
    });
    const answered = await card.api(
      "POST",
      `${card.path}/comments/${id}/answers`,
      { answers: [{ key: "q1", selected: [0], other: markdown(B) }] },
    );
    expect(answered.status).toBeLessThan(300);
    expect(await urlsOf(await card.sign(source, [A, B]))).toEqual({
      [A]: expect.any(String),
      [B]: expect.any(String),
    });
  });

  it("looks in either of two spec versions, and in no third", async () => {
    const push = (href: string) =>
      card.api("POST", `${card.path}/spec/push`, {
        files: [{ path: "design.md", body: `![r][r]\n\n[r]: ${href}\n` }],
      });
    await push(A);
    await push(B);
    const at = (version: number, path = "design.md") => ({
      kind: "spec",
      issue: card.number,
      version,
      path,
    });
    expect(await urlsOf(await card.sign([at(2)], [A, B]))).toEqual({
      [A]: null,
      [B]: expect.any(String),
    });
    expect(await urlsOf(await card.sign([at(2), at(1)], [A, B]))).toEqual({
      [A]: expect.any(String),
      [B]: expect.any(String),
    });
    expect((await card.sign([at(2, "nope.md")], [A])).status).toBe(404);
    expect((await card.sign([at(9)], [A])).status).toBe(404);
    expect((await card.sign([at(1), at(2), at(1)], [A])).status).toBe(422);
  });

  it("looks in an attached markdown or mermaid file, and in no other", async () => {
    const readable = [
      await card.upload("n.md", "text/markdown", markdown(A)),
      await card.upload("n.md", "application/octet-stream", markdown(A)),
      await card.upload("d.mmd", "text/plain", `A@{ img: "${A}" }`),
    ];
    for (const attachment of readable) {
      expect(
        await urlsOf(
          await card.sign([{ kind: "attachment", attachment }], [A]),
        ),
      ).toEqual({ [A]: expect.any(String) });
    }
    const page = await card.upload("p.html", "text/html", markdown(A));
    const res = await card.sign(
      [{ kind: "attachment", attachment: page }],
      [A],
    );
    expect(res.status).toBe(404);
  });

  it("reads no more of an attached file than one may hold", async () => {
    const attachment = await card.upload("n.md", "text/markdown", markdown(A));
    const chunk = Buffer.from(markdown(A).padEnd(64 * 1024, " "));
    let given = 0;
    const stream = Readable.from(
      (function* () {
        while (given < 100) {
          given++;
          yield chunk;
        }
      })(),
    );
    const read = vi
      .spyOn(t.ctx.storage, "getStream")
      .mockResolvedValue({ stream, size: 10 });
    try {
      const res = await card.sign([{ kind: "attachment", attachment }], [A]);
      expect(await urlsOf(res)).toEqual({ [A]: expect.any(String) });
    } finally {
      read.mockRestore();
    }
    // 16 chunks are the megabyte; the rest is what a stream reads ahead.
    expect(given).toBeLessThan(60);
  });

  it("answers a stranger as if nothing were there, and nobody at all 401", async () => {
    const source = [{ kind: "issue", issue: card.number }];
    expect((await card.sign(source, [A], {})).status).toBe(401);
    const outsider = await addUserWithToken(t.ctx, "sign-outsider");
    expect((await card.sign(source, [A], outsider.headers)).status).toBe(404);
  });

  it("does not send a POST after a card that moved", async () => {
    await card.api("POST", "/api/projects", { slug: "ext-b", name: "B" });
    const made = await json(
      await card.api("POST", "/api/projects/ext/issues", {
        title: "moves",
        body: markdown(A),
      }),
    );
    const moved = await card.api(
      "POST",
      `/api/projects/ext/issues/${made.number}/move`,
      { to_project: "ext-b" },
    );
    expect(moved.status).toBe(200);
    const res = await card.sign([{ kind: "issue", issue: made.number }], [A]);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it.each([
    ["no address", []],
    ["an address that is none", ["nope"]],
    ["another scheme", ["ftp://pics.example/a.png"]],
    ["over a hundred", Array.from({ length: 101 }, (_, i) => `${A}?${i}`)],
    ["an endless one", [`${A}?${"a".repeat(2048)}`]],
  ])("refuses %s with 422", async (_, urls) => {
    const res = await card.sign([{ kind: "issue", issue: card.number }], urls);
    expect(res.status).toBe(422);
  });

  it("takes sixty requests a minute from one account", async () => {
    const eager = await addUserWithToken(t.ctx, "eager");
    const ask = () =>
      card.sign([{ kind: "issue", issue: 1 }], [A], eager.headers);
    for (let i = 0; i < EXTERNAL_IMAGE_URLS_LIMIT; i++) {
      expect((await ask()).status).toBe(404);
    }
    const over = await ask();
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await json(over)).error.code).toBe("rate_limited");
  });
});
