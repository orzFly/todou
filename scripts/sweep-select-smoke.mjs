#!/usr/bin/env node
/**
 * Real-browser sweep across selection checkboxes (T-772): pressing a box and
 * dragging over other rows selects them (or deselects, starting on a checked
 * box), on the issue list, the board and the attachment list — with real
 * mouse input, against what only a real browser decides: hit testing, text
 * selection, the click a release sends, and the Board's card drag, to a column
 * that only peeks in at the window's edge as well (T-1175).
 * Usage: node scripts/sweep-select-smoke.mjs [--keep] [--shots DIR] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 infrastructure failure.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";
import { rewriteModules } from "./lib/rewrite-modules.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELP = `sweep-select-smoke — drag across checkboxes to select (T-772)

Usage: node scripts/sweep-select-smoke.mjs [--keep] [--shots DIR] [--help]

Drives a real mouse over the issue list, whose boxes are one column, the
board and an issue's attachments: a sweep from an unchecked box adds the rows it
crosses, one from a checked box removes them, a release back on the first box
keeps it, a press that never moves is a click, a drag from a title still selects
text, a sweep across board cards never picks a card up, and a drag from a card's
body still moves it, into a column of which only an edge is in the window too.

Then a fault run strips every sweep start marker, and every sweep case must
turn red, so a pass is evidence the checks can fail. A second one has the board
pass over a column less than half in view, for the drop on such a one.

--keep        Retain isolated artifacts under .tmp/ after cleanup.
--shots DIR   Write a PNG per step into DIR.
Exit codes: 0 pass, 1 assertion, 2 infrastructure error.
`;

const VIEWPORT = { width: 1280, height: 900, deviceScaleFactor: 1 };
/** The board as it was before UI-691: near its end only a column half in view is a target. */
const HALF_IN_VIEW = {
  module: "@orz_ui_components_board.js",
  from: "if (!end.scrolled) return at;",
  to: "",
};
const FAULT = `(() => {
  const strip = () => {
    for (const el of document.querySelectorAll("[data-sweep-start]"))
      el.removeAttribute("data-sweep-start");
  };
  new MutationObserver(strip).observe(document, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ["data-sweep-start"],
  });
})();`;

async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body, form) => {
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: {
        ...(form ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(15_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  const slug = "sweep-select";
  await call("POST", "/projects", { slug, name: "Sweep", description: "" });
  const statuses = await call("GET", `/projects/${slug}/statuses`);
  const todo = statuses.find((s) => s.name === "Todo") ?? statuses[0];
  const next = statuses.find((s) => s.name === "Next") ?? statuses[1];
  const numbers = [];
  for (let i = 1; i <= 8; i++) {
    const issue = await call("POST", `/projects/${slug}/issues`, {
      title: `Sweep target number ${i}`,
      body: "",
      status_id: i <= 5 ? todo.id : next.id,
    });
    numbers.push(issue.number);
  }
  const host = numbers[0];
  for (const name of ["one.txt", "two.txt", "three.txt", "four.txt"]) {
    const form = new FormData();
    form.append("file", new File([`${name}\n`], name, { type: "text/plain" }));
    form.append("issue_number", String(host));
    await call("POST", `/projects/${slug}/attachments`, undefined, form);
  }
  if (!cookie.includes("="))
    throw new Error("seed did not receive an auth cookie");
  return {
    cookie,
    call,
    slug,

    next: next.id,
    listUrl: `${stack.webUrl}/projects/${slug}`,
    boardUrl: `${stack.webUrl}/projects/${slug}/board`,
    issueUrl: `${stack.webUrl}/projects/${slug}/issues/${host}`,
  };
}

/**
 * Where the list's boxes start, the bar's, the groups' and the rows', and what
 * comes after them: the glyph of a group's status, and a row's title (T-1156).
 */
function columns() {
  const lefts = (selector) =>
    [...document.querySelectorAll(`.todou-issue-list ${selector}`)]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => Math.round(el.getBoundingClientRect().left * 100) / 100);
  return {
    bar: lefts('.todou-issue-list-bar [role="checkbox"]'),
    heads: lefts(".todou-status-heading-box"),
    boxes: lefts(".todou-issue-row-select"),
    glyphs: lefts(".todou-status-heading > .todou-status-glyph"),
    titles: lefts(".todou-issue-row-title"),
  };
}

/**
 * Rows of one surface, top to bottom: key, box centre, title centre, and the
 * centre of the ref when it stands outside the title link.
 */
function rows(scope) {
  const root = scope ? document.querySelector(scope) : document;
  return [...(root?.querySelectorAll("[data-sweep-key]") ?? [])].map((row) => {
    const box = row.querySelector('[role="checkbox"]');
    // By its href: on a card the first link is a badge in the cluster
    // whenever there is one, floated ahead of the title link (T-954). An
    // attachment's row has no such link, and its first one is its name. A
    // list's or a board's row names the collection it opens the card from
    // (T-936), and a badge's link carries a hash.
    const links = [...row.querySelectorAll("a[href]")];
    const title =
      links.find((a) =>
        /\/issues\/\d+(\?from=\w+)?$/.test(a.getAttribute("href") ?? ""),
      ) ?? links[0];
    const ref = [...row.querySelectorAll(".todou-issue-ref")].find(
      (el) => !el.closest("a"),
    );
    const centre = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    return {
      key: row.getAttribute("data-sweep-key"),
      checked: box?.getAttribute("aria-checked") === "true",
      box: box ? centre(box) : null,
      title: title ? centre(title) : null,
      ref: ref ? centre(ref) : null,
      lifted: row.hasAttribute("data-dragging"),
    };
  });
}

/**
 * A board card's body, found by hit testing rather than fixed: a fixed offset
 * from the corner landed on the "Edit assignees" icon once orz trimmed the
 * card's padding (T-1020). The title link counts outside its own box, where
 * what a press meets is its hit area stretched over the whole card.
 */
function cardBody(key) {
  const row = document.querySelector(`[data-sweep-key="${key}"]`);
  const link = [...row.querySelectorAll("a[href]")].find((a) =>
    /\/issues\/\d+(\?from=\w+)?$/.test(a.getAttribute("href") ?? ""),
  );
  const own = link?.getBoundingClientRect();
  const onBody = (x, y) => {
    const el = document.elementFromPoint(x, y);
    if (el === row) return true;
    return (
      el === link &&
      (x < own.left || x > own.right || y < own.top || y > own.bottom)
    );
  };
  const describe = (el) => {
    if (!el) return null;
    const label = el.getAttribute("aria-label");
    const slot = el.getAttribute("data-slot");
    return `${el.tagName.toLowerCase()}${label ? `[aria-label="${label}"]` : ""}${slot ? `[data-slot=${slot}]` : ""}`;
  };
  const r = row.getBoundingClientRect();
  const centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  const far = (p) => (p.x - centre.x) ** 2 + (p.y - centre.y) ** 2;
  const points = [];
  for (let y = Math.ceil(r.top) + 4; y <= r.bottom - 4; y += 2)
    for (let x = Math.ceil(r.left) + 4; x <= r.right - 4; x += 2)
      points.push({ x, y });
  points.sort((a, b) => far(a) - far(b) || a.y - b.y || a.x - b.x);
  const around = [
    [0, 0],
    [-2, 0],
    [2, 0],
    [0, -2],
    [0, 2],
  ];
  const point =
    points.find(({ x, y }) =>
      around.every(([dx, dy]) => onBody(x + dx, y + dy)),
    ) ?? null;
  const at = point ?? centre;
  return { point, hit: describe(document.elementFromPoint(at.x, at.y)) };
}

const innerEdge = VIEWPORT.width;
/** The board's column that the window's right edge cuts, by its status's name. */
function peeking() {
  for (const head of document.querySelectorAll("[data-slot=board] h2")) {
    const { left, right } = head
      .closest("[data-slot=board-column]")
      .getBoundingClientRect();
    if (left < innerWidth && right > innerWidth)
      return {
        name: head.textContent.trim(),
        left: Math.round(left),
        share: (innerWidth - left) / (right - left),
      };
  }
  return null;
}

function pageState() {
  return {
    selection: window.getSelection()?.toString() ?? "",
    path: location.pathname,
    overlay: document.querySelector("[data-slot=board-ghost]") !== null,
    dragging:
      document.querySelector("[data-slot=board][data-dragging]") !== null,
  };
}

class Mouse {
  constructor(page) {
    this.page = page;
    this.at = { x: 0, y: 0 };
    this.down = false;
  }
  async event(type, { x, y }) {
    await this.page.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" && !this.down ? "none" : "left",
      buttons: this.down || type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
    this.at = { x, y };
  }
  async move(to, steps = 6) {
    const from = this.at;
    for (let i = 1; i <= steps; i++) {
      await this.event("mouseMoved", {
        x: from.x + ((to.x - from.x) * i) / steps,
        y: from.y + ((to.y - from.y) * i) / steps,
      });
      await sleep(16);
    }
  }
  async press(at) {
    await this.move(at, 1);
    this.down = true;
    await this.event("mousePressed", at);
  }
  async release(at = this.at) {
    if (at !== this.at) await this.move(at, 2);
    this.down = false;
    await this.event("mouseReleased", at);
    await sleep(120);
  }
}

/**
 * Chromium as the mouse this drives describes it to the page: headless, it
 * reports no pointer and no hover, and the board offers its boxes to a fine
 * pointer only (T-888). A launcher in the stack's own directory, which goes
 * with it.
 */
function withMouse(dir, chromium) {
  const launcher = join(dir, "chromium-with-mouse");
  const quoted = `'${chromium.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    launcher,
    `#!/bin/sh\nexec ${quoted} --blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2 "$@"\n`,
  );
  chmodSync(launcher, 0o755);
  return launcher;
}

async function openPage(context, fixture, url, fault, scope, rewrites = []) {
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: VIEWPORT,
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url,
    },
    scripts: fault ? [FAULT] : [],
  });
  if (rewrites.length > 0) await rewriteModules(page, rewrites);
  await page.navigate(url);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await sleep(200);
    const found = await evaluate(page, rows, scope).catch(() => []);
    if (found.length > 0 && found.every((r) => r.box)) return page;
  }
  await page.close();
  throw new Error(`${url} never showed selectable rows`);
}

async function main() {
  const args = process.argv.slice(2);
  const shotsAt = args.indexOf("--shots");
  const shots = shotsAt === -1 ? null : resolve(args[shotsAt + 1] ?? ".");
  const flags = args.filter((_, i) => shotsAt === -1 || i !== shotsAt + 1);
  if (
    flags.some((arg) => !["--keep", "--help", "--shots"].includes(arg)) ||
    (shotsAt !== -1 && !args[shotsAt + 1])
  ) {
    console.error("Unknown argument. Try --help.");
    return 2;
  }
  if (args.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (shots) mkdirSync(shots, { recursive: true });
  const keep = args.includes("--keep");
  let stack;
  let exitCode = 0;
  const runs = [];
  const record = (name, results, requiredRed = []) => {
    const red = results.filter((c) => !c.ok).map((c) => c.name);
    const pass =
      requiredRed.length === 0
        ? red.length === 0
        : requiredRed.every((n) => red.includes(n));
    runs.push({ name, status: pass ? "pass" : "fail", requiredRed, red });
    console.log(`RUN ${JSON.stringify({ name, pass, requiredRed, red })}`);
    for (const c of results)
      console.log(
        `  ${c.ok ? "ok  " : "RED "} ${c.name} ${JSON.stringify(c.detail)}`,
      );
    if (!pass) exitCode = Math.max(exitCode, 1);
  };

  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "sweep-select-smoke-",
      keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: withMouse(stack.dir, stack.chromium),
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());

    const pass = async (fault) => {
      const results = [];
      const tag = fault ? "fault" : "real";
      const check = (name, ok, detail) => results.push({ name, ok, detail });
      const shoot = async (page, name) => {
        if (!shots || fault) return;
        const { data } = await page.send("Page.captureScreenshot", {
          format: "png",
        });
        writeFileSync(
          resolve(shots, `${name}.png`),
          Buffer.from(data, "base64"),
        );
      };
      const on = (list) => list.filter((r) => r.checked).map((r) => r.key);

      // Issue list.
      let context = await browser.newContext();
      try {
        const page = await openPage(context, fixture, fixture.listUrl, fault);
        const mouse = new Mouse(page);
        let r = await evaluate(page, rows);
        const keys = r.map((row) => row.key);
        // Not a sweep's doing, so not asked of the fault run.
        if (!fault) {
          const lefts = await evaluate(page, columns);
          check(
            "list:boxes-in-one-column",
            Object.values(lefts).every((list) => list.length > 0) &&
              new Set([...lefts.bar, ...lefts.heads, ...lefts.boxes]).size ===
                1 &&
              new Set([...lefts.glyphs, ...lefts.titles]).size === 1,
            lefts,
          );
        }
        await mouse.press(r[0].box);
        await mouse.move(r[1].box);
        await mouse.move(r[2].title);
        await mouse.move(r[3].title);
        await shoot(page, "list-1-adding-mid-sweep");
        await mouse.release();
        r = await evaluate(page, rows);
        let state = await evaluate(page, pageState);
        check("list:adds", on(r).join() === keys.slice(0, 4).join(), {
          on: on(r),
        });
        check("list:no-text-selected", state.selection === "", state);
        check("list:stayed", state.path === `/projects/${fixture.slug}`, state);
        await shoot(page, "list-2-added");

        await mouse.press(r[2].box);
        await mouse.move(r[5].box);
        await shoot(page, "list-3-removing-mid-sweep");
        await mouse.release();
        r = await evaluate(page, rows);
        check("list:removes", on(r).join() === keys.slice(0, 2).join(), {
          on: on(r),
        });

        await mouse.press(r[5].box);
        await mouse.move(r[6].box);
        await mouse.move(r[5].box);
        await mouse.release();
        r = await evaluate(page, rows);
        check(
          "list:release-on-start-keeps",
          on(r).join() === [...keys.slice(0, 2), keys[5], keys[6]].join(),
          { on: on(r) },
        );
        await shoot(page, "list-4-after-return-to-start");

        // These two hold whether or not a sweep can start, so the fault
        // run leaves them out rather than asking them to go red.
        if (!fault) {
          await mouse.press(r[7].box);
          await mouse.release();
          r = await evaluate(page, rows);
          check("list:click-still-toggles", r[7].checked, { on: on(r) });

          const before = on(r).join();
          // On the ref that opens the byline: a press on the link itself
          // would start the browser's link drag rather than a text
          // selection, and the row's padding left of the title is the box's
          // hit area.
          await mouse.press(r[0].ref);
          await mouse.move({ x: r[1].title.x, y: r[1].title.y });
          await mouse.release();
          r = await evaluate(page, rows);
          state = await evaluate(page, pageState);
          check(
            "list:title-drag-selects-text",
            state.selection.length > 0 && on(r).join() === before,
            { selection: state.selection, on: on(r) },
          );
          await shoot(page, "list-5-title-drag-selects-text");
        }
        await page.close();
      } finally {
        await context.close();
      }

      // Board.
      context = await browser.newContext();
      try {
        const page = await openPage(context, fixture, fixture.boardUrl, fault);
        const mouse = new Mouse(page);
        let r = await evaluate(page, rows);
        // The real pass moves a card on purpose, so the fault pass compares
        // against the board as it found it.
        const statusBefore = new Map(
          (
            await fixture.call(
              "GET",
              `/projects/${fixture.slug}/issues?limit=50`,
            )
          ).items.map((i) => [i.number, i.status.id]),
        );
        // Todo holds the first five, Next the other three; the sweep goes
        // down Todo's corner line, then across into Next.
        await mouse.press(r[0].box);
        await mouse.move(r[1].box);
        await mouse.move(r[2].box);
        await mouse.move(r[5].title);
        const mid = await evaluate(page, rows);
        const midState = await evaluate(page, pageState);
        await shoot(page, "board-1-mid-sweep-across-columns");
        await mouse.release();
        r = await evaluate(page, rows);
        const state = await evaluate(page, pageState);
        const swept = [r[0], r[1], r[2], r[5]].map((x) => x.key);
        check("board:adds-across-columns", on(r).join() === swept.join(), {
          on: on(r),
        });
        check(
          "board:no-card-lifted",
          !midState.overlay &&
            !midState.dragging &&
            mid.every((x) => !x.lifted),
          midState,
        );
        check("board:no-text-selected", state.selection === "", state);
        await shoot(page, "board-2-swept");
        const issues = await fixture.call(
          "GET",
          `/projects/${fixture.slug}/issues?limit=50`,
        );
        const moved = issues.items.filter(
          (i) => i.status.id !== statusBefore.get(i.number),
        );
        check("board:nothing-moved", moved.length === 0, {
          moved: moved.map((i) => i.number),
        });

        if (!fault) {
          // A drag from the card's body, not its box, is still a move.
          const card = r[3];
          const body = await evaluate(page, cardBody, card.key);
          check("board:body-point-clear", body.point !== null, body);
          if (body.point) {
            await mouse.press(body.point);
            await mouse.move({ x: r[5].title.x, y: r[7].title.y + 60 }, 12);
            await shoot(page, "board-3-card-drag-still-lifts");
            await mouse.release();
            await sleep(800);
            const after = await fixture.call(
              "GET",
              `/projects/${fixture.slug}/issues?limit=50`,
            );
            const target = after.items.find(
              (i) => String(i.number) === card.key,
            );
            check(
              "board:card-drag-still-moves",
              target?.status.id === fixture.next,
              { status: target?.status.name, pressed: body.hit },
            );
          }
        }
        await page.close();
      } finally {
        await context.close();
      }

      // Attachments.
      context = await browser.newContext();
      try {
        // The card stands closed on arrival; the address naming it opens it.
        const page = await openPage(
          context,
          fixture,
          `${fixture.issueUrl}#attachments`,
          fault,
          "#attachments",
        );
        const mouse = new Mouse(page);
        let r = await evaluate(page, rows, "#attachments");
        await mouse.press(r[0].box);
        await mouse.move(r[2].title);
        await mouse.release();
        r = await evaluate(page, rows, "#attachments");
        const state = await evaluate(page, pageState);
        check(
          "attachments:adds",
          on(r).join() ===
            r
              .slice(0, 3)
              .map((x) => x.key)
              .join(),
          { on: on(r) },
        );
        check("attachments:no-text-selected", state.selection === "", state);
        await shoot(page, "attachments-1-swept");
        await page.close();
      } finally {
        await context.close();
      }
      record(tag, results, fault ? SWEEP_CASES : []);
    };

    // A card let go at once on a column that only peeks in.
    const peek = async (fault) => {
      const rewrites = fault ? [structuredClone(HALF_IN_VIEW)] : [];
      const context = await browser.newContext();
      try {
        const page = await openPage(
          context,
          fixture,
          fixture.boardUrl,
          false,
          undefined,
          rewrites,
        );
        const mouse = new Mouse(page);
        const column = await evaluate(page, peeking);
        const [card] = await evaluate(page, rows);
        const body = await evaluate(page, cardBody, card.key);
        const to = column && { x: (column.left + innerEdge) / 2, y: 400 };
        if (column && body.point) {
          await mouse.press(body.point);
          await mouse.move(to, 16);
          await mouse.release();
          await sleep(800);
        }
        const { items } = await fixture.call(
          "GET",
          `/projects/${fixture.slug}/issues?limit=50`,
        );
        const landed = items.find((i) => String(i.number) === card.key).status
          .name;
        record(
          fault ? "peek-fault" : "peek",
          [
            {
              name: "board:lands-where-it-peeks",
              // Under half of it, or the board never passed over it.
              ok: column?.share < 0.5 && landed === column.name,
              detail: { column, to, landed, from: card.key },
            },
            ...rewrites.map(({ module, applied }) => ({
              name: "fault-injected",
              ok: applied !== true,
              detail: { module, applied },
            })),
          ],
          fault ? ["board:lands-where-it-peeks", "fault-injected"] : [],
        );
        await page.close();
      } finally {
        await context.close();
      }
    };

    await pass(false);
    await pass(true);
    await peek(false);
    await peek(true);
  } catch (error) {
    exitCode = 2;
    runs.push({ name: "runner-error", status: "fail", error: String(error) });
    console.error(`sweep-select-smoke: ${error.stack ?? error}`);
  } finally {
    if (stack) {
      if (exitCode !== 0 && !keep) {
        stack.keep = {
          remove: ["attachments", "chrome", "db"],
          message: `kept failure artifacts: ${stack.dir}`,
        };
      }
      try {
        await stack.cleanup();
      } catch (error) {
        exitCode = 2;
        runs.push({
          name: "cleanup-error",
          status: "fail",
          error: String(error),
        });
      }
    }
  }
  console.log(
    `REPORT ${JSON.stringify({ status: exitCode === 0 ? "pass" : "fail", exitCode })}`,
  );
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, "sweep-select-smoke-report.json"),
      `${JSON.stringify({ exitCode, runs }, null, 2)}\n`,
    );
  }
  return exitCode;
}

// Every case a sweep alone can satisfy; the fault run must turn each red.
const SWEEP_CASES = [
  "list:adds",
  "list:removes",
  "list:release-on-start-keeps",
  "board:adds-across-columns",
  "attachments:adds",
];

process.exitCode = await main();
