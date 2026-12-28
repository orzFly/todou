#!/usr/bin/env node
/**
 * What only a real browser can say about an instance's own name and logos
 * (T-1203): that an SVG somebody made, with a script and a picture from
 * another host in it, is stored as a PNG with neither having run or been
 * asked for; that a page is the instance's from its first frame; that the
 * tab's icon goes by the system and the header's by the theme; that each way
 * of standing on Luna Desk's green block looks as its name says; and that all
 * of it goes once the logos are taken away. And about todou's own logo, which
 * an instance without one has (T-1202): that the header has it in the colours
 * of its ground, in whole pixels on a coarse screen and as it is drawn on a
 * fine one; and that the icons the page names are there to be had.
 *
 * The web client is built, and served by the server: the dev server writes no
 * branding into its page.
 *
 * Every case runs once as the page is, and once more for each of its faults,
 * which has to turn it red.
 *
 * Usage: node scripts/branding-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  LOGO,
  LOGO_20,
  LOGO_ON_DARK,
  LOGO_ON_LIGHT,
  LOGO_ON_LUNA,
} from "../projects/shared/src/logo.ts";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBuiltStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const NAME = "Riverside";
const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 1 };
const GREEN = "#1d5c3a";
const PALE = "#8fd6a8";

/** A square of one colour, with whatever else is to be smuggled in with it. */
const svg = (fill, more = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${more}<circle cx="32" cy="32" r="24" fill="${fill}"/></svg>`;

const theme = (pref) =>
  `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify(pref))});`;
const LUNA = theme({ ui: { theme: "luna-desk", mode: "light" } });

/** Everything the header's brand has said or drawn since the page began. */
const WATCH = `(() => {
  window.brandSeen = [];
  const look = () => {
    const brand = document.querySelector('header a[href="/"]');
    if (brand === null) return;
    const saw = brand.getAttribute("aria-label") + " " + (brand.querySelector("img") ? "logo" : "none");
    if (window.brandSeen.at(-1) !== saw) window.brandSeen.push(saw);
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true });
})();`;

/**
 * The sign-in page of a site with two providers. This one is `single`, which
 * signs whoever comes in; that needs no identity provider to be seeded.
 */
const TWO_PROVIDERS = `(() => {
  const real = window.fetch;
  const answer = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  window.fetch = (input, init) => {
    const url = String(input?.url ?? input);
    if (url.includes("/api/auth/mode")) return answer(200, { mode: "oidc", providers: [{ id: "one", label: "One" }, { id: "two", label: "Two" }] });
    if (url.includes("/api/batch")) return answer(404, {});
    return real(input, init);
  };
})();`;

async function until(page, fn, what, ...rest) {
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(50))
    if (await evaluate(page, fn, ...rest).catch(() => false)) return;
  throw new Error(`never saw ${what}`);
}

const headerUp = (page) =>
  until(
    page,
    () => document.querySelector('header a[href="/"]') !== null,
    "the header",
  );

/** Picks `file` for one of the logos on the settings page, and waits. */
async function pick(page, noun, file) {
  await until(
    page,
    (label) =>
      document.querySelector(`[aria-label="${label}"] input[type="file"]`) !==
      null,
    `the ${noun}'s field`,
    noun,
  );
  const { root } = await page.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await page.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: `[aria-label="${noun}"] input[type="file"]`,
  });
  await page.send("DOM.setFileInputFiles", { nodeId, files: [file] });
  // Done, or refused with a message.
  await until(
    page,
    (label) =>
      document.querySelector("[data-sonner-toast]") !== null ||
      [...document.querySelectorAll(`[aria-label="${label}"] button`)].some(
        (button) => button.textContent.startsWith(" Remove"),
      ),
    `an answer about the ${noun}`,
    noun,
  );
}

/** The colours of a few points of what is on the screen, as "r,g,b". */
async function colours(page, points) {
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  return evaluate(
    page,
    async (base64, at) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return at.map(([x, y]) =>
        [
          ...context.getImageData(Math.round(x), Math.round(y), 1, 1).data,
        ].slice(0, 3),
      );
    },
    data,
    points,
  );
}

const near = (saw, want, by = 24) =>
  saw.every((value, i) => Math.abs(value - want[i]) <= by);
const hex = (colour) =>
  [1, 3, 5].map((i) => Number.parseInt(colour.slice(i, i + 2), 16));
/** Luna Desk's green has more green in it than anything else. */
const isLunaGreen = ([r, g, b]) => g > r + 40 && g > b + 30 && r < 140;

/** The logo in the header: its box, and the colours of its middle and edge. */
async function headerLogo(page) {
  await headerUp(page);
  await sleep(500);
  const box = await evaluate(page, () => {
    const mark = document.querySelector('header a[href="/"] > span');
    const shown = [...mark.children].filter((el) => el.checkVisibility());
    const drawn = shown[0];
    if (drawn === undefined) return null;
    const { left, top, width, height } = drawn.getBoundingClientRect();
    const image = drawn.matches("img") ? drawn : drawn.querySelector("img");
    // todou's own is no picture from an address, and has its square instead.
    const src =
      image?.getAttribute("src") ??
      shown.map((svg) => svg.getAttribute("viewBox")).join();
    return { left, top, width, height, src };
  });
  if (box === null) return null;
  const { left, top, width, height } = box;
  const [middle, edge] = await colours(page, [
    [left + width / 2, top + height / 2],
    [left + 1, top + height / 2],
  ]);
  return { left, top, width, src: box.src.replace(/\?.*/, ""), middle, edge };
}

/** An instance that has neither a name nor a logo. */
const bare = async ({ call }) => {
  for (const logo of ["light", "dark", "mono"])
    await call("DELETE", `/admin/branding/${logo}`);
  await call("PATCH", "/admin/branding", { name: null });
};

const styled = (css) =>
  `addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(css)};document.head.append(s)});`;

/** `call` is the API as the admin; `asked` is what the other host was asked. */
const CASES = [
  {
    name: "an-svg-is-kept-as-a-picture",
    path: "/admin/branding",
    // Whoever is signed in sees the page with the logo gone first.
    before: ({ call }) => call("DELETE", "/admin/branding/light"),
    run: async (page, { files, server, asked }) => {
      asked.length = 0;
      await pick(page, "light logo", files.evil);
      await sleep(500);
      const response = await fetch(`${server}/api/branding/light`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const saw = {
        type: response.headers.get("content-type"),
        head: bytes.subarray(1, 4).toString("latin1"),
        side: bytes.length > 24 ? bytes.readUInt32BE(16) : 0,
        ran: await evaluate(page, () => window.ran === true),
        asked: [...asked],
        logo: await headerLogo(page),
      };
      return {
        ok:
          saw.type === "image/png" &&
          saw.head === "PNG" &&
          saw.side === 256 &&
          !saw.ran &&
          saw.asked.length === 0 &&
          near(saw.logo?.middle ?? [0, 0, 0], hex(GREEN)),
        saw,
      };
    },
    faults: {
      // The file itself, sent as if it had been drawn.
      "sent-as-it-is":
        "const make=URL.createObjectURL;let last;URL.createObjectURL=(b)=>{last=b;return make.call(URL,b)};HTMLCanvasElement.prototype.toBlob=function(done){done(new Blob([last],{type:'image/png'}))};",
      // The file, put into the page to be drawn there.
      "drawn-in-the-page":
        "const make=URL.createObjectURL;URL.createObjectURL=(b)=>{b.text().then((t)=>{const d=document.createElement('div');d.innerHTML=t;document.body.append(d)});return make.call(URL,b)};",
    },
  },
  {
    name: "a-page-is-the-instances-from-the-start",
    path: "/admin/projects",
    scripts: [WATCH],
    run: async (page) => {
      await headerUp(page);
      await sleep(1000);
      const saw = await evaluate(page, () => ({
        seen: window.brandSeen,
        title: document.title,
      }));
      return {
        ok:
          saw.seen.length === 1 &&
          saw.seen[0] === `${NAME} logo` &&
          saw.title === "Projects · Administration · Riverside",
        saw,
      };
    },
    faults: {
      "nothing-in-the-page":
        "new MutationObserver(()=>document.querySelector('meta[name=branding]')?.remove()).observe(document,{childList:true,subtree:true});",
    },
  },
  {
    name: "the-sign-in-page-has-both",
    path: "/login?logged_out=true",
    signedOut: true,
    scripts: [TWO_PROVIDERS],
    run: async (page) => {
      await until(
        page,
        () => document.querySelector("h1") !== null,
        "the sign-in page",
      );
      const saw = await evaluate(page, () => ({
        heading: document.querySelector("h1").textContent,
        logo:
          document.querySelector("main img, #root img")?.naturalWidth ?? null,
        name: [...document.querySelectorAll("[aria-hidden] span")].some(
          (el) => el.textContent === "Riverside" && el.checkVisibility(),
        ),
      }));
      return {
        ok:
          saw.heading === "Sign in to Riverside" &&
          saw.logo === 256 &&
          saw.name,
        saw,
      };
    },
    faults: {
      "nothing-in-the-page":
        "new MutationObserver(()=>document.querySelector('meta[name=branding]')?.remove()).observe(document,{childList:true,subtree:true});",
    },
  },
  ...[
    ["light", "dark"],
    ["dark", "light"],
  ].map(([system, mode]) => ({
    // Crosswise, so that neither can pass for the other.
    name: `the-tab-goes-by-a-${system}-system-and-the-header-by-a-${mode}-theme`,
    path: "/admin/projects",
    system,
    scripts: [theme({ ui: { theme: "default", mode } })],
    run: async (page) => {
      const logo = await headerLogo(page);
      const icons = await evaluate(page, () =>
        [...document.querySelectorAll('link[rel="icon"]')].map((icon) =>
          icon.getAttribute("href").replace(/\?.*/, ""),
        ),
      );
      const saw = { header: logo?.src, icons };
      return {
        ok:
          saw.header === `/api/branding/${mode}` &&
          icons.length === 1 &&
          icons[0] === `/api/branding/${system}`,
        saw,
      };
    },
    faults: {
      "the-other-system":
        'const real=matchMedia;window.matchMedia=(q)=>{const list=real(q);return q.includes("prefers-color-scheme")?new Proxy(list,{get:(of,key)=>key==="matches"?!of.matches:typeof of[key]==="function"?of[key].bind(of):of[key]}):list};',
    },
  })),
  ...[
    [
      "light",
      (logo) => near(logo.middle, hex(GREEN)) && isLunaGreen(logo.edge),
    ],
    [
      "light-on-white",
      (logo) =>
        near(logo.middle, hex(GREEN)) &&
        near(logo.edge, [255, 255, 255]) &&
        logo.width === 24,
    ],
    ["dark", (logo) => near(logo.middle, hex(PALE)) && isLunaGreen(logo.edge)],
    [
      "mono",
      (logo) => near(logo.middle, [255, 255, 255]) && isLunaGreen(logo.edge),
    ],
  ].map(([luna, right]) => ({
    name: `on-luna-desk-${luna}`,
    path: "/admin/projects",
    scripts: [LUNA],
    before: ({ call }) => call("PATCH", "/admin/branding", { luna }),
    run: async (page) => {
      await until(
        page,
        () => document.documentElement.dataset.skin === "luna-desk",
        "Luna Desk",
      );
      const saw = await headerLogo(page);
      return { ok: saw !== null && right(saw), saw };
    },
    faults: {
      "no-shape-and-no-ground":
        "addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='header a[href=\"/\"] > span > *{mask:none!important;background:red!important;object-position:99px}';document.head.append(s)});",
    },
  })),
  {
    name: "the-ways-stand-apart-under-a-long-name",
    path: "/admin/branding",
    before: ({ call }) =>
      call("PATCH", "/admin/branding", {
        name: "Northern Field Office ".repeat(2).slice(0, 40),
      }),
    after: ({ call }) => call("PATCH", "/admin/branding", { name: NAME }),
    run: async (page) => {
      await until(
        page,
        () =>
          document
            .querySelector('form [role="radiogroup"]')
            ?.querySelectorAll('[role="radio"]').length === 4,
        "the four ways",
      );
      await sleep(300);
      const saw = await evaluate(page, () =>
        [
          ...document
            .querySelector('form [role="radiogroup"]')
            .querySelectorAll('[role="radio"]'),
        ].map((radio) => {
          const { left, right, top } =
            radio.parentElement.previousElementSibling.getBoundingClientRect();
          return [left, right, top].map(Math.round);
        }),
      );
      return {
        ok: saw.every(([left, , top], i) =>
          saw.every(
            ([, right, beside], j) => i <= j || beside !== top || right < left,
          ),
        ),
        saw,
      };
    },
    faults: {
      "the-name-in-full":
        "addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='form label > span{max-width:none!important}';document.head.append(s)});",
    },
  },
  ...[
    [
      "light",
      LOGO_ON_LIGHT,
      theme({ ui: { theme: "default", mode: "light" } }),
    ],
    ["dark", LOGO_ON_DARK, theme({ ui: { theme: "default", mode: "dark" } })],
    ["luna-desk", LOGO_ON_LUNA, LUNA],
  ].map(([ground, inks, look]) => ({
    name: `todous-own-on-${ground}`,
    path: "/admin/projects",
    scripts: [look],
    before: bare,
    after: ({ seed }) => seed(),
    run: async (page) => {
      if (ground === "luna-desk") {
        await until(
          page,
          () => document.documentElement.dataset.skin === "luna-desk",
          "Luna Desk",
        );
      }
      const { left, top, width, src } = await headerLogo(page);
      // One pixel in the middle of each, which only whole pixels fill.
      const at = {
        skin: [4, 11],
        board: [13, 13],
        tick: [9, 12],
        line: [12, 15],
      };
      const drawn = await colours(
        page,
        Object.values(at).map(([x, y]) => [left + x, top + y]),
      );
      await page.send("Emulation.setDeviceMetricsOverride", {
        ...VIEWPORT,
        deviceScaleFactor: 2,
        mobile: false,
      });
      // A media query is asked again in the next frame, and a page nobody looks
      // at has none until its picture is taken.
      await colours(page, []);
      const fine = await headerLogo(page);
      const saw = { width, src, drawn, fine: fine.src, fineWidth: fine.width };
      return {
        ok:
          width === 20 &&
          src === `0 0 ${LOGO_20.size} ${LOGO_20.size}` &&
          Object.keys(at).every((ink, i) =>
            near(drawn[i], hex(inks[ink]), 2),
          ) &&
          fine.width === 20 &&
          fine.src === `0 0 ${LOGO.size} ${LOGO.size}`,
        saw,
      };
    },
    faults: {
      "off-the-pixels": styled(
        'header a[href="/"] > span > svg{translate:.5px .5px}',
      ),
      "both-at-once": styled(
        'header a[href="/"] > span > svg{display:block!important}',
      ),
      "one-colour": styled('header a[href="/"] path{fill:red}'),
    },
  })),
  ...[
    ["light", LOGO_ON_LIGHT],
    ["dark", LOGO_ON_DARK],
  ].map(([system, inks]) => ({
    name: `todous-own-icons-in-a-${system}-system`,
    path: "/admin/projects",
    system,
    before: bare,
    after: ({ seed }) => seed(),
    run: async (page) => {
      await headerUp(page);
      const saw = await evaluate(page, async () => {
        const icons = [];
        for (const link of document.querySelectorAll(
          'link[rel="icon"], link[rel="apple-touch-icon"]',
        )) {
          const type = (await fetch(link.href)).headers.get("content-type");
          const image = new Image();
          image.src = link.href;
          const drawn = await image.decode().then(
            () => true,
            () => false,
          );
          const canvas = new OffscreenCanvas(64, 64);
          const context = canvas.getContext("2d");
          if (drawn) context.drawImage(image, 0, 0, 64, 64);
          icons.push({
            rel: link.rel,
            type,
            drawn,
            // The potato's cheek, clear of all it holds.
            skin: [...context.getImageData(12, 40, 1, 1).data],
          });
        }
        return { title: document.title, icons };
      });
      const svgs = saw.icons.filter(({ type }) =>
        type.startsWith("image/svg+xml"),
      );
      return {
        ok:
          saw.title === "Projects · Administration · todou" &&
          saw.icons.length === 4 &&
          saw.icons.every(({ drawn }) => drawn) &&
          svgs.length === 2 &&
          svgs.every(({ skin }) => near(skin.slice(0, 3), hex(inks.skin), 4)),
        saw,
      };
    },
    faults: {
      "not-there":
        "new MutationObserver(()=>document.querySelector('link[rel=icon]')?.setAttribute('href','/gone.png')).observe(document,{childList:true,subtree:true});",
      "the-same-in-both": `new MutationObserver(()=>{for(const i of document.querySelectorAll('link[type="image/svg+xml"]'))i.setAttribute('href','data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M0 0h64v64H0z" fill="#888"/></svg>'))}).observe(document,{childList:true,subtree:true});`,
    },
  })),
  {
    name: "todous-own-again-once-they-are-gone",
    path: "/admin/branding",
    after: ({ seed }) => seed(),
    run: async (page, { server }) => {
      for (const noun of ["light logo", "dark logo", "single-color logo"]) {
        await until(
          page,
          (label) => {
            const button = [
              ...document.querySelectorAll(`[aria-label="${label}"] button`),
            ].find((one) => one.textContent.startsWith(" Remove"));
            button?.click();
            return button !== undefined;
          },
          `Remove… for the ${noun}`,
          noun,
        );
        await until(
          page,
          () => {
            const button = [
              ...document.querySelectorAll('[role="dialog"] button'),
            ].find((one) => one.textContent === "Remove");
            button?.click();
            return button !== undefined;
          },
          "the question",
        );
        await until(
          page,
          () => document.querySelector('[role="dialog"]') === null,
          "the question gone",
        );
        await sleep(200);
      }
      const html = await (await fetch(server)).text();
      const saw = {
        logo: await headerLogo(page),
        icon: await evaluate(page, () =>
          [...document.querySelectorAll('link[rel="icon"]')].some((icon) =>
            icon.getAttribute("href").startsWith("/api/branding/"),
          ),
        ),
        html: html.includes("/api/branding/"),
        left: await Promise.all(
          ["light", "dark", "mono", "touch"].map(
            async (image) =>
              (await fetch(`${server}/api/branding/${image}`)).status,
          ),
        ),
      };
      const own = saw.logo?.src.startsWith("/api/branding/") !== true;
      return {
        ok:
          own &&
          !saw.icon &&
          !saw.html &&
          saw.left.every((status) => status === 404),
        saw,
      };
    },
    faults: {
      "the-dark-one-stays":
        "const real=fetch;window.fetch=(u,o)=>o?.method==='DELETE'&&String(u).endsWith('/dark')?real('/api/admin/branding'):real(u,o);",
    },
  },
];

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/branding-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  const asked = [];
  const other = createServer((request, response) => {
    asked.push(request.url);
    response.end();
  });
  try {
    await new Promise((done) => other.listen(0, "127.0.0.1", done));
    stack = await createBuiltStack({
      root: ROOT,
      prefix: "branding-smoke-",
      keep: args.keep,
      deployments: { site: () => ({}) },
    });
    const server = `http://127.0.0.1:${stack.ports.site}`;
    const host = `http://127.0.0.1:${other.address().port}`;
    const files = Object.fromEntries(
      Object.entries({
        evil: svg(
          GREEN,
          `<script>window.ran=true;top.ran=true;fetch("${host}/script")</script><image href="${host}/picture.png" width="4" height="4"/>`,
        ),
        light: svg(GREEN),
        dark: svg(PALE),
        mono: svg("#123456"),
      }).map(([name, text]) => {
        const file = join(stack.dir, `${name}.svg`);
        writeFileSync(file, text);
        return [name, file];
      }),
    );
    const login = await fetch(`${server}/api/auth/login`, { method: "POST" });
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const call = async (method, path, body) => {
      const response = await fetch(`${server}/api${path}`, {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error(`${method} ${path}: ${await response.text()}`);
      }
      return response.json();
    };
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    try {
      const open = async (
        { path, system = "light", scripts, signedOut },
        more,
      ) => {
        const context = await browser.newContext();
        const page = await context.newPage({
          viewport: VIEWPORT,
          ...(signedOut
            ? {}
            : {
                cookie: {
                  name: cookie.split("=")[0],
                  value: cookie.slice(cookie.indexOf("=") + 1),
                  url: server,
                },
              }),
          scripts: [...more, ...(scripts ?? [])],
        });
        await page.send("Emulation.setFocusEmulationEnabled", {
          enabled: true,
        });
        await page.send("Emulation.setEmulatedMedia", {
          features: [
            { name: "prefers-color-scheme", value: system },
            { name: "prefers-reduced-motion", value: "reduce" },
          ],
        });
        await page.navigate(`${server}${path}`);
        return { context, page };
      };
      /** The name and the three logos, each drawn by the page itself. */
      const seed = async () => {
        await call("PATCH", "/admin/branding", {
          name: NAME,
          luna: "light-on-white",
        });
        const { context, page } = await open({ path: "/admin/branding" }, []);
        try {
          await pick(page, "light logo", files.light);
          await pick(page, "dark logo", files.dark);
          await pick(page, "single-color logo", files.mono);
        } finally {
          await context.close();
        }
      };
      await seed();
      const world = { files, server, asked, call, seed };
      for (const test of tests) {
        for (const [fault, script] of [
          [undefined, undefined],
          ...Object.entries(test.faults),
        ]) {
          await test.before?.(world);
          const { context, page } = await open(
            test,
            script === undefined ? [] : [script],
          );
          let result;
          try {
            result = await test.run(page, world);
          } finally {
            await context.close();
          }
          await test.after?.(world);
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
    console.error(`branding-smoke: ${error.stack ?? error}`);
  } finally {
    other.close();
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`branding-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
