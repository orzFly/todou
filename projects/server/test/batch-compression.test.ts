import { once } from "node:events";
import {
  createServer,
  get,
  type IncomingMessage,
  request,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  type BrotliDecompress,
  createBrotliDecompress,
  createGunzip,
  type Gunzip,
} from "node:zlib";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppEnv } from "../src/auth/middleware.ts";
import { compressMiddleware } from "../src/middleware/compress.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";

const DECODERS: Record<string, () => BrotliDecompress | Gunzip> = {
  br: createBrotliDecompress,
  gzip: createGunzip,
};

/** A promise, and the function that settles it. */
function signal(): { reached: Promise<void>; reach: () => void } {
  let reach = () => {};
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { reached, reach };
}

/** The app behind a real socket, where an encoder that waits would show. */
async function listen(
  fetch: Parameters<typeof getRequestListener>[0],
): Promise<Server> {
  const server = createServer(getRequestListener(fetch));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe("a streamed batch, compressed (T-1138)", () => {
  let t: TestApp;
  let server: Server;
  let cookie: string;

  beforeAll(async () => {
    t = await makeTestApp();
    cookie = await t.login();
    server = await listen(t.app.fetch);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await t.cleanup();
  });

  async function post(urls: string[], encoding?: string) {
    const req = request({
      port: portOf(server),
      host: "127.0.0.1",
      path: "/api/batch",
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        cookie,
        ...(encoding === undefined ? {} : { "accept-encoding": encoding }),
      },
    });
    req.end(JSON.stringify({ requests: urls.map((url) => ({ url })) }));
    const [res] = (await once(req, "response")) as [IncomingMessage];
    return res;
  }

  it.each(["br", "gzip"])(
    "hands over an item in %s while another is still being read",
    { timeout: 5_000 },
    async (encoding) => {
      const { reached: gate, reach: release } = signal();
      const dispatch = t.app.fetch;
      vi.spyOn(t.app, "fetch").mockImplementation(async (req, ...rest) => {
        if (new URL(req.url).pathname === "/api/version") await gate;
        return dispatch(req, ...rest);
      });

      const res = await post(["/version", "/me"], encoding);
      expect(res.headers).toMatchObject({
        "content-type": "text/event-stream",
        "content-encoding": encoding,
        vary: "Accept-Encoding",
        "x-accel-buffering": "no",
      });
      const body = res.pipe((DECODERS[encoding] as () => Gunzip)());
      body.setEncoding("utf8");
      let text = "";
      for await (const chunk of body) {
        text += chunk;
        // Nothing but reading the first item lets the second one go, so an
        // encoder that keeps it back ends this in the timeout.
        if (text.includes('"index":1') && text.includes("\n\n")) release();
      }
      expect(text.match(/^event: .+$/gm)).toEqual([
        "event: item",
        "event: item",
        "event: done",
      ]);
      expect(text.indexOf('"index":1')).toBeLessThan(text.indexOf('"index":0'));
    },
  );

  it("is left as it is for a client that takes no encoding", async () => {
    const res = await post(["/version", "/me"]);
    expect(res.headers["content-encoding"]).toBeUndefined();
    res.setEncoding("utf8");
    let text = "";
    for await (const chunk of res) text += chunk;
    expect(text).toContain('event: done\ndata: {"count":2}');
  });
});

describe("a compressed event stream whose reader leaves (T-1138)", () => {
  it.each(["br", "gzip"])(
    "ends its source, %s",
    { timeout: 5_000 },
    async (encoding) => {
      const { reached: ended, reach: end } = signal();
      const app = new Hono<AppEnv>();
      app.use("*", compressMiddleware());
      app.get("/", (c) => {
        c.set("compressEventStream", true);
        return c.body(
          new ReadableStream<Uint8Array>({
            start: (controller) =>
              controller.enqueue(new TextEncoder().encode("data: first\n\n")),
            cancel: () => end(),
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      });
      const server = await listen(app.fetch);
      try {
        const req = get({
          port: portOf(server),
          host: "127.0.0.1",
          headers: { "accept-encoding": encoding },
        });
        const [res] = (await once(req, "response")) as [IncomingMessage];
        await once(res, "data");
        req.destroy();
        await ended;
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );
});
