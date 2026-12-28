#!/usr/bin/env node
/**
 * What only a real browser can say about the opening screen (T-1216): that it
 * keeps out of the way for a second and then comes up; that it goes on moving
 * while the page's own thread is busy, as it is for most of the wait on a
 * phone; that it is the drawing, and still, for a reader who asked for less
 * motion; that it stands on a dark page and under forced colours in what can
 * be seen there; that it does not wait for the app's stylesheets, which the app
 * does (T-1240); that it goes in the frame the app comes; and that an instance
 * admin's other two choices are what the page opens with.
 *
 * The web client is built, and served by the server, which cuts the page. Its
 * scripts, and in one case its stylesheets, are held back for as long as a case
 * wants the opening screen.
 *
 * Every case runs once as the page is, and once more for each of its faults,
 * which has to turn it red.
 *
 * Usage: node scripts/opening-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { deflateSync } from "node:zlib";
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

/** With the runner's frame, 85 px square, on whole pixels in the middle. */
const VIEWPORT = { width: 801, height: 610, deviceScaleFactor: 1 };
/** The drawing, cut as `ticking` in `vite/runner.ts` cuts its frames. */
const DRAWING = readFileSync(
  join(ROOT, "projects/web/src/assets/potato-runner.svg"),
  "utf8",
).replace('viewBox="0 0 64 64"', 'viewBox="-2 -4 68 68"');

/** A stylesheet put into the page before any of its own. */
const css = (text) =>
  `new MutationObserver((_, watch)=>{if(!document.head)return;watch.disconnect();const s=document.createElement("style");s.textContent=${JSON.stringify(text)};document.head.append(s)}).observe(document,{childList:true,subtree:true});`;
/** Which of the two the page draws. */
const TICKING = "Math.random=()=>0.9;";
const TOSSING = "Math.random=()=>0.1;";

const until = async (page, fn, what, ...rest) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(30))
    if (await evaluate(page, fn, ...rest).catch(() => false)) return;
  throw new Error(`never saw ${what}`);
};
/** Once the wait and the fade are over, by the animation's own clock. */
const up = (page) =>
  until(
    page,
    () => {
      const it = document.querySelector(".opening");
      const [fade] = it?.getAnimations() ?? [];
      return fade !== undefined && fade.playState === "finished";
    },
    "the opening screen",
  );

/** How many different pictures the browser put out while `during` ran. */
async function pictures(page, during) {
  const seen = new Set();
  await page.send("Page.bringToFront");
  const off = page.on("Page.screencastFrame", ({ data, sessionId }) => {
    seen.add(createHash("md5").update(data).digest("hex"));
    page.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await page.send("Page.startScreencast", { format: "png" });
  // The first one is what stood there already.
  await sleep(250);
  seen.clear();
  await during();
  const count = seen.size;
  await page.send("Page.stopScreencast");
  off();
  return count;
}

/** Holds the page's thread, as reading the scripts does. */
const busy = (page) =>
  page.send("Runtime.evaluate", {
    expression: "for(const end=performance.now()+1200;performance.now()<end;);",
  });

/**
 * How much of the square the runner stands in differs from `svg` drawn there
 * by the same browser, in pixels that are plainly another colour.
 */
async function differsFrom(page, svg) {
  const box = await evaluate(page, () => {
    const shown = [...document.querySelectorAll(".opening > div")].find(
      (el) => getComputedStyle(el).display !== "none",
    );
    const { left, top, width, height } = shown.getBoundingClientRect();
    return { left, top, width, height };
  });
  const shot = async () =>
    (await page.send("Page.captureScreenshot", { format: "png" })).data;
  const mine = await shot();
  await evaluate(
    page,
    (markup, { left, top, width, height }) => {
      const image = new Image(width, height);
      image.src = `data:image/svg+xml,${encodeURIComponent(markup)}`;
      image.id = "drawing";
      image.style = `position:fixed;left:${left}px;top:${top}px;max-width:none`;
      document.querySelector(".opening").style.visibility = "hidden";
      document.body.append(image);
      return image.decode();
    },
    svg,
    box,
  );
  const its = await shot();
  return evaluate(
    page,
    async (a, b) => {
      const read = async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const [p, q] = [await read(a), await read(b)];
      let differ = 0;
      let drawn = 0;
      for (let i = 0; i < p.length; i += 4) {
        const off = (one, other) =>
          Math.max(...[0, 1, 2].map((k) => Math.abs(one[k] - other[k])));
        const at = (of) => [of[i], of[i + 1], of[i + 2]];
        if (off(at(p), at(q)) > 60) differ++;
        if (off(at(q), [q[0], q[1], q[2]]) > 60) drawn++;
      }
      return { differ, drawn };
    },
    mine,
    its,
  );
}

/**
 * How much of the screen is each of `colours`, in pixels. Read off the screen,
 * since what a `use` draws answers to no `getComputedStyle`.
 */
async function painted(page, colours) {
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  return evaluate(
    page,
    async (base64, wanted) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      return Object.fromEntries(
        Object.entries(wanted).map(([name, colour]) => {
          let count = 0;
          for (let i = 0; i < data.length; i += 4)
            if (colour.every((value, k) => Math.abs(data[i + k] - value) < 6))
              count++;
          return [name, count];
        }),
      );
    },
    data,
    colours,
  );
}

/** A PNG of one colour, `side` square. */
function png(side, [r, g, b]) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    let sum = 0xffffffff;
    for (const byte of body) {
      sum ^= byte;
      for (let i = 0; i < 8; i++)
        sum = (sum >>> 1) ^ (sum & 1 ? 0xedb88320 : 0);
    }
    const end = Buffer.alloc(4);
    end.writeUInt32BE((sum ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, body, end]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2], 8);
  const line = Buffer.concat([
    Buffer.alloc(1),
    ...Array(side).fill(Buffer.from([r, g, b])),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(Array(side).fill(line)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const DARK_PAINT = `localStorage.setItem("todou-theme-paint",JSON.stringify({ui:{theme:"default",dark:"--orz-background: rgb(20, 20, 24);"}}));`;
const sees = (page) =>
  evaluate(page, () => {
    const it = document.querySelector(".opening");
    const logo = it?.querySelector("i");
    return {
      opening: it !== null,
      runner: it?.querySelector("svg") != null,
      logo: logo
        ? getComputedStyle(logo).backgroundImage.replace(
            /.*branding\/|\?.*/g,
            "",
          )
        : null,
    };
  });

/**
 * `release` lets the scripts through, or what it is given; `call` is the API as
 * the admin. A fault is a script put into the page, or `edit` for the page as
 * the server sends it.
 */
const CASES = [
  {
    name: "waits-a-second-and-then-comes-up",
    scripts: [TICKING],
    run: async (page) => {
      const saw = await evaluate(page, async () => {
        const fadeOf = () =>
          document.querySelector(".opening")?.getAnimations()[0];
        for (const end = performance.now() + 3000; performance.now() < end; ) {
          if (fadeOf()?.currentTime > 0) break;
          await new Promise(requestAnimationFrame);
        }
        const fade = fadeOf();
        if (fade === undefined) return { before: null, after: null };
        const it = document.querySelector(".opening");
        const samples = [];
        for (const end = performance.now() + 1500; performance.now() < end; ) {
          await new Promise(requestAnimationFrame);
          samples.push([
            fade.currentTime,
            Number(getComputedStyle(it).opacity),
          ]);
        }
        const at = (from, to) =>
          samples.filter(([t]) => t >= from && t < to).map(([, o]) => o);
        return {
          before: Math.max(...at(0, 980)),
          // It stops at the end of the fade.
          after: Math.min(...at(1150, 1e9)),
        };
      });
      return { ok: saw.before === 0 && saw.after === 1, saw };
    },
    faults: {
      "at-once": css(".opening{animation-delay:0s!important}"),
      "never-up": css(".opening{animation:none!important}"),
    },
  },
  ...[
    ["ticks", TICKING, "tick"],
    ["tosses", TOSSING, "toss"],
  ].map(([does, script, which]) => ({
    name: `${does}-while-the-page-is-busy`,
    scripts: [script],
    run: async (page) => {
      await up(page);
      const shown = await evaluate(page, () =>
        [...document.querySelectorAll(".opening > div")]
          .filter((el) => getComputedStyle(el).display !== "none")
          .map((el) => el.className),
      );
      const count = await pictures(page, () => busy(page));
      const saw = { shown, pictures: count };
      return { ok: shown.join() === which && count >= 15, saw };
    },
    faults: {
      // The same frames, turned by a script.
      "turned-by-the-page": `${css(".opening svg{animation:none!important}")}let n=0;setInterval(()=>{for(const s of document.querySelectorAll(".opening svg"))s.style.transform="translate("+-(n%5)*14+"%,0)";n++},33);`,
      "the-other-one": css(
        ".opening .tick{display:block!important}.opening .toss{display:block!important}",
      ),
    },
  })),
  {
    name: "stands-still-as-the-drawing-when-asked",
    media: [{ name: "prefers-reduced-motion", value: "reduce" }],
    scripts: [TICKING],
    run: async (page) => {
      await up(page);
      const count = await pictures(page, () => sleep(1000));
      const saw = { pictures: count, ...(await differsFrom(page, DRAWING)) };
      return {
        ok: count === 0 && saw.drawn > 1500 && saw.differ < saw.drawn / 100,
        saw,
      };
    },
    faults: {
      "runs-anyway": css(
        ".opening .tick svg{animation:tick 1.6s step-end infinite!important}",
      ),
      // Stopped in the middle of a step.
      "another-frame": css(
        ".opening .tick svg{transform:translate(-42.857%,0)!important}",
      ),
    },
  },
  {
    name: "can-be-seen-on-a-dark-page",
    scripts: [TICKING, DARK_PAINT],
    run: async (page) => {
      await up(page);
      const saw = await painted(page, {
        ground: [20, 20, 24],
        potato: [255, 172, 73],
        sheet: [246, 238, 220],
      });
      return {
        ok: saw.ground > 400_000 && saw.potato > 800 && saw.sheet > 600,
        saw,
      };
    },
    faults: {
      "in-the-light-colours": `document.addEventListener("readystatechange",()=>document.documentElement.classList.remove("dark"));`,
    },
  },
  {
    name: "can-be-seen-under-forced-colours",
    media: [
      { name: "forced-colors", value: "active" },
      { name: "prefers-color-scheme", value: "dark" },
    ],
    scripts: [TICKING],
    run: async (page) => {
      await up(page);
      // The system's are white on black here, and the page's own ground black.
      const saw = await painted(page, {
        ground: [0, 0, 0],
        potato: [198, 109, 26],
        sheet: [255, 255, 255],
      });
      return {
        ok: saw.ground > 400_000 && saw.potato > 800 && saw.sheet > 600,
        saw,
      };
    },
    faults: {
      "in-its-own-colours": css(
        ".b{fill:#24292F!important}.c{stroke:#FFF9E9!important}",
      ),
    },
  },
  {
    name: "comes-up-before-the-stylesheets-and-the-app-after",
    hold: /\.(?:js|css)$/,
    scripts: [TICKING],
    run: async (page, { release }) => {
      // A page the browser will not paint gives no picture either.
      const looks = () =>
        Promise.race([
          painted(page, { potato: [198, 109, 26], sheet: [36, 41, 47] }).catch(
            () => null,
          ),
          sleep(3000),
        ]);
      const app = () =>
        evaluate(
          page,
          () => document.getElementById("root").childElementCount > 0,
        );
      // Not `up`, which waits for as long as it takes.
      await until(
        page,
        () => document.querySelector(".opening") !== null,
        "the page",
      );
      await sleep(1800);
      const without = await looks();
      await release(/\.js$/);
      await sleep(1500);
      const early = await app();
      await release();
      await until(
        page,
        () => document.querySelector("#root header") !== null,
        "the app",
      );
      const saw = {
        without,
        early,
        header: await evaluate(
          page,
          () =>
            getComputedStyle(document.querySelector("#root header")).position,
        ),
        off: await evaluate(
          page,
          () => document.querySelectorAll('link[media="not all"]').length,
        ),
        // A sheet that came and is not on yet is no different from none.
        sheets: await evaluate(
          page,
          () => document.querySelectorAll("link[data-sheet]").length,
        ),
      };
      return {
        ok:
          without?.potato > 800 &&
          without.sheet > 600 &&
          !early &&
          saw.header === "sticky" &&
          saw.off === 0 &&
          saw.sheets > 5,
        saw,
      };
    },
    faults: {
      "in-the-way-of-it": {
        edit: (html) => html.replaceAll(' media="not all"', ""),
      },
      "not-waited-for":
        'new MutationObserver(()=>{for(const l of document.querySelectorAll(\'link[data-sheet=""]\'))l.dataset.sheet="load"}).observe(document,{childList:true,subtree:true});',
    },
  },
  {
    // What another browser may do, and no page of ours can be stuck for.
    name: "the-app-comes-though-no-stylesheet-says-it-is-here",
    scripts: [
      TICKING,
      'for(const on of["load","error"])document.addEventListener(on,(e)=>{if(e.target.localName==="link")e.stopImmediatePropagation()},true);',
    ],
    run: async (page, { release }) => {
      await up(page);
      await release();
      await until(
        page,
        () => document.querySelector("#root header") !== null,
        "the app",
      ).catch(() => {});
      const saw = await evaluate(page, () => ({
        app: document.querySelector("#root header") !== null,
        off: document.querySelectorAll('link[media="not all"]').length,
        told: document.querySelectorAll('link[data-sheet]:not([data-sheet=""])')
          .length,
      }));
      return { ok: saw.app && saw.off === 0 && saw.told === 0, saw };
    },
    faults: {
      "nor-the-window":
        'addEventListener("load",(e)=>e.stopImmediatePropagation(),true);Object.defineProperty(document,"readyState",{get:()=>"interactive"});',
    },
  },
  {
    name: "goes-in-the-frame-the-app-comes",
    scripts: [
      TICKING,
      `window.frames=[];requestAnimationFrame(function look(){const root=document.getElementById("root");if(root)window.frames.push((document.querySelector(".opening")?"opening ":"")+(root.childElementCount>0?"app":""));requestAnimationFrame(look)});`,
    ],
    run: async (page, { release }) => {
      await up(page);
      await release();
      await until(
        page,
        () => document.querySelector("#root header") !== null,
        "the app",
      );
      await sleep(200);
      const saw = await evaluate(page, () => ({
        // Each state once, with how many frames it was there for.
        frames: window.frames.reduce((runs, now) => {
          if (runs.at(-1)?.[0] === now) runs.at(-1)[1]++;
          else runs.push([now, 1]);
          return runs;
        }, []),
        styles: document.querySelectorAll("body style").length,
      }));
      return {
        ok:
          saw.frames.map(([state]) => state).join() === "opening ,app" &&
          saw.styles === 0,
        saw,
      };
    },
    faults: {
      "left-standing": `addEventListener("load",()=>{const it=document.createElement("div");it.className="opening";document.body.append(it)});`,
      // Inside `#root`, which React empties a while before the app comes.
      "gone-with-the-first-commit":
        'document.addEventListener("readystatechange",()=>document.getElementById("root").append(document.querySelector(".opening")),{once:true});',
    },
  },
  {
    name: "nothing-where-the-admin-says-so",
    before: ({ call }) => call("PATCH", "/admin/branding", { opening: "none" }),
    run: async (page) => {
      await until(
        page,
        () => document.readyState === "interactive",
        "the end of the page",
      );
      const saw = await sees(page);
      return { ok: !saw.opening, saw };
    },
    faults: {
      "the-potato": `new MutationObserver((_, watch)=>{const root=document.getElementById("root");if(!root)return;watch.disconnect();root.innerHTML='<div class="opening"></div>'}).observe(document,{childList:true,subtree:true});`,
    },
  },
  ...[
    ["light", []],
    ["dark", [DARK_PAINT]],
  ].map(([ground, scripts]) => ({
    name: `the-instances-logo-on-a-${ground}-page`,
    scripts,
    before: ({ call }) => call("PATCH", "/admin/branding", { opening: "logo" }),
    run: async (page) => {
      await up(page);
      // Once more behind it, for the picture to be in.
      await until(
        page,
        (which) =>
          performance
            .getEntriesByType("resource")
            .some(({ name, initiatorType, responseEnd }) => {
              const logo = name.includes(`/api/branding/${which}?`);
              return logo && initiatorType === "css" && responseEnd > 0;
            }),
        "the logo",
        ground,
      ).catch(() => {});
      const saw = {
        ...(await sees(page)),
        asked: await evaluate(page, () =>
          performance
            .getEntriesByType("resource")
            .filter(({ initiatorType }) => initiatorType === "css")
            .flatMap(({ name }) => /branding\/(\w+)/.exec(name)?.[1] ?? []),
        ),
      };
      return {
        ok: saw.logo === ground && !saw.runner && saw.asked.join() === ground,
        saw,
      };
    },
    faults: {
      "the-other-grounds": css(
        `.opening i{background-image:var(--${ground === "light" ? "dark" : "light"})!important}`,
      ),
    },
  })),
];

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/opening-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBuiltStack({
      root: ROOT,
      prefix: "opening-smoke-",
      keep: args.keep,
      deployments: { site: () => ({}) },
    });
    const server = `http://127.0.0.1:${stack.ports.site}`;
    const login = await fetch(`${server}/api/auth/login`, { method: "POST" });
    const cookie = login.headers.get("set-cookie").split(";", 1)[0];
    const call = async (method, path, body) => {
      const response = await fetch(`${server}/api${path}`, {
        method,
        headers: {
          cookie,
          ...(body instanceof FormData
            ? {}
            : { "content-type": "application/json" }),
        },
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error(`${method} ${path}: ${await response.text()}`);
      }
      return response.json();
    };
    for (const [logo, colour] of [
      ["light", [29, 92, 58]],
      ["dark", [143, 214, 168]],
    ]) {
      const form = new FormData();
      for (const [part, side] of [
        ["image", 256],
        ["touch", 180],
      ]) {
        form.set(part, new File([png(side, colour)], `${part}.png`));
      }
      await call("PUT", `/admin/branding/${logo}`, form);
    }
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    try {
      for (const test of tests) {
        for (const [fault, script] of [
          [undefined, undefined],
          ...Object.entries(test.faults),
        ]) {
          await call("PATCH", "/admin/branding", { opening: "potato" });
          await test.before?.({ call });
          const context = await browser.newContext();
          try {
            const page = await context.newPage({
              viewport: VIEWPORT,
              cookie: { ...cookieOf(cookie), url: server },
              scripts: [
                ...(test.scripts ?? []),
                ...(typeof script === "string" ? [script] : []),
              ],
            });
            await page.send("Emulation.setEmulatedMedia", {
              features: test.media ?? [],
            });
            // They are asked for and not answered, as on a slow line.
            let held = test.hold ?? /\.js$/;
            const waiting = [];
            page.on("Fetch.requestPaused", async (event) => {
              const { requestId, request } = event;
              if (event.responseStatusCode !== undefined) {
                const { body, base64Encoded } = await page.send(
                  "Fetch.getResponseBody",
                  { requestId },
                );
                await page.send("Fetch.fulfillRequest", {
                  requestId,
                  responseCode: 200,
                  responseHeaders: event.responseHeaders.filter(
                    ({ name }) => !/^content-length$/i.test(name),
                  ),
                  body: Buffer.from(
                    script.edit(
                      Buffer.from(
                        body,
                        base64Encoded ? "base64" : "utf8",
                      ).toString(),
                    ),
                  ).toString("base64"),
                });
              } else if (held?.test(new URL(request.url).pathname))
                waiting.push(event);
              else go(event);
            });
            const go = ({ requestId }) =>
              page.send("Fetch.continueRequest", { requestId }).catch(() => {});
            /** Lets go of what `only` matches, and of it alone. */
            const release = async (only = /./) => {
              const free = ({ request }) =>
                only.test(new URL(request.url).pathname);
              held = only.source === "." ? null : /\.css$/;
              await Promise.all(waiting.filter(free).map(go));
              waiting.splice(
                0,
                waiting.length,
                ...waiting.filter((event) => !free(event)),
              );
            };
            await page.send("Fetch.enable", {
              patterns: [
                { urlPattern: "*/assets/*.js" },
                { urlPattern: "*/assets/*.css" },
                ...(script?.edit
                  ? [{ resourceType: "Document", requestStage: "Response" }]
                  : []),
              ],
            });
            // Not awaited: it answers once the page is on its way.
            await page.navigate(`${server}/`);
            const { ok, saw } = await test.run(page, { release });
            const right = ok === (fault === undefined);
            if (!right) exitCode = 1;
            console.log(
              `${right ? "ok  " : "FAIL"} ${test.name}${fault ? ` / ${fault}` : ""}: ${ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
            );
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  } catch (error) {
    exitCode = 2;
    console.error(`opening-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`opening-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

function cookieOf(cookie) {
  const at = cookie.indexOf("=");
  return { name: cookie.slice(0, at), value: cookie.slice(at + 1) };
}

process.exitCode = await main();
