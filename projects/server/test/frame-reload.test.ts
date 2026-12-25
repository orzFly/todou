import {
  FRAME_RELOAD,
  NETWORK_PARAM,
  NETWORK_PASS_COOKIE,
  PREVIEW_FRAME_PATH,
} from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ConfigOverrides, makeTestApp } from "./helpers.ts";

const BODY = "<!doctype html><p>the file</p>";

/** An app with one HTML file on a card, and a way to ask for addresses. */
async function appWithPage(
  overrides: ConfigOverrides,
  auth?: { env: unknown; headers: Record<string, string> },
) {
  const t = await makeTestApp("shared", overrides);
  const headers = auth?.headers ?? { cookie: await t.login() };
  const ask = (
    path: string,
    { as, ...rest }: { as?: "nobody" } & Record<string, string> = {},
  ) =>
    t.app.request(
      path,
      { headers: { ...(as === "nobody" ? {} : headers), ...rest } },
      auth?.env,
    );
  const send = (path: string, body: FormData | object) =>
    t.app.request(
      path,
      {
        method: "POST",
        headers:
          body instanceof FormData
            ? headers
            : { ...headers, "content-type": "application/json" },
        body: body instanceof FormData ? body : JSON.stringify(body),
      },
      auth?.env,
    );
  const project = (await (
    await send("/api/projects", { slug: "net", name: "Net" })
  ).json()) as { id: number };
  await send("/api/projects/net/issues", { title: "with a page" });
  const form = new FormData();
  form.set("file", new File([BODY], "p.html", { type: "text/html" }));
  form.set("issue_number", "1");
  const sent = await send("/api/projects/net/attachments", form);
  expect(sent.status).toBe(201);
  const { id } = (await sent.json()) as { id: number };
  return { t, ask, project: project.id, file: id };
}

/** What the browser sends for a page that asks for its own address. */
const BY_THE_PAGE = {
  "sec-fetch-dest": "iframe",
  "sec-fetch-site": "cross-site",
};
/** What it sends for the todou page around it. */
const FROM_AROUND = {
  "sec-fetch-dest": "iframe",
  "sec-fetch-site": "same-origin",
};

describe("a framed page that asks for its own address (T-1082)", () => {
  let page: Awaited<ReturnType<typeof appWithPage>>;
  beforeAll(async () => {
    page = await appWithPage({});
  });
  afterAll(() => page.t.cleanup());

  /** The addresses a page is framed at, one of them no file's. */
  const framedAt = () => [
    `/api/projects/net/attachments/${page.file}/view`,
    `/api/projects/net/attachments/${page.file}/view/p.html`,
    `/api/projects/net/attachments/${page.file}/view/p.html?${NETWORK_PARAM}=on`,
    "/api/projects/net/attachments/999/view/p.html",
    PREVIEW_FRAME_PATH,
  ];

  it("is stood in for where it comes without the reader's sign-in", async () => {
    const answers = new Set<string>();
    for (const path of framedAt()) {
      const res = await page.ask(path, { as: "nobody", ...BY_THE_PAGE });
      expect(res.status, path).toBe(401);
      expect(res.headers.get("content-type")).toMatch(/^text\/html\b/);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts; default-src 'none'; " +
          "script-src 'unsafe-inline'; frame-ancestors 'self'",
      );
      answers.add(await res.text());
    }
    // Nothing in it tells one address from another.
    expect(answers.size).toBe(1);
  });

  it("is stood in for by a page that calls for the one around it", async () => {
    const res = await page.ask(PREVIEW_FRAME_PATH, {
      as: "nobody",
      ...BY_THE_PAGE,
    });
    const script = /<script>([\s\S]*)<\/script>/.exec(await res.text())?.[1];
    const run = (framed: boolean) => {
      const calls: unknown[][] = [];
      const called =
        (name: string) =>
        (...args: unknown[]) =>
          calls.push([name, ...args]);
      const parent = { postMessage: called("say") };
      new Function("parent", "window", "history", "location", script ?? "")(
        parent,
        framed ? {} : parent,
        { replaceState: called("move") },
        { hash: "#part-2", reload: called("reload") },
      );
      return calls;
    };
    // Off the address it is about to be sent back to.
    const moved = ["move", null, "", "?"];
    expect(run(true)).toEqual([
      moved,
      ["say", { type: FRAME_RELOAD, hash: "#part-2" }, "*"],
    ]);
    // In a tab there is nobody to ask.
    expect(run(false)).toEqual([moved, ["reload"]]);
  });

  it("leaves every other request without a sign-in its plain 401", async () => {
    const view = `/api/projects/net/attachments/${page.file}/view`;
    const asked: [string, Record<string, string>][] = [
      // The todou page around it, which would go round in a circle.
      [view, FROM_AROUND],
      [PREVIEW_FRAME_PATH, FROM_AROUND],
      [view, {}],
      [view, { ...BY_THE_PAGE, "sec-fetch-dest": "document" }],
      [view, { ...BY_THE_PAGE, "sec-fetch-dest": "empty" }],
      [view.replace(/view$/, "download"), BY_THE_PAGE],
      [view.replace(/view$/, "raw"), BY_THE_PAGE],
      ["/api/me", BY_THE_PAGE],
    ];
    for (const [path, headers] of asked) {
      const res = await page.ask(path, { as: "nobody", ...headers });
      expect(res.status, path).toBe(401);
      expect(res.headers.get("content-type"), path).toMatch(/json/);
    }
  });

  it("gets the file itself where the sign-in came along", async () => {
    const view = `/api/projects/net/attachments/${page.file}/view`;
    for (const headers of [BY_THE_PAGE, FROM_AROUND]) {
      const res = await page.ask(view, headers);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(BODY);
    }
  });
});

/** The addresses `Connection-Allowlist` lets the page at `path` reach. */
async function reaches(
  { ask }: Pick<Awaited<ReturnType<typeof appWithPage>>, "ask">,
  path: string,
  headers: Record<string, string> = {},
) {
  const res = await ask(path, { ...FROM_AROUND, ...headers });
  expect(res.status).toBe(200);
  const list = res.headers.get("connection-allowlist") ?? "";
  expect(list).toMatch(/^\(.*\)$/);
  return [...list.matchAll(/"([^"]*)"/g)].map(([, address]) => address);
}

describe("the address a page may load itself again from (T-1082)", () => {
  it("is its own, by the origin and the spelling it was asked by", async () => {
    const page = await appWithPage({ publicOrigin: "https://todou.example" });
    try {
      const { file, project } = page;
      for (const spelled of ["net", String(project)]) {
        const at = `/api/projects/${spelled}/attachments/${file}/view`;
        for (const path of [at, `${at}/p.html`, `${at}/p.html?a=1`]) {
          expect(await reaches(page, path)).toEqual([
            `https://todou.example${at}*`,
            `http://localhost${at}*`,
          ]);
        }
        expect(await reaches(page, at, { host: "10.0.0.7:3000" })).toEqual([
          `https://todou.example${at}*`,
          `http://10.0.0.7:3000${at}*`,
        ]);
      }
      expect(await reaches(page, PREVIEW_FRAME_PATH)).toEqual([
        `https://todou.example${PREVIEW_FRAME_PATH}`,
        `http://localhost${PREVIEW_FRAME_PATH}`,
      ]);
    } finally {
      await page.t.cleanup();
    }
  });
});

it("hands a page that reloads itself with its network on to the page around it, on a forward login (T-1082)", async () => {
  const page = await appWithPage(
    {
      extraToml: [
        "[auth]",
        'mode = "forward"',
        "[auth.forward]",
        'user_header = "Remote-User"',
      ].join("\n"),
    },
    {
      env: { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
      headers: { "Remote-User": "alice" },
    },
  );
  try {
    const view = `/api/projects/net/attachments/${page.file}/view`;
    const pass = "0123456789abcdef".repeat(2);
    const at = `${view}?${NETWORK_PARAM}=${pass}`;
    for (const by of [BY_THE_PAGE, FROM_AROUND]) {
      const own = await page.ask(at, by);
      expect(own.status).toBe(200);
      expect(await own.text()).toContain(FRAME_RELOAD);
    }
    // Which that page may ask for, with a pass, and gets.
    const around = await page.ask(at, {
      ...FROM_AROUND,
      cookie: `${NETWORK_PASS_COOKIE}${pass}=1`,
    });
    expect(await around.text()).toBe(BODY);
    expect(around.headers.get("connection-allowlist")).toBeNull();
    // One the reader left closed is served as it was.
    const closed = await page.ask(view, BY_THE_PAGE);
    expect(await closed.text()).toBe(BODY);
    expect(closed.headers.get("connection-allowlist")).not.toBeNull();
  } finally {
    await page.t.cleanup();
  }
});
