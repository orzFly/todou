import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FRAME_RELOAD,
  NETWORK_PARAM,
  NETWORK_PASS_COOKIE,
  USERCONTENT_SANDBOX,
} from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { usercontentSessions } from "../src/db/system-schema.ts";
import { labelFor } from "../src/usercontent/label.ts";
import { type FakeS3, startFakeS3 } from "./fake-s3.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

/**
 * T-873: HTML attachments framed from a separate user content site, each
 * card on a subdomain of its own (design 4.4–4.9).
 */

const TODOU = "https://todou.test";
const UC = "https://uc.test";
const MISSING = "This file does not exist, or you do not have access to it.";
const UNOPENED = "Couldn't open this file.";
/** What every answer on the site carries, whichever page it is. */
const SITE_POLICY = `sandbox ${USERCONTENT_SANDBOX.join(" ")}; frame-ancestors 'self' ${TODOU}`;
/** And what keeps its pages off the network (T-1021). */
const FENCED_SITE_POLICY =
  `${SITE_POLICY}; default-src 'self' data: blob:; ` +
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
  "style-src 'self' 'unsafe-inline' data: blob:; " +
  "form-action 'self'; base-uri 'self'; object-src 'none'";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;
const jsonType = { "content-type": "application/json" };

type Uploaded = { id: number; url: string; filename: string };

function fakeDist(): string {
  const dir = testTmpDir("todou-uc-dist-");
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>shell</title>");
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "x.js"), "console.log('todou')");
  return dir;
}

/** Where the page in `res` sends itself, run at `#part-2`. */
async function wentOn(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  const script = /<script>([\s\S]*)<\/script>/.exec(await res.text())?.[1];
  const went: string[] = [];
  new Function("location", script ?? "")({
    hash: "#part-2",
    replace: (to: string) => went.push(to),
  });
  expect(went).toEqual([expect.stringMatching(/#part-2$/)]);
  return (went[0] as string).replace(/#part-2$/, "");
}

/** The shared plumbing of every suite below: one deployment, its uploads. */
class Harness {
  t = undefined as unknown as TestApp;
  cookie = "";

  async createProject(slug: string): Promise<number> {
    const res = await this.t.app.request("/api/projects", {
      method: "POST",
      headers: { cookie: this.cookie, ...jsonType },
      body: JSON.stringify({ slug, name: slug }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).id;
  }

  async createIssue(slug: string): Promise<number> {
    const res = await this.t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: { cookie: this.cookie, ...jsonType },
      body: JSON.stringify({ title: "with files" }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).number;
  }

  async upload(
    project: string,
    issue: number,
    name: string,
    type: string,
    body: string,
    draft = false,
  ): Promise<Uploaded> {
    const form = new FormData();
    form.set("file", new File([body], name, { type }));
    form.set("issue_number", String(issue));
    if (draft) form.set("draft", "true");
    const res = await this.t.app.request(
      `/api/projects/${project}/attachments`,
      { method: "POST", headers: { cookie: this.cookie }, body: form },
    );
    expect(res.status).toBe(201);
    return json(res);
  }

  /** What todou's own page frames: the `/view` address, as a frame asks. */
  frame(
    url: string,
    auth?: Record<string, string>,
    dest = "iframe",
    search = "",
  ) {
    return this.t.app.request(
      `${url.replace(/\/download\/.*$/, "/view")}${search}`,
      {
        headers: {
          ...(auth ?? { cookie: this.cookie }),
          "sec-fetch-dest": dest,
        },
      },
    );
  }

  /** `/view` → the card's host → its cookie, as a browser frame goes. */
  async handshake(
    file: Uploaded,
    auth?: Record<string, string>,
    search = "",
  ): Promise<{ host: string; cookie: string; landing: string }> {
    const viewed = await this.frame(file.url, auth, "iframe", search);
    expect(viewed.status).toBe(302);
    const ticket = new URL(viewed.headers.get("location") as string);
    const redeemed = await this.t.app.request(ticket.href, {
      headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" },
    });
    const setCookie = redeemed.headers.get("set-cookie") ?? "";
    return {
      host: ticket.host,
      cookie: setCookie.split(";")[0] as string,
      landing: redeemed.headers.get("location") ?? (await wentOn(redeemed)),
    };
  }

  /** A request on the site; by default a script on the card's own page. */
  uc(host: string, path: string, opts: UcRequest = {}, env?: unknown) {
    const dest = opts.dest === undefined ? "image" : opts.dest;
    const site = opts.site === undefined ? "same-origin" : opts.site;
    return this.t.app.request(
      `https://${host}${path}`,
      {
        method: opts.method ?? "GET",
        headers: {
          ...(dest === null ? {} : { "sec-fetch-dest": dest }),
          ...(site === null ? {} : { "sec-fetch-site": site }),
          ...(opts.cookie == null ? {} : { cookie: opts.cookie }),
          ...opts.headers,
        },
      },
      env,
    );
  }
}

type UcRequest = {
  dest?: string | null;
  site?: string | null;
  cookie?: string | null;
  method?: string;
  headers?: Record<string, string>;
};

describe("the user content site (T-873)", () => {
  const h = new Harness();
  let projectId = 0;
  let otherId = 0;
  const slug = "parasol";
  const formerSlug = "parasol-before";
  const otherSlug = "parasol-other";

  // Card A carries the pages and their files; B is a sibling card; C moves.
  const A = 1;
  const B = 2;
  const C = 3;
  let index: Uploaded;
  let odd: Uploaded;
  let png: Uploaded;
  let js: Uploaded;
  let draft: Uploaded;
  let siblingPage: Uploaded;
  let siblingPng: Uploaded;
  let foreignPng: Uploaded;
  /** Card A's host and the cookie a frame got there. */
  let host: string;
  let cookieA: string;

  const ODD_NAME = "my page (1) 100%中.html";
  const ODD_SEGMENT = "my%20page%20%281%29%20100%25%E4%B8%AD.html";
  const PNG = "PNGDATA0123";

  beforeAll(async () => {
    h.t = await makeTestApp("shared", {
      publicOrigin: TODOU,
      usercontentOrigin: UC,
      staticDir: fakeDist(),
    });
    h.cookie = await h.t.login();
    projectId = await h.createProject(formerSlug);
    otherId = await h.createProject(otherSlug);
    for (const _ of [A, B, C]) await h.createIssue(formerSlug);
    await h.createIssue(otherSlug);
    const renamed = await h.t.app.request(`/api/projects/${formerSlug}`, {
      method: "PATCH",
      headers: { cookie: h.cookie, ...jsonType },
      body: JSON.stringify({ slug }),
    });
    expect(renamed.status).toBe(200);

    index = await h.upload(slug, A, "index.html", "text/html", "<p>index</p>");
    odd = await h.upload(slug, A, ODD_NAME, "text/html", "<p>odd</p>");
    png = await h.upload(slug, A, "a.png", "image/png", PNG);
    js = await h.upload(
      slug,
      A,
      "app.js",
      "application/octet-stream",
      "console.log(1)",
    );
    draft = await h.upload(
      slug,
      A,
      "draft.html",
      "text/html",
      "<p>draft</p>",
      true,
    );
    siblingPage = await h.upload(slug, B, "b.html", "text/html", "<p>b</p>");
    siblingPng = await h.upload(slug, B, "b.png", "image/png", "BPNG");
    foreignPng = await h.upload(otherSlug, 1, "o.png", "image/png", "OPNG");
    ({ host, cookie: cookieA } = await h.handshake(index));
  });

  afterAll(async () => {
    await h.t.cleanup();
  });

  const rowCount = async () =>
    (await h.t.ctx.router.system().select().from(usercontentSessions)).length;

  const cardHost = async (number: number, project = { projectId, slug }) =>
    `${await labelFor(h.t.ctx, { ...project, number, external: false })}.uc.test`;

  describe("todou's /view (design 4.4)", () => {
    it("sends a frame on to the card's host with a ticket", async () => {
      const res = await h.frame(index.url);
      expect(res.status).toBe(302);
      const location = res.headers.get("location") as string;
      expect(location).toMatch(
        new RegExp(
          `^https://${(await cardHost(A)).replaceAll(".", "\\.")}/td-cgi/auth\\?ticket=[A-Za-z0-9_-]{43}$`,
        ),
      );
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("vary") ?? "").toMatch(/Sec-Fetch-Dest/i);
    });

    it("spells the host with the project's slug now, however it was asked", async () => {
      for (const ref of [formerSlug, String(projectId)]) {
        const res = await h.frame(
          `/api/projects/${ref}/attachments/${index.id}/view`,
        );
        expect(res.status).toBe(302);
        expect(new URL(res.headers.get("location") as string).host).toBe(
          await cardHost(A),
        );
      }
      expect(await cardHost(A)).toMatch(/^parasol-1-\d+d/);
    });

    it("answers as before when any one condition fails", async () => {
      // Not frame-only.
      const image = await h.frame(png.url);
      expect(image.status).toBe(200);
      expect(await image.text()).toBe(PNG);
      // A script's fetch, the bulk download's way in.
      const fetched = await h.frame(index.url, undefined, "empty");
      expect(fetched.status).toBe(200);
      expect(await fetched.text()).toBe("<p>index</p>");
      // A tab still goes to the shell page.
      const tab = await h.frame(index.url, undefined, "document");
      expect(tab.status).toBe(302);
      expect(tab.headers.get("location")).toBe(
        `/projects/${slug}/attachments/${index.id}`,
      );
      // A draft has no card's origin to go to.
      const drafted = await h.frame(draft.url);
      expect(drafted.status).toBe(200);
      expect(await drafted.text()).toBe("<p>draft</p>");
      expect(drafted.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts allow-forms allow-downloads; default-src data: blob:; " +
          "script-src 'unsafe-inline' 'unsafe-eval' data: blob:; " +
          "style-src 'unsafe-inline' data: blob:; " +
          "form-action 'none'; base-uri 'none'; object-src 'none'; " +
          "frame-ancestors 'self'",
      );
    });

    it("answers as before without a user content site", async () => {
      const plain = new Harness();
      plain.t = await makeTestApp("shared", { publicOrigin: TODOU });
      try {
        plain.cookie = await plain.t.login();
        await plain.createProject(slug);
        await plain.createIssue(slug);
        const file = await plain.upload(slug, 1, "i.html", "text/html", "<i>");
        const res = await plain.frame(file.url);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("<i>");
      } finally {
        await plain.t.cleanup();
      }
    });

    it("gives a reader who cannot read the file a 404, never a ticket", async () => {
      const outsider = await addUserWithToken(h.t.ctx, "uc-outsider");
      const before = await rowCount();
      const res = await h.frame(index.url, outsider.headers);
      expect(res.status).toBe(404);
      expect(res.headers.get("location")).toBeNull();
      expect(await rowCount()).toBe(before);
    });
  });

  describe("which requests the site takes (design 4.2)", () => {
    it("keeps todou's routes and files off a card's host", async () => {
      for (const path of ["/api/me", "/api/version", "/assets/x.js"]) {
        const res = await h.uc(host, path, {
          dest: "empty",
          cookie: `${h.cookie}; ${cookieA}`,
        });
        expect(res.status).toBe(404);
        expect(res.headers.get("content-security-policy")).toBe(
          FENCED_SITE_POLICY,
        );
      }
      // The same paths do answer on todou's own host.
      const asset = await h.t.app.request("/assets/x.js");
      expect(asset.status).toBe(200);
    });

    it("answers 404 for the site's bare host, a deeper one, and a bad label", async () => {
      const label = host.slice(0, -".uc.test".length);
      const forged = `${label.slice(0, -1)}${label.endsWith("a") ? "b" : "a"}`;
      for (const name of ["uc.test", `a.${host}`, `${forged}.uc.test`]) {
        for (const path of ["/", "/index.html", "/api/me"]) {
          const res = await h.uc(name, path, { cookie: cookieA });
          expect(res.status, `${name}${path}`).toBe(404);
          expect(await res.text()).toBe("");
        }
      }
    });

    it("believes X-Forwarded-Host from a trusted proxy only", async () => {
      const fromPeer = (remoteAddress: string) => ({
        incoming: { socket: { remoteAddress } },
      });
      const viaProxy = (peer: string) =>
        h.t.app.request(
          "http://localhost/",
          { headers: { "x-forwarded-host": host } },
          fromPeer(peer),
        );
      const trusted = await viaProxy("127.0.0.1");
      expect(trusted.status).toBe(200);
      expect(await trusted.text()).toContain("This address serves");
      const untrusted = await viaProxy("10.9.9.9");
      expect(await untrusted.text()).not.toContain("This address serves");
    });
  });

  describe("the ticket and the cookie (design 4.3)", () => {
    it("sets a partitioned __Host- cookie and lands on the file", async () => {
      const viewed = await h.frame(odd.url);
      const redeemed = await h.t.app.request(
        viewed.headers.get("location") as string,
        {
          headers: {
            "sec-fetch-dest": "iframe",
            "sec-fetch-site": "cross-site",
          },
        },
      );
      expect(redeemed.status).toBe(302);
      expect(redeemed.headers.get("location")).toBe(`/${ODD_SEGMENT}`);
      const [pair, ...attributes] = (
        redeemed.headers.get("set-cookie") ?? ""
      ).split("; ");
      expect(pair).toMatch(/^__Host-todou-uc=[A-Za-z0-9_-]{43}$/);
      expect(new Set(attributes)).toEqual(
        new Set([
          "Max-Age=43200",
          "Path=/",
          "HttpOnly",
          "Secure",
          "SameSite=None",
          "Partitioned",
        ]),
      );
    });

    it("refuses a spent ticket, and one taken to another card's host", async () => {
      const viewed = await h.frame(index.url);
      const ticket = new URL(viewed.headers.get("location") as string);
      const frame = {
        dest: "iframe",
        site: "cross-site",
      };
      const elsewhere = await h.uc(
        await cardHost(B),
        `${ticket.pathname}${ticket.search}`,
        frame,
      );
      expect(elsewhere.status).toBe(401);
      expect(elsewhere.headers.get("set-cookie")).toBeNull();
      const first = await h.uc(
        ticket.host,
        `${ticket.pathname}${ticket.search}`,
        frame,
      );
      expect(first.status).toBe(302);
      const again = await h.uc(
        ticket.host,
        `${ticket.pathname}${ticket.search}`,
        frame,
      );
      expect(again.status).toBe(401);
      expect(await again.text()).toContain(UNOPENED);
    });

    it("takes a ticket from a frame alone", async () => {
      const viewed = await h.frame(index.url);
      const ticket = new URL(viewed.headers.get("location") as string);
      const path = `${ticket.pathname}${ticket.search}`;
      const tab = await h.uc(ticket.host, path, {
        dest: "document",
        site: "none",
      });
      expect(tab.status).toBe(404);
      const image = await h.uc(ticket.host, path, { dest: "image" });
      expect(image.status).toBe(403);
      const crossImage = await h.uc(ticket.host, path, {
        dest: "image",
        site: "cross-site",
      });
      expect(crossImage.status).toBe(403);
      // None of those spent it.
      const framed = await h.uc(ticket.host, path, {
        dest: "iframe",
        site: "cross-site",
      });
      expect(framed.status).toBe(302);
    });
  });

  describe("a card's files (design 4.5)", () => {
    const get = (path: string, opts: UcRequest = {}) =>
      h.uc(host, path, { cookie: cookieA, ...opts });

    it("answers every spelling of a file on this card alike", async () => {
      const id = png.id;
      const tails = ["", "/view", "/view/x", "/download", "/download/x.png"];
      const paths = [
        "/a.png",
        "/A.PNG",
        ...tails.flatMap((tail) => [
          `/projects/${slug}/attachments/${id}${tail}`,
          `/api/projects/${slug}/attachments/${id}${tail}`,
        ]),
        `/projects/${projectId}/attachments/${id}`,
        `/api/projects/${projectId}/attachments/${id}/download`,
        `/projects/${formerSlug}/attachments/${id}/view`,
        `/api/projects/${formerSlug}/attachments/${id}`,
      ];
      for (const path of paths) {
        const res = await get(path);
        expect(res.status, path).toBe(200);
        expect(await res.text()).toBe(PNG);
        expect(res.headers.get("content-type")).toBe("image/png");
        expect(res.headers.get("content-disposition")).toMatch(/^inline/);
      }
    });

    it("follows a file that moved with its card", async () => {
      const page = await h.upload(slug, C, "moved.html", "text/html", "<m>");
      const image = await h.upload(slug, C, "m.png", "image/png", "MPNG");
      const moved = await h.t.app.request(
        `/api/projects/${slug}/issues/${C}/move`,
        {
          method: "POST",
          headers: { cookie: h.cookie, ...jsonType },
          body: JSON.stringify({ to_project: otherSlug }),
        },
      );
      expect(moved.status).toBe(200);
      const to = (await json(moved)).moved_to.number as number;
      const landed: Uploaded[] = await json(
        await h.t.app.request(
          `/api/projects/${otherSlug}/attachments?issue_number=${to}`,
          { headers: { cookie: h.cookie } },
        ),
      );
      const newPage = landed.find((f) => f.filename === "moved.html");
      expect(newPage).toBeDefined();
      const there = await h.handshake(newPage as Uploaded);
      expect(there.host).toBe(
        await cardHost(to, { projectId: otherId, slug: otherSlug }),
      );
      for (const path of [
        `/api/projects/${slug}/attachments/${image.id}/download/m.png`,
        `/projects/${projectId}/attachments/${image.id}`,
      ]) {
        const res = await h.uc(there.host, path, { cookie: there.cookie });
        expect(res.status, path).toBe(200);
        expect(await res.text()).toBe("MPNG");
      }
      // The old page's own address, on the old card's host, holds nothing.
      const stale = await h.uc(await cardHost(C), `/${page.filename}`, {
        cookie: there.cookie,
      });
      expect(stale.status).toBe(401);
    });

    it("has nothing of another card, another project, or a draft", async () => {
      for (const path of [
        "/b.png",
        `/api/projects/${slug}/attachments/${siblingPng.id}`,
        `/projects/${slug}/attachments/${siblingPng.id}/download`,
        `/api/projects/${otherSlug}/attachments/${foreignPng.id}`,
        `/api/projects/${otherId}/attachments/${foreignPng.id}/view`,
        "/draft.html",
        `/api/projects/${slug}/attachments/${draft.id}/view`,
        "/nope.png",
        "/td-cgi",
        "/a.png/",
        `/projects/${slug}/attachments/${png.id}/raw`,
        `/projects/${slug}/attachments/${png.id}/view/x/y`,
        `/projects/${slug}/files/${png.id}`,
        `/projects/${slug}/attachments/x`,
        "/foo/bar",
      ]) {
        const res = await get(path);
        expect(res.status, path).toBe(404);
        expect(await res.text()).toBe("");
      }
    });

    it("takes GET and HEAD only", async () => {
      for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
        const res = await get("/a.png", { method });
        expect(res.status, method).toBe(405);
        expect(res.headers.get("allow")).toBe("GET, HEAD");
      }
    });

    it("answers a range, an unsatisfiable range, and HEAD", async () => {
      const part = await get("/a.png", { headers: { range: "bytes=0-3" } });
      expect(part.status).toBe(206);
      expect(await part.text()).toBe(PNG.slice(0, 4));
      expect(part.headers.get("content-range")).toBe(`bytes 0-3/${PNG.length}`);
      const past = await get("/a.png", { headers: { range: "bytes=100-" } });
      expect(past.status).toBe(416);
      expect(past.headers.get("content-range")).toBe(`bytes */${PNG.length}`);
      const head = await get("/a.png", { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(PNG.length));
      expect(await head.text()).toBe("");
    });

    it("serves a generic upload as what its name says", async () => {
      const res = await get("/app.js", { dest: "script" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/javascript");
      expect(await res.text()).toBe("console.log(1)");
      expect(js.filename).toBe("app.js");
    });
  });

  describe("the order requests are judged in (design 4.6)", () => {
    it("refuses same-site whatever cookie it carries", async () => {
      for (const dest of ["iframe", "image", "empty", "document"]) {
        const res = await h.uc(host, "/a.png", {
          dest,
          site: "same-site",
          cookie: cookieA,
        });
        expect(res.status, dest).toBe(403);
      }
    });

    it("refuses a service worker", async () => {
      const res = await h.uc(host, "/app.js", {
        dest: "serviceworker",
        cookie: cookieA,
      });
      expect(res.status).toBe(403);
    });

    it("takes subresources from the card's own pages only, frames from anywhere", async () => {
      for (const dest of ["image", "script", "style", "empty"]) {
        const own = await h.uc(host, "/a.png", { dest, cookie: cookieA });
        expect(own.status, dest).toBe(200);
        const foreign = await h.uc(host, "/a.png", {
          dest,
          site: "cross-site",
          cookie: cookieA,
        });
        expect(foreign.status, dest).toBe(403);
        expect(await foreign.text()).toBe("");
      }
      const framed = await h.uc(host, "/index.html", {
        dest: "iframe",
        site: "cross-site",
        cookie: cookieA,
      });
      expect(framed.status).toBe(200);
      expect(await framed.text()).toBe("<p>index</p>");
    });

    it("needs a live session of this card's, and says so in a frame", async () => {
      const sibling = await h.handshake(siblingPage);
      const login = await h.t.login();
      const loggedOut = await h.handshake(index, { cookie: login });
      const logout = await h.t.app.request("/api/auth/logout", {
        method: "POST",
        headers: { cookie: login },
      });
      expect(logout.status).toBeLessThan(300);
      for (const cookie of [
        null,
        "__Host-todou-uc=made-up",
        sibling.cookie,
        loggedOut.cookie,
      ]) {
        const framed = await h.uc(host, "/index.html", {
          dest: "iframe",
          site: "same-origin",
          cookie,
        });
        expect(framed.status, String(cookie)).toBe(401);
        expect(await framed.text()).toContain(UNOPENED);
        const image = await h.uc(host, "/a.png", { cookie });
        expect(image.status, String(cookie)).toBe(401);
        expect(await image.text()).toBe("");
      }
      const missing = await h.uc(host, "/b.png", {
        dest: "iframe",
        cookie: cookieA,
      });
      expect(missing.status).toBe(404);
      expect(await missing.text()).toContain(MISSING);
    });
  });

  describe("a tab on the site goes back to todou (design 4.7)", () => {
    it("sends a file name to the card's page that finds it", async () => {
      for (const dest of ["document", null]) {
        const res = await h.uc(host, "/index.html", { dest, site: "none" });
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(
          `${TODOU}/projects/${projectId}/issues/${A}/attachments/index.html`,
        );
      }
      const odd = await h.uc(host, `/${ODD_SEGMENT}`, {
        dest: "document",
        site: "none",
      });
      expect(odd.headers.get("location")).toBe(
        `${TODOU}/projects/${projectId}/issues/${A}/attachments/${ODD_SEGMENT}`,
      );
    });

    it("sends an attachment address to the shell page, project as written", async () => {
      const cases: Array<[string, string]> = [
        [
          `/api/projects/${slug}/attachments/${png.id}/download/x`,
          `${TODOU}/projects/${slug}/attachments/${png.id}`,
        ],
        [
          `/projects/${projectId}/attachments/${png.id}/view`,
          `${TODOU}/projects/${projectId}/attachments/${png.id}`,
        ],
        [
          `/projects/${formerSlug}/attachments/${png.id}`,
          `${TODOU}/projects/${formerSlug}/attachments/${png.id}`,
        ],
      ];
      for (const [path, location] of cases) {
        const res = await h.uc(host, path, { dest: "document", site: "none" });
        expect(res.status, path).toBe(302);
        expect(res.headers.get("location")).toBe(location);
      }
    });

    it("needs no cookie and looks nothing up", async () => {
      const res = await h.uc(host, "/never-uploaded.html", {
        dest: null,
        site: null,
        cookie: null,
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(
        `${TODOU}/projects/${projectId}/issues/${A}/attachments/never-uploaded.html`,
      );
      for (const path of ["/foo/bar", "/td-cgi/auth"]) {
        const tab = await h.uc(host, path, { dest: "document", site: "none" });
        expect(tab.status, path).toBe(404);
      }
    });
  });

  describe("a page the reader opened the network for (T-1021)", () => {
    const pass = "0123456789abcdef".repeat(2);
    const external = `?${NETWORK_PARAM}=${pass}`;
    const todou = () => ({
      cookie: `${h.cookie}; __Host-${NETWORK_PASS_COOKIE}${pass}=1`,
      "sec-fetch-site": "same-origin",
    });

    it("runs on a host of its own, with nothing between it and the network", async () => {
      const open = await h.handshake(index, todou(), external);
      expect(open.host).toMatch(/^parasol-1-\d+x[a-z2-7]{12}\.uc\.test$/);
      expect(open.host).not.toBe(host);
      expect(open.landing).toBe("/index.html");
      const res = await h.uc(open.host, open.landing, {
        dest: "iframe",
        site: "same-origin",
        cookie: open.cookie,
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("<p>index</p>");
      expect(res.headers.get("content-security-policy")).toBe(SITE_POLICY);
      expect(res.headers.get("connection-allowlist")).toBeNull();
      expect(res.headers.get("x-dns-prefetch-control")).toBeNull();
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");

      // Its neighbours on the card are still where they were, fenced.
      const plain = await h.uc(host, "/index.html", {
        dest: "iframe",
        site: "cross-site",
        cookie: cookieA,
      });
      expect(plain.headers.get("connection-allowlist")).toBe(
        "(response-origin)",
      );
    });

    it("is given no host for a pass that no todou page left (T-1086)", async () => {
      for (const site of ["same-origin", "cross-site", "same-site", "none"]) {
        const res = await h.frame(
          index.url,
          { cookie: h.cookie, "sec-fetch-site": site },
          "iframe",
          external,
        );
        expect(res.status, site).toBe(200);
        expect(res.headers.get("location"), site).toBeNull();
        expect(await res.text(), site).toContain(FRAME_RELOAD);
      }
    });

    it("is let in by a ticket alone, and goes on from there itself (T-1086)", async () => {
      const viewed = await h.frame(index.url, todou(), "iframe", external);
      const ticket = new URL(viewed.headers.get("location") as string);
      const redeemed = await h.uc(
        ticket.host,
        `${ticket.pathname}${ticket.search}`,
        { dest: "iframe", site: "cross-site" },
      );
      expect(redeemed.headers.get("content-security-policy")).toBe(
        `${SITE_POLICY}; default-src 'none'; script-src 'unsafe-inline'`,
      );
      expect(await wentOn(redeemed)).toBe("/index.html");

      const cookie = redeemed.headers.get("set-cookie")?.split(";")[0];
      const asked = (site: string, path: string) =>
        h.uc(ticket.host, path, { dest: "iframe", site, cookie });
      for (const path of ["/index.html", "/a.png"]) {
        // The page's own links and reloads.
        expect((await asked("same-origin", path)).status, path).toBe(200);
        // Another host of the card, where each host counts as a site.
        expect((await asked("cross-site", path)).status, path).toBe(403);
      }
      // The host of the files with their network off is entered as it was.
      const plain = await h.uc(host, "/index.html", {
        dest: "iframe",
        site: "cross-site",
        cookie: cookieA,
      });
      expect(plain.status).toBe(200);
    });

    it("has a host no page of the card can spell or reach", async () => {
      const spelled = host.replace(/d([a-z2-7]{12}\.uc\.test)$/, "x$1");
      expect(spelled).not.toBe(host);
      const guessed = await h.uc(spelled, "/index.html", {
        dest: "iframe",
        site: "same-site",
        cookie: cookieA,
      });
      expect(guessed.status).toBe(404);

      const open = await h.handshake(index, todou(), external);
      for (const dest of ["iframe", "image", "empty"]) {
        const res = await h.uc(open.host, "/index.html", {
          dest,
          site: "same-site",
          cookie: open.cookie,
        });
        expect(res.status, dest).toBe(403);
      }
    });
  });

  describe("pages and headers (design 4.8)", () => {
    it("says what the address is at /, for any signed label", async () => {
      for (const name of [host, await cardHost(999)]) {
        const res = await h.uc(name, "/", { dest: "document", site: "none" });
        expect(res.status).toBe(200);
        const body = await res.text();
        const number = name === host ? A : 999;
        expect(body).toContain(
          "<p>This address serves the files attached to a card on todou.test.</p>",
        );
        expect(body).toContain(
          `<a href="${TODOU}/projects/${projectId}/issues/${number}">Open the card</a>`,
        );
        expect(body).toContain("<title>todou</title>");
        expect(body).not.toContain("<script");
        expect(res.headers.get("content-security-policy")).toBe(
          `${SITE_POLICY}; default-src 'none'; style-src 'unsafe-inline'`,
        );
      }
    });

    it("puts the site's policy on every file", async () => {
      const res = await h.uc(host, "/index.html", {
        dest: "iframe",
        site: "cross-site",
        cookie: cookieA,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts allow-same-origin allow-forms allow-modals " +
          "allow-downloads; frame-ancestors 'self' https://todou.test; " +
          "default-src 'self' data: blob:; " +
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
          "style-src 'self' 'unsafe-inline' data: blob:; " +
          "form-action 'self'; base-uri 'self'; object-src 'none'",
      );
      expect(res.headers.get("connection-allowlist")).toBe("(response-origin)");
      expect(res.headers.get("x-dns-prefetch-control")).toBe("off");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("etag")).toBeNull();
      expect(res.headers.get("x-frame-options")).toBeNull();
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    });
  });
});

describe("the user content site on S3 storage (T-873)", () => {
  const h = new Harness();
  let fake: FakeS3;

  beforeAll(async () => {
    fake = await startFakeS3();
    h.t = await makeTestApp("shared", {
      publicOrigin: TODOU,
      usercontentOrigin: UC,
      s3: { endpoint: fake.url },
    });
    h.cookie = await h.t.login();
  });

  afterAll(async () => {
    await h.t.cleanup();
    await fake.close();
  });

  it("streams a file itself rather than redirecting to the store", async () => {
    await h.createProject("s3uc");
    await h.createIssue("s3uc");
    const page = await h.upload("s3uc", 1, "i.html", "text/html", "<i>");
    const image = await h.upload("s3uc", 1, "s.png", "image/png", "S3PNG");
    const { host, cookie } = await h.handshake(page);
    const res = await h.uc(
      host,
      `/api/projects/s3uc/attachments/${image.id}/download/s.png`,
      { cookie },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toBe("S3PNG");
  });
});
