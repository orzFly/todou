#!/usr/bin/env node
/**
 * What only a real browser can say about a refused sign-in.
 *
 * With `oidc` (T-1051): that the subject the provider gave is on the login
 * page when the browser comes back from the provider, digit for digit, and
 * still there after a reload, in another tab and on the way back from another
 * page; that another browser opening the same address is shown none; and that
 * it is gone once somebody has signed in. Between the server and the page it
 * travels in a cookie, and whether a browser keeps that cookie, and sends it,
 * is the browser's to say.
 *
 * With `forward` (T-1300), where every request carries who is asking and the
 * page has the answer to the account's own read to go by: that whoever the
 * server refuses is told so, and not that it could not be reached; that a
 * proxy failing by itself is not taken for the server refusing; and that an
 * account deactivated while its page is open loses the page at its next read,
 * and has it back once it is let in again. The answer reaches the page
 * through a proxy and in a batch, and the unit tests go round both.
 *
 * And of an invite link (T-674), which has to outlive a sign-in at another
 * site: that the address an admin copies leads somebody with no account
 * through the provider and back, and into the project; that it does so by way
 * of a refusal as well, and of another account; and that the provider is never
 * told the address it came from.
 *
 * The web client is built, and served by the server, with an identity
 * provider of the server tests' own in front of it, or a proxy of this file's
 * own. The browser reaches it at `localhost`, where it takes a Secure cookie
 * over plain http, so the cookie has the name and attributes it has behind
 * https.
 *
 * Every case runs once as the page is, and once more for each of its faults,
 * which has to turn it red.
 *
 * Usage: node scripts/sign-in-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startStubIssuer } from "../projects/server/test/stub-issuer.ts";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import {
  createBuiltStack,
  sanitizedEnvironment,
} from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const VIEWPORT = { width: 1000, height: 800, deviceScaleFactor: 1 };
/** Cases at a time, each with a tab or two. */
const LANES = 4;
/** What a number read out of an address would lose its last digits to. */
const SUBJECT = "104273519846120384756";
const REFUSED = "/login?error=provision_denied&provider=cloud";
/** Accounts to hand out in `forward` mode, one a run of a case that needs one. */
const SPARES = 5;

/** Runs `change` on every answer of `/auth/mode` that a page reads. */
const answered = (change) => `{
  const change = ${change};
  const walk = (value) => {
    if (value === null || typeof value !== "object") return value;
    if (value.mode === "oidc") change(value);
    else Object.values(value).forEach(walk);
    return value;
  };
  const parse = JSON.parse;
  JSON.parse = (...given) => walk(parse(...given));
  const json = Response.prototype.json;
  Response.prototype.json = async function () { return walk(await json.call(this)); };
}`;

const NO_ACCOUNT = "You do not have an account on todou";
const NO_ACCESS = "You do not have access to todou";
const DEACTIVATED = "This account is deactivated";

/** Runs `change` on the details of every refusal that a page reads. */
const refusedAnswer = (change) => `{
  const change = ${change};
  const parse = JSON.parse;
  const walk = (value) => {
    if (value === null || typeof value !== "object") return value;
    if (value.code === "provision_denied" && value.details) change(value.details);
    else Object.values(value).forEach(walk);
    return value;
  };
  JSON.parse = (...given) => walk(parse(...given));
  const json = Response.prototype.json;
  Response.prototype.json = async function () { return walk(await json.call(this)); };
}`;

/** The ways a proxy fails by itself, a 403 of its own among them. */
const FAILURES = {
  "a 502": (res) => html(res, 502, "Bad Gateway"),
  "its own 403": (res) => html(res, 403, "Forbidden"),
  "an answer cut off": (res) => {
    res.writeHead(200, {
      "content-type": "application/json",
      "content-length": "500",
    });
    res.write('{"id":1,"lo');
    setTimeout(() => res.destroy(), 50);
  },
  "no answer": (res) => res.destroy(),
};
function html(res, status, title) {
  res.writeHead(status, { "content-type": "text/html" });
  res.end(`<h1>${title}</h1>`);
}

/** The headers a proxy vouches for somebody with. */
const person = (name, subject = `sub-${name}`, groups = "all,ops") => ({
  "x-user": name,
  "x-uid": subject,
  "x-groups": groups,
});
const OUTSIDER = person("outsider", "sub-outsider", "all");

/** The login page once it says what happened, and what it says. */
async function refusal(page) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const saw = await evaluate(page, () => ({
      at: location.pathname + location.search,
      said:
        document.body?.innerText.includes("no account exists here") === true,
      subject: document.querySelector("code")?.textContent ?? null,
      explained:
        document.body?.innerText.includes(
          "This is the subject your identity provider asserted.",
        ) === true,
    })).catch(() => null);
    if (saw?.said) return saw;
    if (Date.now() > deadline) {
      throw new Error(`no refusal on the page: ${JSON.stringify(saw)}`);
    }
    await sleep(50);
  }
}
const shows = (saw, subject) =>
  saw.at === REFUSED &&
  saw.subject === subject &&
  saw.explained === (subject !== null);

/** Leaves the page there is, so that the next look is not at that one. */
async function leave(page, go) {
  await evaluate(page, () => {
    document.body.textContent = "";
  });
  await go();
}

/**
 * What the page says and offers, once it says any of `words`; or at the end
 * of the wait, for a page that never does has the wrong thing on it.
 */
async function said(page, words, wait = 10_000) {
  const deadline = Date.now() + wait;
  for (;;) {
    const saw = await evaluate(page, () => ({
      heading: document.querySelector("h1")?.textContent ?? null,
      subject: document.querySelector("code")?.textContent ?? null,
      explained:
        document.body?.innerText.includes(
          "Send this to your administrator.",
        ) === true,
      unreached:
        document.body?.innerText.includes("Couldn't reach the todou server") ===
        true,
      stuck: document.body?.innerText.includes("Couldn't load") === true,
      app: document.querySelector("header") !== null,
      text: document.body?.innerText ?? "",
    })).catch(() => ({ text: "" }));
    const { text, ...rest } = saw;
    if (words.test(text)) return rest;
    if (Date.now() > deadline) return { ...rest, never: String(words) };
    await sleep(50);
  }
}
const press = (page, name) =>
  evaluate(
    page,
    (name) => {
      [...document.querySelectorAll("button, a")]
        .find((button) => new RegExp(name).test(button.textContent))
        ?.click();
    },
    name.source,
  );
const EITHER = /Couldn't reach|You do not have|deactivated/;
const LIST = /No open issues/;
const BACK = /No open issues|Couldn't/;
const refusedAs = (saw, heading, subject = null) =>
  saw.heading === heading &&
  saw.subject === subject &&
  saw.explained === (subject !== null) &&
  !saw.unreached &&
  !saw.app;

/** What a server that gave its refusals no code of their own would answer. */
const uncoded = (text) =>
  text.replaceAll(
    /"(?:provision_denied|admission_denied|account_disabled)"/g,
    '"forbidden"',
  );

/** Presses the button or the link of that name, as a mouse does. */
async function click(page, name) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const at = await evaluate(
      page,
      (name) => {
        const control = [...document.querySelectorAll("button, a[href]")].find(
          (el) =>
            (el.getAttribute("aria-label") ?? el.textContent).trim() === name,
        );
        if (!control || control.disabled) return null;
        const { x, y, width, height } = control.getBoundingClientRect();
        const spot = [x + width / 2, y + height / 2];
        // Not through a dialog that is still on its way in.
        return control.contains(document.elementFromPoint(...spot))
          ? spot
          : null;
      },
      name,
    ).catch(() => null);
    if (at) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", {
          type,
          x: at[0],
          y: at[1],
          button: "left",
          clickCount: 1,
        });
      }
      return;
    }
    if (Date.now() > deadline) {
      const saw = await evaluate(page, () => [
        location.href,
        document.body?.innerText.slice(0, 400),
      ]).catch(() => null);
      throw new Error(
        `nothing to press called ${name}: ${JSON.stringify(saw)}`,
      );
    }
    await sleep(50);
  }
}

/** Does what leads to another page, and waits until that one is there. */
async function onward(page, go) {
  await evaluate(page, () => {
    window.leaving = true;
  });
  await go();
  const deadline = Date.now() + 10_000;
  while (
    await evaluate(
      page,
      () => window.leaving === true || document.readyState !== "complete",
    ).catch(() => true)
  ) {
    if (Date.now() > deadline) throw new Error("the page never went on");
    await sleep(50);
  }
}

/** What the invite page says once it says anything, and where the page is. */
async function invitation(page) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    // By its words: a build gives the classes short names.
    const saw = await evaluate(page, () => ({
      at: location.pathname,
      title: location.pathname.startsWith("/invite/")
        ? (document.querySelector("h1")?.textContent ?? null)
        : null,
      login: document.body?.innerText.match(/^@\S+$/m)?.[0] ?? null,
    })).catch(() => ({ at: null, title: null }));
    if (saw.title !== null || Date.now() > deadline) return saw;
    await sleep(50);
  }
}

let turn = Promise.resolve();
/** One at a time, for what the cases under way together have but one of. */
const alone = (act) => {
  const done = turn.then(act);
  turn = done.catch(() => {});
  return done;
};

/** Goes through the provider as `name`, whom it has signed in already. */
const signIn = (home, name, page, go) =>
  alone(async () => {
    home.subject = `sub-${name}`;
    home.idTokenClaims = { preferred_username: name };
    await onward(page, go);
  });

let projects = 0;
/** An admin makes a link by hand and copies it, as they would to send it. */
async function invite({ context, page, server, home }) {
  await signIn(home, "alice", page, () =>
    page.navigate(`${server}/api/auth/login/oidc`),
  );
  const slug = `invited-${projects++}`;
  await evaluate(
    page,
    async (slug) => {
      const made = await fetch("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, name: "Potato field" }),
      });
      if (!made.ok) throw new Error(`no project: ${made.status}`);
    },
    slug,
  );
  await page.navigate(`${server}/projects/${slug}/settings/members`);
  await click(page, "Add person");
  await click(page, "With a link");
  await click(page, "Create link");
  await page.cdp.send("Browser.grantPermissions", {
    origin: server,
    browserContextId: context.browserContextId,
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  // There is one clipboard to the browser.
  const link = await alone(async () => {
    await click(page, "Copy link");
    await sleep(200);
    return evaluate(page, () => navigator.clipboard.readText());
  });
  await click(page, "Done");
  return { slug, link };
}

const INVITED = "alice invited you to Potato field";
/** A way in that has lost where it was to lead back to. */
const NO_WAY_BACK = `document.addEventListener("click", (event) => {
  const link = event.target.closest?.('a[href*="/api/auth/login"]');
  if (link) link.href = link.href.replace(/[?].*/, "");
}, true);`;

const CASES = [
  {
    name: "an-invite-leads-through-the-sign-in-into-the-project",
    run: async (at, { script }) => {
      const { slug, link } = await invite(at);
      const guest = await at.visit({ script });
      await guest.navigate(link);
      const saw = { link: link.slice(0, -26), before: await invitation(guest) };
      if (saw.before.title === INVITED) {
        await signIn(at.home, `newcomer-${slug}`, guest, () =>
          click(guest, "Sign in with Home SSO"),
        );
        saw.after = await invitation(guest);
      }
      if (saw.after?.title === INVITED) {
        await click(guest, "Join Potato field");
        const deadline = Date.now() + 5_000;
        do {
          await sleep(50);
          saw.landed = await evaluate(guest, () => location.pathname);
        } while (saw.landed !== `/projects/${slug}` && Date.now() < deadline);
        saw.open = await evaluate(
          guest,
          async (slug) => (await fetch(`/api/projects/${slug}`)).status,
          slug,
        );
      }
      return {
        ok:
          saw.after?.login === `@newcomer-${slug}` &&
          saw.landed === `/projects/${slug}` &&
          saw.open === 200,
        saw,
      };
    },
    faults: {
      "not-all-of-the-link-is-copied": {
        own: `{
          const write = Clipboard.prototype.writeText;
          Clipboard.prototype.writeText = function (text) { return write.call(this, text.slice(0, -1)); };
        }`,
      },
      "the-way-back-is-forgotten": { script: NO_WAY_BACK },
    },
  },
  {
    name: "the-provider-is-not-told-of-the-invite",
    run: async (at, { script }) => {
      const { slug, link } = await invite(at);
      const guest = await at.visit({ script });
      const told = [];
      guest.on("Network.requestWillBeSentExtraInfo", ({ headers }) => {
        const host = headers.Host ?? headers.host ?? headers[":authority"];
        if (`http://${host}` !== at.home.origin) return;
        told.push(headers.Referer ?? headers.referer ?? null);
      });
      await guest.navigate(link);
      await invitation(guest);
      await signIn(at.home, `newcomer-${slug}`, guest, () =>
        click(guest, "Sign in with Home SSO"),
      );
      await invitation(guest);
      return {
        ok: told.length > 0 && !told.some((from) => from?.includes("/invite/")),
        saw: told.map((from) => from?.replace(/\w{26}$/, "…") ?? null),
      };
    },
    faults: {
      "a-page-that-tells-where-it-is": {
        script: `document.addEventListener("click", (event) => {
          event.target.closest?.("a")?.setAttribute("referrerpolicy", "unsafe-url");
        }, true);`,
      },
    },
  },
  {
    name: "a-refusal-still-leads-back-to-the-invite",
    run: async (at, { script }) => {
      const { slug, link } = await invite(at);
      const guest = await at.visit({ script });
      await guest.navigate(link);
      await invitation(guest);
      await onward(guest, () => click(guest, "Sign in with Cloud SSO"));
      const saw = { refused: (await refusal(guest)).subject };
      await signIn(at.home, `newcomer-${slug}`, guest, () =>
        click(guest, "Sign in with Home SSO"),
      );
      saw.after = await invitation(guest);
      return {
        ok: saw.refused === SUBJECT && saw.after.title === INVITED,
        saw: { ...saw, after: saw.after.title },
      };
    },
    faults: { "the-way-back-is-forgotten": { script: NO_WAY_BACK } },
  },
  {
    name: "another-account-comes-back-to-the-invite",
    run: async (at, { script }) => {
      const { slug, link } = await invite(at);
      const guest = await at.visit({ script });
      await signIn(at.home, `first-${slug}`, guest, () =>
        guest.navigate(`${at.server}/api/auth/login/oidc`),
      );
      await onward(guest, () => guest.navigate(link));
      const saw = { first: (await invitation(guest)).login };
      await click(guest, "Switch account");
      await signIn(at.home, `second-${slug}`, guest, () =>
        click(guest, "Sign in with Home SSO"),
      );
      saw.second = (await invitation(guest)).login;
      return {
        ok: saw.first === `@first-${slug}` && saw.second === `@second-${slug}`,
        saw,
      };
    },
    faults: { "the-way-back-is-forgotten": { script: NO_WAY_BACK } },
  },
  {
    name: "whoever-was-refused-keeps-their-subject",
    run: async ({ context, page, server }, { forget }) => {
      await page.navigate(`${server}/api/auth/login/cloud`);
      const saw = { first: await refusal(page) };
      await forget?.(page);
      await leave(page, () => page.send("Page.reload"));
      saw.reloaded = await refusal(page);
      const tab = await context.newPage({ viewport: VIEWPORT });
      await tab.navigate(`${server}${REFUSED}`);
      saw.tab = await refusal(tab);
      // Not by `leave`: the browser may hand back the very page that was left.
      await page.navigate(`${server}/api/version`);
      await evaluate(page, () => history.back());
      saw.back = await refusal(page);
      return { ok: Object.values(saw).every((s) => shows(s, SUBJECT)), saw };
    },
    faults: {
      "the-cookie-is-not-kept": {
        forget: (page) => page.send("Network.clearBrowserCookies"),
      },
      "read-as-a-number": {
        script: answered(
          "(mode) => { const own = mode.refused_sign_in; if (own) own.subject = Number(own.subject); }",
        ),
      },
    },
  },
  {
    name: "another-browser-is-shown-none",
    run: async ({ page, server }) => {
      await page.navigate(`${server}${REFUSED}`);
      const saw = await refusal(page);
      return { ok: shows(saw, null), saw };
    },
    faults: {
      "told-to-everybody": {
        script: answered(
          `(mode) => { mode.refused_sign_in = { provider: "cloud", subject: "${SUBJECT}" }; }`,
        ),
      },
    },
  },
  {
    name: "a-sign-in-forgets-the-refusal",
    run: async ({ page, server }, { over = "/api/auth/login/oidc" }) => {
      await page.navigate(`${server}/api/auth/login/cloud`);
      const saw = { refused: await refusal(page) };
      await leave(page, () => page.navigate(`${server}${over}`));
      await page.navigate(`${server}${REFUSED}`);
      saw.afterwards = await refusal(page);
      return {
        ok: shows(saw.refused, SUBJECT) && shows(saw.afterwards, null),
        saw,
      };
    },
    faults: { "nobody-signs-in": { over: "/api/version" } },
  },
  {
    name: "whoever-has-no-account-is-told-so-and-comes-in-with-one",
    on: "forward",
    run: async ({ page, site }, how) => {
      const login = `spare-${++site.spares}`;
      const proxy = await site.proxy(person("newcomer", SUBJECT), how);
      await page.navigate(`${proxy.origin}/projects/homelab`);
      const saw = { refused: await said(page, EITHER) };
      await site.give(login, SUBJECT);
      await press(page, /Try again|Retry/);
      saw.after = await said(page, BACK);
      await site.give(login, `sub-${login}`);
      return {
        ok:
          refusedAs(saw.refused, NO_ACCOUNT, SUBJECT) &&
          saw.after.heading === "Issues",
        saw,
      };
    },
    faults: {
      "refused-with-no-code": { rewrite: uncoded },
      "read-as-a-number": {
        script: refusedAnswer(
          "(details) => { details.subject = Number(details.subject); }",
        ),
      },
    },
  },
  {
    name: "whoever-is-not-admitted-is-told-so",
    on: "forward",
    run: async ({ page, site }, how) => {
      const proxy = await site.proxy(OUTSIDER, how);
      await page.navigate(`${proxy.origin}/`);
      const saw = await said(page, EITHER);
      return { ok: refusedAs(saw, NO_ACCESS), saw };
    },
    faults: { "refused-with-no-code": { rewrite: uncoded } },
  },
  {
    name: "a-proxy-that-fails-is-not-a-refusal",
    on: "forward",
    run: async ({ context, site }, { refused = false }) => {
      const saw = {};
      for (const [name, fail] of Object.entries(FAILURES)) {
        const proxy = await (refused
          ? site.proxy(OUTSIDER)
          : site.proxy(person("alice"), { fail }));
        const page = await context.newPage({ viewport: VIEWPORT });
        await page.navigate(`${proxy.origin}/projects/homelab`);
        saw[name] = await said(page, EITHER);
        await page.close();
      }
      return { ok: Object.values(saw).every((s) => s.unreached && s.app), saw };
    },
    faults: { "the-server-refuses": { refused: true } },
  },
  {
    name: "deactivated-with-the-page-open",
    on: "forward",
    run: async ({ page, site }, how) => {
      const login = `spare-${++site.spares}`;
      const proxy = await site.proxy(person(login), how);
      await page.navigate(`${proxy.origin}/projects/homelab`);
      const saw = { open: await said(page, LIST) };
      await site.admin("POST", `/admin/users/${login}/disable`);
      // Whatever the page reads next is refused.
      await press(page, /^Board$/);
      saw.shut = await said(page, /deactivated/, how.wait);
      await site.admin("POST", `/admin/users/${login}/enable`);
      await press(page, /Try again|Retry/);
      saw.back = await said(page, /Backlog|Couldn't/);
      return {
        ok:
          saw.open.heading === "Issues" &&
          refusedAs(saw.shut, DEACTIVATED) &&
          saw.back.app &&
          !saw.back.unreached &&
          !saw.back.stuck,
        saw,
      };
    },
    faults: { "refused-with-no-code": { rewrite: uncoded, wait: 4_000 } },
  },
];

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

/** A server of its own, in `dir`, once it answers; and how to stop it. */
async function start(stack, name, auth) {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const dir = join(stack.dir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "config.toml"),
    [
      "[http]",
      `public_origin = "${origin}"`,
      `static_dir = "${join(stack.dir, "dist")}"`,
      "[auth]",
      ...auth,
      "[database]",
      `system = "pglite://${join(dir, "db")}"`,
      "[database.projects]",
      'placement = "shared"',
      "[storage]",
      'backend = "fs"',
      `path = "${join(dir, "attachments")}"`,
    ].join("\n"),
  );
  const child = stack.spawn(
    process.execPath,
    [
      stack.versions.serverEntry,
      "serve",
      "--config",
      join(dir, "config.toml"),
      "--port",
      String(port),
    ],
    {
      cwd: ROOT,
      env: sanitizedEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    },
    `${name} server`,
  );
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await new Promise((done) => child.once("exit", done));
  };
  for (let left = 300; left > 0; left--) {
    if (child.exitCode !== null) break;
    const up = await fetch(`${origin}/api/version`).catch(() => null);
    if (up?.ok) return { origin, port, stop };
    await sleep(100);
  }
  throw new Error(`the server did not start\n${stack.tail(child)}`);
}

/** The server on two providers; `cloud` creates no accounts. */
async function oidcSite(stack, home, cloud) {
  const provider = (idp, label) => [
    `issuer = "${idp.origin}"`,
    'client_id = "todou-smoke"',
    'client_secret = "todou-secret"',
    `label = "${label}"`,
  ];
  const { origin } = await start(stack, "oidc", [
    'mode = "oidc"',
    "cookie_secure = true",
    "[auth.oidc]",
    ...provider(home, "Home SSO"),
    "[auth.oidc.providers.cloud]",
    ...provider(cloud, "Cloud SSO"),
    "auto_create = false",
  ]);
  return { origin };
}

/**
 * The server behind a proxy, creating no accounts and admitting one group.
 * What accounts there are were made before that, in a first run of it.
 */
async function forwardSite(stack) {
  const auth = (...more) => [
    'mode = "forward"',
    "[auth.forward]",
    'user_header = "X-User"',
    'subject_header = "X-Uid"',
    'groups_header = "X-Groups"',
    ...more,
  ];
  let server = await start(stack, "forward", auth());
  const alice = person("alice");
  const admin = async (method, path, body, who = alice) => {
    const res = await fetch(`${server.origin}/api${path}`, {
      method,
      headers: { ...who, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  };
  await admin("GET", "/me");
  await admin("POST", "/projects", { slug: "homelab", name: "homelab" });
  for (let n = 1; n <= SPARES; n++) {
    const login = `spare-${n}`;
    await admin("GET", "/me", undefined, person(login));
    await admin("POST", "/projects/homelab/members", { login, role: "writer" });
  }
  await server.stop();
  server = await start(
    stack,
    "forward",
    auth("auto_create = false", 'allowed_groups = ["ops"]'),
  );

  const proxies = [];
  /**
   * `fail` answers in the server's place, for the API alone; `rewrite`
   * changes what the server answered there.
   */
  const proxy = async (who, { fail, rewrite } = {}) => {
    const front = createHttpServer((req, res) => {
      const api = req.url.startsWith("/api/");
      if (api && fail) return fail(res);
      const headers = { ...req.headers, ...who };
      if (api) delete headers["accept-encoding"];
      const up = request(
        { port: server.port, path: req.url, method: req.method, headers },
        (from) => {
          if (!api || !rewrite || req.url.startsWith("/api/events")) {
            res.writeHead(from.statusCode, from.headers);
            return from.pipe(res);
          }
          const { "content-length": _, ...kept } = from.headers;
          let text = "";
          from.setEncoding("utf8").on("data", (chunk) => {
            text += chunk;
          });
          from.on("end", () => {
            res.writeHead(from.statusCode, kept);
            res.end(rewrite(text));
          });
        },
      );
      up.on("error", () => res.destroy());
      res.on("close", () => up.destroy());
      req.pipe(up);
    });
    await new Promise((done) => front.listen(0, "127.0.0.1", done));
    proxies.push(front);
    return { origin: `http://localhost:${front.address().port}` };
  };
  return {
    origin: server.origin,
    site: {
      spares: 0,
      admin,
      proxy,
      give: (login, subject) =>
        admin("PUT", `/admin/users/${login}/identities/forward`, { subject }),
    },
    close: () => {
      for (const front of proxies) {
        front.closeAllConnections();
        front.close();
      }
    },
  };
}

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/sign-in-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  let close = () => {};
  const [home, cloud] = await Promise.all([
    startStubIssuer("todou-smoke"),
    startStubIssuer("todou-smoke"),
  ]);
  home.idTokenClaims = { preferred_username: "alice" };
  cloud.idTokenClaims = { preferred_username: "newcomer" };
  cloud.subject = SUBJECT;
  try {
    stack = await createBuiltStack({
      root: ROOT,
      prefix: "sign-in-smoke-",
      keep: args.keep,
      deployments: {},
    });
    const sites = Object.fromEntries(
      await Promise.all([
        oidcSite(stack, home, cloud).then((site) => ["oidc", site]),
        forwardSite(stack).then((site) => ["forward", site]),
      ]),
    );
    close = sites.forward.close;
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    try {
      const run = async (test) => {
        for (const [fault, how] of [
          [undefined, {}],
          ...Object.entries(test.faults),
        ]) {
          const context = await browser.newContext();
          const visitors = [];
          let result;
          try {
            // An invite's fault is in the browser of whoever is invited, and
            // `own` is one in the browser of whoever sends it.
            const own = test.name.includes("invite") ? how.own : how.script;
            const page = await context.newPage({
              viewport: VIEWPORT,
              scripts: own === undefined ? [] : [own],
            });
            const visit = async ({ script }) => {
              const other = await browser.newContext();
              visitors.push(other);
              return other.newPage({
                viewport: VIEWPORT,
                scripts: script === undefined ? [] : [script],
              });
            };
            const { origin: server, site } = sites[test.on ?? "oidc"];
            result = await test.run(
              { context, page, server, site, home, visit },
              how,
            );
          } finally {
            for (const visitor of visitors) await visitor.close();
            await context.close();
          }
          const { ok, saw } = result;
          const right = ok === (fault === undefined);
          if (!right) exitCode = 1;
          console.log(
            `${right ? "ok  " : "FAIL"} ${test.name}${fault ? ` / ${fault}` : ""}: ${ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
          );
        }
      };
      // The cases share nothing; a case and its faults may.
      const waiting = [...tests];
      const lane = async () => {
        for (let test = waiting.shift(); test; test = waiting.shift()) {
          await run(test);
        }
      };
      await Promise.all(Array.from({ length: LANES }, lane));
    } finally {
      await browser.close();
    }
  } catch (error) {
    exitCode = 2;
    console.error(`sign-in-smoke: ${error.stack ?? error}`);
  } finally {
    close();
    await Promise.all([home.close(), cloud.close()]);
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`sign-in-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
