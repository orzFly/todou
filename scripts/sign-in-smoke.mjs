#!/usr/bin/env node
/**
 * What only a real browser can say about a refused sign-in (T-1051): that the
 * subject the provider gave is on the login page when the browser comes back
 * from the provider, digit for digit, and still there after a reload, in
 * another tab and on the way back from another page; that another browser
 * opening the same address is shown none; and that it is gone once somebody
 * has signed in. Between the server and the page it travels in a cookie, and
 * whether a browser keeps that cookie, and sends it, is the browser's to say.
 *
 * The web client is built, and served by the server, with an identity
 * provider of the server tests' own in front of it. The browser reaches the
 * server at `localhost`, where it takes a Secure cookie over plain http, so
 * the cookie has the name and attributes it has behind https.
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
/** What a number read out of an address would lose its last digits to. */
const SUBJECT = "104273519846120384756";
const REFUSED = "/login?error=provision_denied&provider=cloud";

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

const CASES = [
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
];

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

/** The server on two providers; `cloud` creates no accounts. */
async function serve(stack, home, cloud) {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const dir = join(stack.dir, "site");
  mkdirSync(dir);
  const provider = (idp, label) => [
    `issuer = "${idp.origin}"`,
    'client_id = "todou-smoke"',
    'client_secret = "todou-secret"',
    `label = "${label}"`,
  ];
  writeFileSync(
    join(dir, "config.toml"),
    [
      "[http]",
      `public_origin = "${origin}"`,
      `static_dir = "${join(stack.dir, "dist")}"`,
      "[auth]",
      'mode = "oidc"',
      "cookie_secure = true",
      "[auth.oidc]",
      ...provider(home, "Home SSO"),
      "[auth.oidc.providers.cloud]",
      ...provider(cloud, "Cloud SSO"),
      "auto_create = false",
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
    "oidc server",
  );
  for (let left = 300; left > 0; left--) {
    if (child.exitCode !== null) break;
    const up = await fetch(`${origin}/api/version`).catch(() => null);
    if (up?.ok) return origin;
    await sleep(100);
  }
  throw new Error(`the server did not start\n${stack.tail(child)}`);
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
    const server = await serve(stack, home, cloud);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    try {
      for (const test of tests) {
        for (const [fault, how] of [
          [undefined, {}],
          ...Object.entries(test.faults),
        ]) {
          const context = await browser.newContext();
          let result;
          try {
            const page = await context.newPage({
              viewport: VIEWPORT,
              scripts: how.script === undefined ? [] : [how.script],
            });
            result = await test.run({ context, page, server }, how);
          } finally {
            await context.close();
          }
          const { ok, saw } = result;
          const right = ok === (fault === undefined);
          if (!right) exitCode = 1;
          console.log(
            `${right ? "ok  " : "FAIL"} ${test.name}${fault ? ` / ${fault}` : ""}: ${ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
          );
        }
      }
    } finally {
      await browser.close();
    }
  } catch (error) {
    exitCode = 2;
    console.error(`sign-in-smoke: ${error.stack ?? error}`);
  } finally {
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
