#!/usr/bin/env node
/**
 * Manual real-Chromium smoke for what a card loads from other hosts (T-1021).
 * Usage: node scripts/external-content-smoke.mjs [--only=<deployment>]
 *   [--keep] [--help]
 * Requires the devshell's Node 24+, installed dependencies, flock and
 * CHROMIUM (default /usr/bin/chromium), as browser-layout-smoke.mjs does.
 * Builds the web client and has the server serve it: the policy that keeps
 * frames and fetches at home is a header of the server's, which Vite does not
 * send. Pages open in the default profile, never in a context of their own:
 * an incognito one does no `preconnect`, and would pass here without a fence.
 * Exit: 0 every check passes; 1 a check fails; 2 infrastructure.
 */
import { createSocket } from "node:dgram";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as createTcpServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBuiltStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * A selector for a part of orz's. A production build writes no `data-slot`
 * and shortens the classes, and `sel()` of a package's `names` gives the short
 * one only to code built with it: a script reads it off the contract.
 */
const part = (name, from = "@orz/ui") => {
  const web = createRequire(join(ROOT, "projects/web/package.json"));
  const short = web(`${from}/contract.json`).names[name];
  if (short === undefined) throw new Error(`${from} has no ${name}`);
  return `.${short}`;
};
const STAND_IN = `:is(${part("orz-empty-state")}, ${part("orz-link-chip")})`;
const HOVER_CARD = part("orz-hover-card-content");
const FRAME = part("orz-frame");
const MARKDOWN = part("orz-markdown", "@orz/ui-markdown");
const NAME = "external-content-smoke";
const HELP = `${NAME} — a card calls no host of its author's, in real Chromium

Usage: node scripts/${NAME}.mjs [--only=<deployment>] [--keep] [--help]

One card holds every way in: images in the body, in a comparison, in a link,
in two comments, in an embedded markdown file and in a mermaid diagram, a mail,
and four HTML pages, which load an image, fetch, frame another host,
preconnect, call a STUN server, navigate themselves away and submit forms. A
second card refers to it. The hosts they name are ports of this machine, which
count what arrives, connections included: Chromium opens one for a frame before
it refuses to load it. Three deployments, each with its own database, browser
and hosts:

  plain        closed   Opened, scrolled to its end, and then previewed from
                        the other card: nothing arrives.
               open     Both settings on and the page's policy bypassed: every
                        way in arrives, the mail's apart (its own test is in
                        @orz/ui-mail). Without this, "closed" proves nothing.
               load     Load on one comment brings that comment's image, once
                        and without a Referer; Load on the body, the body's.
               network  Network on one HTML page lets that page out alone.
               back     After Network on and off again, one Back leaves the
                        card.
               works    In the viewer and on the page a tab gets, a page's
                        submit handler runs and its link to a blob is saved.
               staged   A page still in the composer runs in its preview and
                        in a new tab, and nothing it tries arrives, its forms
                        pressed; with every policy off, all of it does.
               reload   A page that reloads itself runs again, sent or still
                        in the composer; what it then fetches does not arrive,
                        and the history is no longer for it.
               part     An HTML part of a mail: nothing it names is reached,
                        not even to connect, by the page, its source or a tab
                        of its own, which is todou's page and not the part.
                        With the policy bypassed, its script does not run and
                        its forms send nothing.
               picture  An SVG part of a mail: each address it is drawn from
                        is opened by itself, and nothing it names is reached.
               pdf      A PDF is drawn on the page a tab gets, sent or still
                        in the composer: in an <embed> as an iPhone and as an
                        iPad, in a frame as a computer. In an <embed> a page
                        that says it is a PDF runs nothing, whatever it was
                        sent as, and no other host is asked for one.
  proxy        closed, then Load: the images are drawn from the proxy's
                        origin, the browser never calls their host, and the
                        requests to the proxy carry no cookie.
  usercontent  closed, network, works, staged, reload, part, picture and pdf
                        as above, each page on its card's origin.

DNS prefetch cannot be counted here; the server's header tests hold it.
Pictures of the placeholders and of Network are kept beside the report.
`;

const SETTLE_MS = 2_500;
/** What the page that saves a file saves. */
const ANSWERS = '{"answers":[1,2]}';
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** 160 by 90, so that a picture of the page shows where an image is. */
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#7aa2c8"/></svg>';

const GREEN = [0, 160, 60];
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R>>endobj
4 0 obj<</Length 52>>stream
${GREEN.map((part) => (part / 255).toFixed(3)).join(" ")} rg 0 0 612 792 re f
endstream endobj
trailer<</Root 1 0 R>>
%%EOF
`;

/** Has orz's `isTouchWebKit` take the browser for Safari on an iPhone. */
const asPhone = (page) =>
  page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `{
      const supports = CSS.supports.bind(CSS);
      CSS.supports = (...asked) =>
        asked[0] === "-webkit-touch-callout"
          ? asked[1] === "none"
          : supports(...asked);
    }`,
  });

const listen = (server) =>
  new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done(server.address().port));
  });

const lanAddress = () =>
  Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;

/** The author's hosts: what reached them, by the name of the way in. */
class Canary {
  arrived = new Map();
  requests = [];
  connections = 0;
  servers = [];

  mark(name) {
    this.arrived.set(name, (this.arrived.get(name) ?? 0) + 1);
  }

  reset() {
    this.arrived.clear();
    this.requests.length = 0;
    this.connections = 0;
  }

  async http() {
    const server = createServer((req, res) => {
      const name = /^\/x\/([\w-]+)/.exec(req.url ?? "")?.[1] ?? req.url;
      this.mark(name);
      this.requests.push({ name, headers: req.headers });
      res.writeHead(200, {
        "content-type": /\.svg$/.test(req.url) ? "image/svg+xml" : "image/png",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      });
      res.end(/\.svg$/.test(req.url) ? SVG : PNG);
    });
    server.on("connection", () => this.connections++);
    this.servers.push(server);
    return listen(server);
  }

  /** A host nothing is asked of: a connection to it is all there is. */
  async tcp(name) {
    const server = createTcpServer((socket) => {
      this.mark(name);
      socket.on("error", () => {});
      socket.destroy();
    });
    this.servers.push(server);
    return listen(server);
  }

  async udp(name) {
    const socket = createSocket("udp4");
    socket.on("message", () => this.mark(name));
    await new Promise((done) => socket.bind(0, "0.0.0.0", done));
    this.servers.push(socket);
    return socket.address().port;
  }

  close() {
    for (const server of this.servers) server.close();
  }
}

const failures = [];
const cases = [];
function check(name, passed, detail) {
  cases.push({ name, status: passed ? "pass" : "fail", detail });
  if (!passed) failures.push(name);
  console.log(
    `${passed ? "PASS" : "FAIL"} ${name}${passed || detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`,
  );
}

const same = (actual, expected) => {
  const [a, b] = [[...actual].sort(), [...expected].sort()];
  return a.length === b.length && a.every((value, i) => value === b[i]);
};

const BODY = ["body", "pair-before", "pair-after", "linked", "mermaid"];
const PAGE = (name) =>
  ["img", "fetch", "frame", "preconnect", "webrtc"].map(
    (way) => `${name}-${way}`,
  );
const EVERYTHING = [
  ...BODY,
  "comment-a",
  "comment-b",
  "notes",
  ...PAGE("page1"),
  ...PAGE("page2"),
  "leaver",
  "form-inner",
  "form-self",
];

/** A page that says it ran, and is green where it is drawn as a page at all. */
const liar = (name) =>
  `<!doctype html><body bgcolor="#00a03c"><script>parent.postMessage({ ran: ${JSON.stringify(name)} }, "*")</script>`;

/** Where the buttons of a page pressed with the mouse are, from its corner. */
const BUTTON = { width: 160, height: 40 };
const buttonAt = (i) =>
  `position:fixed;left:0;top:${i * BUTTON.height}px;width:${BUTTON.width}px;height:${BUTTON.height}px`;

/** A mail part in the viewer. */
const PART_FRAME = "[role=dialog] iframe[srcdoc]";

/** One deployment, its hosts, its browser, and the two cards on it. */
class Site {
  constructor(label, stack, host, canary, ports) {
    this.label = label;
    this.stack = stack;
    this.origin = `http://${label}.localhost:${stack.ports[label]}`;
    this.host = host;
    this.canary = canary;
    this.ports = ports;
  }

  async call(method, path, body, form) {
    const response = await fetch(
      `http://127.0.0.1:${this.stack.ports[this.label]}/api${path}`,
      {
        method,
        headers: {
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      },
    );
    this.cookie ??= response.headers.get("set-cookie")?.split(";", 1)[0];
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async seed() {
    await this.call("POST", "/auth/login");
    await this.call("POST", "/projects", { slug: "alpha", name: "Alpha" });
    await this.call("PUT", "/projects/alpha/references/format", {
      prefix: "T",
    });
    await this.call("POST", "/projects/alpha/issues", { title: "Every way" });
    const image = (name) => `http://${this.host}/x/${name}.svg`;
    const page = (name) => `<!doctype html><meta charset=utf-8>
<link rel=preconnect href="http://${name}.${this.host}/">
<p>${name}</p><img src="${image(`${name}-img`)}">
<iframe src="${image(`${name}-frame`)}" height=40></iframe>
<script>
fetch("${image(`${name}-fetch`)}", { mode: "no-cors" }).catch(() => {});
const pc = new RTCPeerConnection({ iceServers: ${JSON.stringify(
      ["127.0.0.1", lanAddress()]
        .filter(Boolean)
        .map((ip) => ({ urls: `stun:${ip}:${this.ports[`${name}-webrtc`]}` })),
    )} });
pc.createDataChannel("x");
pc.createOffer().then((offer) => pc.setLocalDescription(offer));
parent.postMessage({ ran: "${name}" }, "*");
</script>`;
    // A form for each way out of the page: a frame inside it, a window of its
    // own, the todou page around it, and its own frame, which it leaves last.
    const form = (name, target) =>
      `<form method=post action="${image(name)}" target="${target}"><input name=kept value=1>`;
    const pressed = (page) => `<!doctype html><meta charset=utf-8><p>${page}</p>
<iframe name=inner></iframe>
${["inner", "_blank", "_top", "_self"]
  .map(
    (target, i) =>
      `${form(`${page}-${target.replace("_", "")}`, target)}<button style="${buttonAt(i)}">${target}</button></form>`,
  )
  .join("\n")}`;
    this.staged = page("staged") + pressed("staged");
    const files = {
      "notes.md": ["text/markdown", `# Notes\n\n![notes](${image("notes")})\n`],
      "mail.eml": [
        "message/rfc822",
        [
          "From: a@example.com",
          "To: b@example.com",
          "Subject: mail",
          "MIME-Version: 1.0",
          "Content-Type: text/html; charset=utf-8",
          "",
          `<html><head><link rel="preconnect" href="http://mail.${this.host}/"></head>`,
          "<body><p>mail body</p></body></html>",
          "",
        ].join("\r\n"),
      ],
      "page1.html": ["text/html", page("page1")],
      "page2.html": ["text/html", page("page2")],
      "leaver.html": [
        "text/html",
        `<!doctype html><p>leaver</p><script>parent.postMessage({ ran: "leaver" }, "*");
setTimeout(() => { location.href = "${image("leaver")}"; }, 100);</script>`,
      ],
      "forms.html": [
        "text/html",
        `<!doctype html><meta charset=utf-8><p>forms</p>
<iframe name=inner></iframe>
${form("form-inner", "inner")}</form>
${form("form-blank", "_blank")}</form>
${form("form-top", "_top")}</form>
${form("form-self", "_self")}</form>
<script>parent.postMessage({ ran: "forms" }, "*");
const [self, ...others] = [...document.forms].reverse();
for (const form of others) form.submit();
setTimeout(() => self.submit(), 300);</script>`,
      ],
    };
    const works = `<!doctype html><meta charset=utf-8>
<form><button style="${buttonAt(0)}">Submit</button></form>
<a download="answers.json" style="${buttonAt(1)}">Save</a>
<script>document.forms[0].onsubmit = (event) => {
  event.preventDefault();
  parent.postMessage({ ran: "submitted" }, "*");
};
document.querySelector("a").href = URL.createObjectURL(
  new Blob([${JSON.stringify(ANSWERS)}], { type: "application/json" }),
);
parent.postMessage({ ran: "works" }, "*");</script>`;
    const upload = async (issue, name, [type, text]) => {
      const form = new FormData();
      form.set("file", new File([text], name, { type }));
      form.set("issue_number", String(issue));
      return this.call("POST", "/projects/alpha/attachments", undefined, form);
    };
    const embed = async (issue, name) => {
      const { url } = await upload(issue, name, files[name]);
      return `![${name}](${url})`;
    };
    const embeds = [];
    for (const name of Object.keys(files)) embeds.push(await embed(1, name));
    await this.call("PATCH", "/projects/alpha/issues/1", {
      body: [
        `![body](${image("body")})`,
        `![before](${image("pair-before")}) → ![after](${image("pair-after")})`,
        `A [![linked](${image("linked")})](${this.origin}/projects) in a line.`,
        `\`\`\`mermaid\nflowchart LR\n  A@{ img: "${image("mermaid")}", label: "Pictured", w: 80, h: 45 } --> B[Plain]\n\`\`\``,
        ...embeds,
      ].join("\n\n"),
    });
    for (const name of ["comment-a", "comment-b"]) {
      await this.call("POST", "/projects/alpha/issues/1/comments", {
        body: `${name}\n\n![${name}](${image(name)})`,
      });
    }
    await this.call("POST", "/projects/alpha/issues", {
      title: "Refers to it",
      body: "It is all in T-1.",
    });
    await this.call("POST", "/projects/alpha/issues", { title: "One page" });
    await this.call("PATCH", "/projects/alpha/issues/3", {
      body: await embed(3, "page1.html"),
    });
    await this.call("POST", "/projects/alpha/issues", { title: "It works" });
    this.works = await upload(4, "works.html", ["text/html", works]);
    // Its name is all that is left to a page of the time before.
    this.again = `<!doctype html><p>again</p><script>
const time = Number(window.name) + 1;
window.name = String(time);
parent.postMessage({ ran: "again " + time }, "*");
if (time === 1) setTimeout(() => location.reload(), 300);
else fetch("${image("again")}", { mode: "no-cors" }).catch(() => {});</script>`;
    await upload(4, "again.html", ["text/html", this.again]);
    this.pdf = await upload(4, "paper.pdf", ["application/pdf", PDF]);
    this.disguised = [];
    for (const type of [
      "application/pdf",
      "text/html",
      "application/octet-stream",
      "",
    ]) {
      const name = `sent as ${type || "nothing"}`;
      const { url } = await upload(4, "liar.pdf", [type, liar(name)]);
      this.disguised.push({ type, url: url.replace("/download/", "/view/") });
    }
    await upload(4, "paper.eml", [
      "message/rfc822",
      [
        "From: a@example.com",
        "To: b@example.com",
        "Subject: paper",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="part"',
        "",
        "--part",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "mail body",
        "--part",
        'Content-Type: application/pdf; name="inside.pdf"',
        'Content-Disposition: attachment; filename="inside.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(PDF).toString("base64"),
        "--part--",
        "",
      ].join("\r\n"),
    ]);
    this.svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/><image href="${image("part-svg")}"/></svg>`;
    await this.call("POST", "/projects/alpha/issues", { title: "A mail" });
    await upload(5, "parts.eml", [
      "message/rfc822",
      [
        "From: a@example.com",
        "To: b@example.com",
        "Subject: parts",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="part"',
        "",
        "--part",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "mail body",
        "--part",
        'Content-Type: text/html; name="part.html"',
        'Content-Disposition: attachment; filename="part.html"',
        "",
        page("part") + pressed("part"),
        `<a href="${image("part-link")}" style="${buttonAt(4)}">link</a>`,
        // As tall as the buttons reach: the frame is as tall as this is.
        `<div style="height:${5 * BUTTON.height}px"></div>`,
        "--part",
        'Content-Type: image/svg+xml; name="picture.svg"',
        'Content-Disposition: attachment; filename="picture.svg"',
        "",
        this.svg,
        "--part--",
        "",
      ].join("\r\n"),
    ]);
  }

  async start() {
    const dir = join(this.stack.dir, this.label);
    const map = (host, port) => `MAP ${host}:80 127.0.0.1:${port}`;
    this.browser = await startBrowser({
      dir,
      chromium: this.stack.chromium,
      registerChild: this.stack.registerChild,
      args: [
        // A mouse, which headless Chromium says it has not: previews open for
        // nothing else.
        "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
        `--host-resolver-rules=${[
          map(this.host, this.ports.browser),
          ...["page1", "page2", "staged", "part", "mail"].map((name) =>
            map(`${name}.${this.host}`, this.ports[`${name}-preconnect`]),
          ),
        ].join(",")}`,
      ],
    });
    this.stack.addCleanup(() => this.browser.close());
    this.downloads = join(dir, "downloads");
    mkdirSync(this.downloads);
    await this.browser.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: this.downloads,
    });
  }

  path(number) {
    return `${this.origin}/projects/alpha/issues/${number}`;
  }

  /** Opens a card by its number, or any other page by its path. */
  async open(to = 1, { bypass = false, before } = {}) {
    this.canary.reset();
    const page = await this.browser.newPage({
      viewport: { width: 1100, height: 900 },
      cookie: this.cookie,
      url: `${this.origin}/api/version`,
      scripts: [
        `window.ran = []; addEventListener("message", (e) => { if (e.data?.ran) ran.push(e.data.ran); });`,
      ],
    });
    this.page = page;
    if (bypass) await page.send("Page.setBypassCSP", { enabled: true });
    await before?.(page);
    await page.navigate(
      typeof to === "number" ? this.path(to) : `${this.origin}${to}`,
    );
    return page;
  }

  /** The card drawn to its end, every page in it run. */
  async whole(page) {
    await until(
      page,
      "the card",
      () =>
        document.querySelectorAll("iframe").length >= 4 &&
        document.querySelectorAll("[id^='comment-']").length >= 2 &&
        [...document.querySelectorAll("svg")].some((svg) =>
          svg.textContent.includes("Pictured"),
        ),
    );
    // A frame loads once it is scrolled near.
    for (let i = 0; i < 6; i++) {
      await evaluate(
        page,
        (i) => document.querySelectorAll("iframe")[i]?.scrollIntoView(),
        i,
      );
      await sleep(150);
    }
    await evaluate(page, () =>
      document.querySelector("[id^='comment-']:last-of-type")?.scrollIntoView(),
    );
    await until(page, "every page in it", () =>
      ["page1", "page2", "leaver", "forms"].every((name) =>
        window.ran.includes(name),
      ),
    );
    await sleep(SETTLE_MS);
  }

  /** Not the icon, which a tab at a link of the page's asks for by itself. */
  names() {
    return [...this.canary.arrived.keys()].filter(
      (name) => name !== "mail" && name !== "/favicon.ico",
    );
  }

  check(name, passed, detail) {
    check(`${this.label}: ${name}`, passed, detail);
  }

  /** Exactly `expected` arrived, whatever else was there to arrive. */
  arrivals(name, expected) {
    const names = this.names();
    this.check(name, same(names, expected), {
      missing: expected.filter((one) => !names.includes(one)),
      unexpected: names.filter((one) => !expected.includes(one)),
    });
  }

  async picture(page, name) {
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    writeFileSync(
      join(this.stack.shots, `${this.label}-${name}.png`),
      Buffer.from(data, "base64"),
    );
  }

  async closed() {
    const page = await this.open();
    await this.whole(page);
    this.check(
      "closed, nothing arrives",
      this.canary.arrived.size === 0 && this.canary.connections === 0,
      {
        arrived: [...this.canary.arrived.keys()],
        connections: this.canary.connections,
      },
    );
    this.check(
      "closed, every image has a stand-in",
      (await evaluate(
        page,
        (standIn) =>
          document.querySelectorAll(`[data-annotation-ui] ${standIn}`).length,
        STAND_IN,
        // The pair is one, and the file and the diagram have theirs.
      )) >=
        BODY.length + 2,
    );
    await evaluate(page, () => window.scrollTo(0, 0));
    await sleep(200);
    await this.picture(page, "closed");
    await page.close();
  }

  async preview(expected) {
    const page = await this.open(2);
    // With its title: the link is drawn anew as that arrives, and one drawn
    // under a pointer that rests does not know it is hovered.
    await until(
      page,
      "the reference",
      (markdown) =>
        document
          .querySelector(`${markdown} a`)
          ?.textContent.includes("Every way"),
      MARKDOWN,
    );
    await sleep(500);
    const at = await evaluate(
      page,
      (markdown) => {
        const box = document
          .querySelector(`${markdown} a`)
          .getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      },
      MARKDOWN,
    );
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 5,
      y: 5,
    });
    for (const x of [at.x - 4, at.x]) {
      await page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y: at.y,
      });
      await sleep(50);
    }
    await until(
      page,
      "the preview",
      (card) =>
        document.querySelector(`${card} :is([data-annotation-ui], img)`),
      HOVER_CARD,
    );
    await sleep(SETTLE_MS);
    const names = this.names();
    this.check(
      expected ? "open, a preview asks as well" : "closed, nor for a preview",
      expected ? names.includes("body") : this.canary.connections === 0,
      names,
    );
    await page.close();
  }

  async everythingOpen() {
    await this.settings(true);
    const page = await this.open(1, { bypass: true });
    await this.whole(page);
    this.arrivals("open, every way in arrives", EVERYTHING);
    await page.close();
    await this.preview(true);
    await this.settings(false);
  }

  settings(on) {
    return this.call("PATCH", "/me/prefs", {
      load_external_images: on,
      html_network_access: on,
    });
  }

  /** Presses the Load beside the image of that name. */
  async load(page, name) {
    await evaluate(
      page,
      (name) => {
        const stand = [
          ...document.querySelectorAll("[data-annotation-ui]"),
        ].find((el) => el.textContent.startsWith(name));
        stand.scrollIntoView({ block: "center" });
        stand.querySelector("button").click();
      },
      name,
    );
    await sleep(SETTLE_MS);
  }

  async letIn() {
    const page = await this.open();
    await this.whole(page);
    await this.load(page, "comment-a");
    this.arrivals("Load on a comment brings that comment's", ["comment-a"]);
    await this.load(page, "body");
    this.arrivals("Load on the body brings the body's", ["comment-a", ...BODY]);
    this.check(
      "each is asked for once, and without a Referer",
      [...this.canary.arrived.values()].every((times) => times === 1) &&
        this.canary.requests.every(({ headers }) => !("referer" in headers)),
      {
        arrived: Object.fromEntries(this.canary.arrived),
        referers: this.canary.requests.map(({ headers }) => headers.referer),
      },
    );
    await page.close();
  }

  toggle(page, file) {
    return evaluate(
      page,
      (file, orzFrame) => {
        const card = document
          .querySelector(`iframe[title="${file}"]`)
          .closest(orzFrame);
        [...card.querySelectorAll("button")]
          .find((button) => button.textContent === "Network")
          .click();
      },
      file,
      FRAME,
    );
  }

  async network() {
    const page = await this.open();
    await this.whole(page);
    await this.toggle(page, "page1.html");
    await sleep(500);
    await evaluate(page, () =>
      document.querySelector('iframe[title="page1.html"]').scrollIntoView(),
    );
    await sleep(SETTLE_MS);
    this.arrivals("Network lets out that page alone", PAGE("page1"));
    await this.picture(page, "network");
    await page.close();
  }

  // On a card of its own: a page that navigates itself adds to the history
  // whatever becomes of it, and the first card has one.
  async back() {
    const page = await this.open(2);
    await until(
      page,
      "a card",
      (markdown) => document.querySelector(markdown),
      MARKDOWN,
    );
    await page.navigate(this.path(3));
    const ran = (times) =>
      until(
        page,
        `the page to run ${times} times`,
        new Function(`return window.ran.length === ${times}`),
      );
    await ran(1);
    const before = await evaluate(page, () => history.length);
    await this.toggle(page, "page1.html");
    await ran(2);
    await this.toggle(page, "page1.html");
    await ran(3);
    const after = await evaluate(page, () => history.length);
    await evaluate(page, () => history.back());
    await sleep(1_000);
    const at = await evaluate(page, () => location.pathname);
    this.check(
      "after Network on and off, one Back leaves the card",
      after === before && at.endsWith("/issues/2"),
      { before, after, at },
    );
    await page.close();
  }

  /** Presses, with the mouse, a page's button at `i` of `buttonAt`. */
  async press(page, frame, i) {
    const at = await evaluate(
      page,
      (frame) => {
        const { x, y } = document.querySelector(frame).getBoundingClientRect();
        return { x, y };
      },
      frame,
    );
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", {
        type,
        x: at.x + BUTTON.width / 2,
        y: at.y + (i + 0.5) * BUTTON.height,
        ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }),
      });
    }
  }

  async worksIn(where, path) {
    const page = await this.open(path);
    const ran = (name) =>
      until(
        page,
        `${name} on ${where}`,
        (name) => window.ran.includes(name),
        name,
      );
    await ran("works");
    // A press on a frame whose first picture is not up yet goes nowhere.
    await sleep(500);
    const frame = 'iframe[title="works.html"]';
    await this.press(page, frame, 0);
    await sleep(500);
    this.check(
      `on ${where}, a page's submit handler runs`,
      await evaluate(page, () => window.ran.includes("submitted")),
    );
    const saved = join(this.downloads, "answers.json");
    rmSync(saved, { force: true });
    await this.press(page, frame, 1);
    for (let i = 0; i < 20 && !existsSync(saved); i++) await sleep(100);
    await sleep(100);
    const text = existsSync(saved) ? readFileSync(saved, "utf8") : null;
    this.check(
      `on ${where}, a page's link to a blob is saved`,
      text === ANSWERS,
      text,
    );
    await this.picture(page, `works-${where.replaceAll(" ", "-")}`);
    await page.close();
  }

  async working() {
    await this.worksIn(
      "the viewer",
      "/projects/alpha/issues/4?attachment=works.html",
    );
    await this.worksIn(
      "the page a tab gets",
      `/projects/alpha/attachments/${this.works.id}`,
    );
  }

  /** The composer with a file in its tray, open in the viewer. */
  async composing({
    text = this.staged,
    name = "staged.html",
    ...options
  } = {}) {
    const page = await this.open("/projects/alpha/issues/new", options);
    await until(page, "the composer", () =>
      document.querySelector("input[type=file]"),
    );
    const file = join(this.stack.dir, this.label, name);
    writeFileSync(file, text);
    const { root } = await page.send("DOM.getDocument");
    const { nodeId } = await page.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: "input[type=file]",
    });
    await page.send("DOM.setFileInputFiles", { nodeId, files: [file] });
    const view = `[aria-label="view ${name}"]`;
    await until(
      page,
      "the staged file",
      (view) => document.querySelector(view),
      view,
    );
    await evaluate(page, (view) => document.querySelector(view).click(), view);
    return page;
  }

  /** Waits for the staged page to run, and presses its forms. */
  async pressStaged(page) {
    await until(page, "the staged page to run", () =>
      window.ran.includes("staged"),
    );
    await sleep(500);
    for (let i = 0; i < 4; i++) {
      await this.press(page, 'iframe[title="staged.html"]', i);
      await sleep(400);
    }
    await sleep(SETTLE_MS);
  }

  /**
   * Has the page a staged file is framed in come without its policy, from a
   * server of its own: a response is paused only after its policy took
   * effect, and one made up here would come from no address, which the
   * browser lets reach no port of this machine.
   */
  async unguarded(page) {
    const path = "/api/preview-frame";
    const response = await fetch(
      `http://127.0.0.1:${this.stack.ports[this.label]}${path}`,
      { headers: { cookie: this.cookie } },
    );
    const body = await response.text();
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(body);
    });
    this.canary.servers.push(server);
    const url = `http://127.0.0.1:${await listen(server)}/`;
    await page.send("Fetch.enable", { patterns: [{ urlPattern: `*${path}` }] });
    page.on("Fetch.requestPaused", ({ requestId }) => {
      void page
        .send("Fetch.continueRequest", { requestId, url })
        .catch(() => {});
    });
  }

  /** Where a new tab shows the staged file the viewer is open on. */
  async stagedTab(page) {
    const link = '[role=dialog] a[href^="/staged-file"]';
    await until(
      page,
      "the link to a tab",
      (link) => document.querySelector(link),
      link,
    );
    return evaluate(
      page,
      (link) => document.querySelector(link).getAttribute("href"),
      link,
    );
  }

  async staging() {
    const open = await this.composing({
      bypass: true,
      before: (page) => this.unguarded(page),
    });
    await this.pressStaged(open);
    this.arrivals("policies off, all a staged page tries arrives", [
      ...PAGE("staged"),
      "staged-inner",
      "staged-self",
    ]);
    await this.picture(open, "staged-open");
    await open.close();

    const nothing = () =>
      this.canary.arrived.size === 0 && this.canary.connections === 0;
    const seen = () => ({
      arrived: [...this.canary.arrived.keys()],
      connections: this.canary.connections,
    });
    const page = await this.composing();
    await this.pressStaged(page);
    this.check("a staged page runs, and nothing arrives", nothing(), seen());
    await this.picture(page, "staged");
    // The composer stays open: the file is only in it.
    const tab = await this.open(await this.stagedTab(page));
    await this.pressStaged(tab);
    this.check(
      "a staged page runs in a new tab, and nothing arrives",
      nothing(),
      seen(),
    );
    await this.picture(tab, "staged-tab");
    await tab.close();
    await page.close();
  }

  async reloading() {
    const places = {
      "a sent page": () =>
        this.open("/projects/alpha/issues/4?attachment=again.html"),
      "a staged page": () => this.composing({ text: this.again }),
    };
    for (const [what, open] of Object.entries(places)) {
      const page = await open();
      await until(page, `${what} to run`, () => window.ran.includes("again 1"));
      const before = await evaluate(page, () => history.length);
      await sleep(SETTLE_MS);
      const [ran, after] = await evaluate(page, () => [
        window.ran,
        history.length,
      ]);
      this.check(
        `${what} that reloads itself runs again, and nothing arrives`,
        same(ran, ["again 1", "again 2"]) &&
          after === before &&
          this.canary.connections === 0,
        { ran, before, after, connections: this.canary.connections },
      );
      await page.close();
    }
  }

  /** A mail with its part listed. */
  async openMail(
    options,
    path = "/projects/alpha/issues/5?attachment=parts.eml",
    part = "part.html",
  ) {
    const page = await this.open(path, options);
    await until(
      page,
      "the mail",
      (part) =>
        document.querySelector("[role=dialog]")?.textContent.includes(part),
      part,
    );
    await sleep(500);
    return page;
  }

  /** A part in the viewer, from the mail's list. */
  async openPart(page, name = "part.html", frame = PART_FRAME) {
    await evaluate(
      page,
      (name) => {
        [...document.querySelectorAll("[role=dialog] a:not([download])")]
          .find((el) => el.textContent.startsWith(name))
          .click();
      },
      name,
    );
    await until(
      page,
      "its part",
      (frame) => document.querySelector(frame),
      frame,
    );
    await sleep(800);
  }

  nothingOfThePart(name) {
    const { arrived, connections } = this.canary;
    this.check(name, arrived.size === 0 && connections === 0, {
      arrived: [...arrived.keys()],
      connections,
    });
  }

  async mailPart() {
    const page = await this.openMail();
    await this.openPart(page);
    await sleep(SETTLE_MS);
    this.nothingOfThePart("of a mail part, nothing arrives");
    await this.picture(page, "part");
    await evaluate(page, () => {
      [...document.querySelectorAll("[role=dialog] button[aria-pressed]")]
        .find((el) => el.textContent === "Source")
        .click();
    });
    await until(
      page,
      "its source",
      (frame) => document.querySelector(frame) === null,
      PART_FRAME,
    );
    await sleep(SETTLE_MS);
    this.check(
      "a mail part's source is text",
      await evaluate(
        page,
        () => document.querySelector("[role=dialog] iframe") === null,
      ),
    );
    this.nothingOfThePart("nor of its source");
    await page.close();
    await this.mailPartInATab();
    await this.mailPartPressed();
  }

  /** Every tab at an address that `matches`, closed. */
  async closeTabs(matches) {
    const { targetInfos } = await this.browser.send("Target.getTargets");
    const tabs = targetInfos.filter(
      ({ type, url }) => type === "page" && matches(url),
    );
    for (const { targetId } of tabs) {
      await this.browser.send("Target.closeTarget", { targetId });
    }
    return tabs.map(({ url }) => url);
  }

  async mailPartInATab() {
    const page = await this.openMail();
    const saved = await evaluate(page, async () => {
      const link = document.querySelector(
        '[role=dialog] a[download="part.html"]',
      );
      return (await (await fetch(link.href)).blob()).type;
    });
    this.check(
      "a mail part's Download is a file that no browser opens",
      saved === "application/octet-stream",
      saved,
    );
    await this.followed(page, "its row, Ctrl held", 2, () =>
      [
        ...document.querySelectorAll("[role=dialog] a:not([download])"),
      ].findLast((el) => el.textContent.startsWith("part.html")),
    );
    await this.openPart(page);
    await this.followed(page, "the viewer's title bar", 0, () =>
      // The mail's own viewer, behind this one, has the link too.
      [
        ...document.querySelectorAll(
          '[role=dialog] a[aria-label="Open in new tab"]',
        ),
      ].at(-1),
    );
    await page.close();
  }

  async mailPicture() {
    const page = await this.openMail();
    /** The address of the picture that `scope` holds, once it is drawn. */
    const drawnIn = async (on, scope) => {
      const src = `() => (${scope})()?.querySelector("img")?.src`;
      await until(on, "the picture", src);
      return evaluate(on, src);
    };
    const row = `() =>
      [...document.querySelectorAll("[role=dialog] a:not([download])")]
        .find((el) => el.textContent.startsWith("picture.svg"))`;
    const viewer = `() => {
      const last = [...document.querySelectorAll("[role=dialog]")].at(-1);
      return last.querySelector('a[aria-label="Open in new tab"]') && last;
    }`;
    const urls = { list: await drawnIn(page, row) };
    await evaluate(page, `() => (${row})().click()`);
    urls.viewer = await drawnIn(page, viewer);
    const href = await evaluate(
      page,
      `() => (${viewer})()
        .querySelector('a[aria-label="Open in new tab"]').getAttribute("href")`,
    );
    const tab = await this.open(href);
    urls.tab = await drawnIn(tab, `() => document.querySelector("main")`);
    for (const [where, url] of Object.entries(urls)) {
      await this.openedAlone(url);
      this.nothingOfThePart(
        `of a mail's picture drawn in the ${where}, opened by itself, nothing arrives`,
      );
    }
    await this.openedAlone(
      `data:image/svg+xml,${encodeURIComponent(this.svg)}`,
    );
    // No request of it: a `data:` page may not have one of this machine's
    // addresses, and Chromium says so only once it has connected.
    this.check(
      "the picture as it was sent does connect to its host",
      this.canary.connections > 0,
      this.canary.connections,
    );
    await tab.close();
    await page.close();
  }

  async openedAlone(url) {
    this.canary.reset();
    await this.browser.send("Target.createTarget", { url });
    await sleep(SETTLE_MS);
    await this.closeTabs((at) => at.startsWith("data:image/svg"));
  }

  /** Clicks the link to the mail's part that `find` gives, and checks its tab. */
  async followed(page, from, modifiers, find) {
    const at = await evaluate(
      page,
      `(() => {
        const box = (${find})().getBoundingClientRect();
        return { x: box.x + Math.min(box.width / 2, 20), y: box.y + box.height / 2 };
      })`,
    );
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        modifiers,
        ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }),
      });
    }
    await sleep(SETTLE_MS);
    this.nothingOfThePart(
      `of a mail part in a new tab from ${from}, nothing arrives`,
    );
    const tabs = await this.closeTabs((url) =>
      /^blob:|\/mail-part#name=part\.html&/.test(url),
    );
    this.check(
      "and the tab is at a page of todou's",
      tabs.length === 1 && tabs[0].startsWith(`${this.origin}/mail-part#`),
      tabs,
    );
  }

  async mailPartPressed() {
    const page = await this.openMail({ bypass: true });
    await this.openPart(page);
    // The link comes last, and shows that the presses reach the page.
    for (let i = 0; i < 5; i++) {
      await this.press(page, PART_FRAME, i);
      await sleep(400);
    }
    await sleep(SETTLE_MS);
    this.check(
      "policy bypassed, a mail part's script does not run",
      !(await evaluate(page, () => window.ran.includes("part"))),
    );
    this.arrivals(
      "policy bypassed, of a mail part only its image and its link arrive",
      ["part-img", "part-link"],
    );
    await this.closeTabs((url) => url.includes(this.host));
    await page.close();
  }

  /** How much of what is in `scope` is the colour of the PDF's page. */
  async greenIn(page, scope) {
    const clip = await evaluate(
      page,
      (scope) => {
        const box = document.querySelector(scope)?.getBoundingClientRect();
        return box && { x: box.x, y: box.y, width: box.width, height: 300 };
      },
      scope,
    );
    if (!clip) return 0;
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
      clip: { ...clip, scale: 1 },
    });
    return evaluate(
      page,
      async (src, green) => {
        const image = new Image();
        image.src = `data:image/png;base64,${src}`;
        await image.decode();
        const { width, height } = image;
        const g = new OffscreenCanvas(width, height).getContext("2d");
        g.drawImage(image, 0, 0);
        const { data } = g.getImageData(0, 0, width, height);
        let found = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (green.every((v, k) => Math.abs(data[i + k] - v) < 24)) found++;
        }
        return found / (width * height);
      },
      data,
      GREEN,
    );
  }

  /** Checks that `page` draws its PDF, in the one element it is to be in. */
  async pdfDrawn(page, where, tag) {
    const drawn = `${where.startsWith("the viewer") ? "[role=dialog]" : "body"} :is(iframe, embed)`;
    await until(
      page,
      `the PDF in ${where}`,
      (drawn) => document.querySelector(drawn),
      drawn,
    );
    let green = 0;
    for (let i = 0; i < 40 && green < 0.3; i++) {
      await sleep(200);
      green = await this.greenIn(page, drawn);
    }
    const tags = await evaluate(
      page,
      (drawn) =>
        [...document.querySelectorAll(drawn)].map((el) => el.localName),
      drawn,
    );
    const device = tag === "embed" ? "a phone" : "a computer";
    this.check(
      `in ${where}, ${device} is drawn a PDF in an <${tag}>`,
      green >= 0.3 && same(tags, [tag]),
      { green, tags },
    );
    await this.picture(page, `pdf-${where}-${device}`.replaceAll(/\W+/g, "-"));
  }

  /**
   * What an `<embed>` on todou's page does with a page that says it is a PDF.
   * The same file runs in a sandboxed frame beside it, or "nothing ran" would
   * say no more than that nobody was listening.
   */
  async pdfDisguised(page) {
    const elsewhere = [
      `http://${this.host}/x/embed.pdf`,
      ...(this.label === "usercontent"
        ? [`http://a.uc.localhost:${this.stack.ports.usercontent}/paper.pdf`]
        : []),
    ];
    this.canary.reset();
    await evaluate(
      page,
      (urls, html, framed) => {
        window.ran = [];
        window.refused = [];
        document.addEventListener("securitypolicyviolation", (event) =>
          window.refused.push([event.effectiveDirective, event.blockedURI]),
        );
        const blob = new Blob([html], { type: "application/pdf" });
        for (const src of [...urls, URL.createObjectURL(blob)]) {
          const embed = document.createElement("embed");
          Object.assign(embed, { type: "application/pdf", src });
          document.body.append(embed);
        }
        const frame = document.createElement("iframe");
        frame.sandbox = "allow-scripts";
        frame.src = framed;
        document.body.append(frame);
      },
      [...this.disguised.map(({ url }) => url), ...elsewhere],
      liar("at an object URL"),
      this.disguised.find(({ type }) => type === "text/html").url,
    );
    await until(page, "the page in a frame", () => window.ran.length > 0);
    await sleep(SETTLE_MS);
    const { ran, refused } = await evaluate(page, () => ({
      ran: window.ran,
      refused: window.refused,
    }));
    this.check(
      "a page that says it is a PDF runs in a frame, and in no <embed>",
      same(ran, ["sent as text/html"]),
      ran,
    );
    // An object URL that is refused is reported as "blob" and no address.
    const hostOf = (url) => (URL.canParse(url) ? new URL(url).host : url);
    this.check(
      "an <embed> is refused every other host, and nothing arrives",
      same(
        refused.map(([directive, url]) => `${directive} ${hostOf(url)}`),
        elsewhere.map((url) => `object-src ${hostOf(url)}`),
      ) && this.canary.connections === 0,
      { refused, connections: this.canary.connections },
    );
  }

  /** A page that says it is a PDF, open in the viewer on a phone. */
  async pdfLiesInViewer(page, what) {
    await until(page, `${what} in the viewer`, () =>
      document.querySelector("[role=dialog] embed"),
    );
    await sleep(SETTLE_MS);
    const { ran, tags } = await evaluate(page, () => ({
      ran: window.ran,
      tags: [
        ...document.querySelectorAll("[role=dialog] :is(iframe, embed)"),
      ].map((el) => el.localName),
    }));
    // One at an object URL runs nothing under todou's `script-src` even where
    // it is taken for a page, and only what is drawn tells.
    const green = await this.greenIn(page, "[role=dialog] embed");
    this.check(
      `in the viewer, ${what} that is a page is not drawn as one, and runs nothing`,
      same(ran, []) && same(tags, ["embed"]) && green < 0.01,
      { ran, tags, green },
    );
    await page.close();
  }

  async pdfs() {
    const phone = { before: asPhone };
    const viewed = (name) => `/projects/alpha/issues/4?attachment=${name}`;
    const sent = `/projects/alpha/attachments/${this.pdf.id}`;

    const tab = await this.open(sent, phone);
    await this.pdfDrawn(tab, "the page a tab gets", "embed");
    await this.pdfDisguised(tab);
    await tab.close();
    const viewer = await this.open(viewed("paper.pdf"), phone);
    await this.pdfDrawn(viewer, "the viewer", "embed");
    await viewer.close();
    for (const [where, path] of [
      ["the page a tab gets", sent],
      ["the viewer", viewed("paper.pdf")],
    ]) {
      const page = await this.open(path);
      await this.pdfDrawn(page, where, "iframe");
      await page.close();
    }

    const composer = await this.composing({
      name: "staged.pdf",
      text: PDF,
      ...phone,
    });
    await this.pdfDrawn(composer, "the viewer of a file not sent yet", "embed");
    const staged = await this.open(await this.stagedTab(composer), phone);
    await this.pdfDrawn(staged, "the tab of a file not sent yet", "embed");
    await staged.close();
    await composer.close();

    const mail = await this.openMail(phone, viewed("paper.eml"), "inside.pdf");
    await this.openPart(mail, "inside.pdf", "[role=dialog] embed");
    await this.pdfDrawn(mail, "the viewer of a mail's part", "embed");
    await mail.close();

    await this.pdfLiesInViewer(
      await this.open(viewed("liar.pdf"), phone),
      "a PDF of a card's",
    );
    await this.pdfLiesInViewer(
      await this.composing({
        name: "staged-liar.pdf",
        text: liar("not sent yet"),
        ...phone,
      }),
      "a PDF not sent yet",
    );
  }

  async preparing() {
    await this.staging();
    await this.reloading();
    await this.mailPart();
    await this.mailPicture();
    await this.pdfs();
  }

  async proxied() {
    const page = await this.open();
    const proxy = `http://img.localhost:${this.stack.ports[this.label]}`;
    // The two events of one request come in either order.
    const asked = new Set();
    const sent = new Map();
    page.on("Network.requestWillBeSent", ({ requestId, request }) => {
      if (request.url.startsWith(proxy)) asked.add(requestId);
    });
    page.on("Network.requestWillBeSentExtraInfo", ({ requestId, headers }) => {
      sent.set(requestId, headers);
    });
    await this.whole(page);
    this.check("the proxy is not asked before the reader is", asked.size === 0);
    for (const name of ["body", "notes"]) await this.load(page, name);
    const wanted = [...BODY, "notes"];
    const drawn = await evaluate(
      page,
      (proxy, markdown) =>
        [
          ...[...document.querySelectorAll(`${markdown} img`)]
            .filter((img) => img.naturalWidth > 0)
            .map((img) => img.src),
          ...[...document.querySelectorAll(`${markdown} svg image`)].map(
            (image) => image.href.baseVal,
          ),
        ]
          .filter((url) => url.startsWith(proxy))
          .map((url) => new URL(url).pathname.split("/").at(-1)),
      proxy,
      MARKDOWN,
    );
    this.check(
      "the images are drawn from the proxy",
      same(
        new Set(drawn),
        wanted.map((name) => `${name}.svg`),
      ),
      drawn,
    );
    this.check(
      "the browser never calls their host",
      this.canary.connections === 0 && this.canary.arrived.size === 0,
      [...this.canary.arrived.keys()],
    );
    const seen = this.upstream.requests;
    this.check(
      "the proxy does, telling it nothing",
      same(new Set(seen.map(({ name }) => name)), [...BODY, "notes"]) &&
        seen.every(({ headers }) =>
          same(Object.keys(headers), [
            "accept",
            "connection",
            "host",
            "user-agent",
          ]),
        ),
      seen,
    );
    const headers = [...asked].map((id) => sent.get(id) ?? null);
    this.check(
      "no request to the proxy carries a cookie",
      headers.length > 0 &&
        headers.every(
          (one) =>
            one !== null &&
            !Object.keys(one).some((name) => name.toLowerCase() === "cookie"),
        ),
      headers,
    );
    await page.close();
  }
}

async function until(page, what, fn, ...args) {
  const budgetMs = 20_000;
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    // As a boolean: an element does not come back by value.
    const found = new Function(
      `return Boolean((${fn})(...${JSON.stringify(args)}))`,
    );
    if (await evaluate(page, found).catch(() => false)) return;
    await sleep(100);
  }
  const text = await evaluate(page, () =>
    document.body?.innerText.slice(0, 600),
  ).catch(() => "(no page)");
  throw new Error(`waited ${budgetMs}ms for ${what}\n${text}`);
}

/**
 * Has the server find `host` at a public address, example.com's, on port 80
 * and reach `port` of this machine there. Its checks run as they are; only
 * what is past them is swapped, since a smoke has no public address to answer
 * on.
 */
const dialLocally = (host, port) =>
  `data:text/javascript,${encodeURIComponent(`
import dns from "node:dns";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const { lookup } = dns.promises;
dns.promises.lookup = async (name, options) =>
  name === ${JSON.stringify(host)}
    ? [{ address: "93.184.216.34", family: 4 }]
    : lookup(name, options);
syncBuiltinESMExports();
const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options?.host === ${JSON.stringify(host)} && Number(options.port) === 80) {
    Object.assign(options, { host: "127.0.0.1", port: ${port} });
    delete options.lookup;
  }
  return connect.apply(this, args);
};
`)}`;

const DEPLOYMENTS = ["plain", "proxy", "usercontent"];

async function main() {
  const flags = new Set(process.argv.slice(2));
  if (flags.has("--help")) {
    console.log(HELP);
    return 0;
  }
  const only = DEPLOYMENTS.filter((label) => flags.has(`--only=${label}`));
  const chosen = only.length > 0 ? only : DEPLOYMENTS;
  const unknown = [...flags].filter(
    (flag) =>
      flag !== "--keep" &&
      !DEPLOYMENTS.some((label) => flag === `--only=${label}`),
  );
  if (unknown.length > 0) {
    console.error(`${NAME}: unknown option ${unknown.join(" ")}\n${HELP}`);
    return 2;
  }
  let stack;
  let exitCode = 0;
  const canaries = [];
  try {
    const hosts = Object.fromEntries(
      await Promise.all(
        DEPLOYMENTS.map(async (label) => {
          const canary = new Canary();
          const upstream = new Canary();
          canaries.push(canary, upstream);
          const ports = {
            browser: await canary.http(),
            upstream: await upstream.http(),
            "mail-preconnect": await canary.tcp("mail"),
          };
          for (const page of ["page1", "page2", "staged", "part"]) {
            ports[`${page}-preconnect`] = await canary.tcp(
              `${page}-preconnect`,
            );
            ports[`${page}-webrtc`] = await canary.udp(`${page}-webrtc`);
          }
          return [
            label,
            { host: `pics-${label}.test`, canary, upstream, ports },
          ];
        }),
      ),
    );
    const pick = (all) =>
      Object.fromEntries(chosen.map((label) => [label, all[label]]));
    const at = (label) => (port) => `http://${label}.localhost:${port}`;
    stack = await createBuiltStack({
      root: ROOT,
      prefix: `${NAME}-`,
      name: NAME,
      keep: flags.has("--keep"),
      deployments: pick({
        plain: (port) => ({ http: [`public_origin = "${at("plain")(port)}"`] }),
        proxy: (port) => ({
          http: [`public_origin = "${at("proxy")(port)}"`],
          more: [
            "[external_content.image_proxy]",
            `origin = "${at("img")(port)}"`,
          ],
          nodeArgs: [
            "--import",
            dialLocally(hosts.proxy.host, hosts.proxy.ports.upstream),
          ],
        }),
        usercontent: (port) => ({
          http: [
            `public_origin = "${at("usercontent")(port)}"`,
            `usercontent_origin = "${at("uc")(port)}"`,
          ],
        }),
      }),
    });
    stack.shots = join(stack.dir, "shots");
    mkdirSync(stack.shots);
    const sites = Object.fromEntries(
      chosen.map((label) => {
        const { host, canary, upstream, ports } = hosts[label];
        const site = new Site(label, stack, host, canary, ports);
        site.upstream = upstream;
        return [label, site];
      }),
    );
    const runs = {
      plain: async (site) => {
        await site.closed();
        await site.preview(false);
        await site.everythingOpen();
        await site.letIn();
        await site.network();
        await site.back();
        await site.working();
        await site.preparing();
      },
      proxy: async (site) => {
        await site.closed();
        await site.proxied();
      },
      usercontent: async (site) => {
        await site.closed();
        await site.network();
        await site.working();
        await site.preparing();
      },
    };
    const outcomes = await Promise.allSettled(
      Object.values(sites).map(async (site) => {
        await site.seed();
        await site.start();
        await runs[site.label](site).catch(async (error) => {
          if (site.page)
            await site.picture(site.page, "failed").catch(() => {});
          throw error;
        });
      }),
    );
    for (const [i, outcome] of outcomes.entries()) {
      if (outcome.status === "rejected") {
        exitCode = 2;
        const error = outcome.reason?.stack ?? String(outcome.reason);
        cases.push({
          name: `${chosen[i]}: runner`,
          status: "fail",
          error,
        });
        console.error(`${NAME}: ${chosen[i]}: ${error}`);
      }
    }
    if (exitCode === 0 && failures.length > 0) exitCode = 1;
  } catch (error) {
    exitCode = 2;
    cases.push({
      name: "runner",
      status: "fail",
      error: error.stack ?? String(error),
    });
    console.error(`${NAME}: ${error.stack ?? error}`);
  } finally {
    for (const canary of canaries) canary.close();
    if (stack) {
      const report = {
        name: NAME,
        status: exitCode === 0 ? "pass" : "fail",
        exitCode,
        versions: stack.versions,
        cases,
      };
      if (existsSync(stack.dir)) {
        writeFileSync(
          resolve(stack.dir, `${NAME}-report.json`),
          `${JSON.stringify(report, null, 2)}\n`,
        );
      }
      if (exitCode !== 0 || flags.has("--keep")) {
        stack.keep = {
          remove: ["dist", ...DEPLOYMENTS],
          message: `kept the report and pictures: ${stack.dir}`,
        };
      }
      await stack.cleanup().catch((error) => {
        exitCode = 2;
        console.error(`${NAME}: cleanup: ${error.stack ?? error}`);
      });
    }
  }
  console.log(
    `${NAME}: ${cases.filter(({ status }) => status === "pass").length} of ${cases.length} passed`,
  );
  return exitCode;
}

process.exitCode = await main();
