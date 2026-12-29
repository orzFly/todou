#!/usr/bin/env node
/**
 * Holds the overlay layer to three invariants a layout engine has to measure,
 * on an issue page scrolled to the places a thumb actually reaches (T-388):
 *
 *   I1  opening an overlay does not move `window.scrollY`
 *   I2  an open overlay's bounding box lies inside the viewport, 8px clear of
 *       every edge, and is not `visibility: hidden` — except that a menu in
 *       its phone form, docked to the bottom edge by design, is held to the
 *       viewport itself on the three edges it is docked to (see `offViewport`)
 *   I3  closing an overlay does not move `window.scrollY`
 *
 * Below `lg` the sidebar is not on the page: it is in the Details sheet
 * (T-800), fixed to the bottom edge, and only its body scrolls. Window scroll
 * cannot move a trigger in there, so the sidebar triggers are scanned over
 * the sheet body's `scrollTop` instead, and "the page" I1 and I3 hold still
 * is the window and that body together.
 *
 * I3 is also held where the tap that closes a menu lands on the floating title
 * bar (T-1128): a press on that bar scrolls the page to its top, and the bar
 * went on taking presses under an open menu, which takes the page off the
 * pointer. The scan cannot be relied on to come by it, as `outsidePoint()`
 * picks its own points, so `title-bar-close` aims there.
 *
 * The metadata dialog is held to I3 alone, because its focus restore is code
 * of its own rather than the shared overlay one (T-430) while its size is
 * deliberately nothing I2 would accept.
 *
 * Deliberately outside `pnpm test` and outside CI. `projects/web` runs on
 * happy-dom, which has no layout: nothing there can read a bounding box or a
 * scroll offset, and standing up vitest browser mode for three assertions was
 * weighed and declined on the card. Run it by hand when the overlay layer
 * changes — `--self-test` is the one command that says whether it still works:
 *
 *   node scripts/overlay-viewport-smoke.mjs --self-test
 *
 * Two things it does not do, because Chrome's device emulation cannot: an
 * Android address bar collapsing under an overlay's scroll lock, and a system
 * font scale that grows a menu without narrowing the layout. Those stay manual
 * acceptance steps on the card.
 *
 * Why it speaks CDP over a pipe rather than a WebSocket: `--remote-debugging-pipe`
 * needs no `WebSocket` global, so the script does not silently require a Node
 * newer than the one on PATH, and it hands back no debugging port for another
 * process on this machine to wander into. Touches go through
 * `Input.dispatchTouchEvent`, not synthesised `PointerEvent`s — the browser's
 * own tap behaviour (focusing what was tapped, scrolling the focused element
 * into view) is precisely what a synthetic event cannot reproduce, and it is
 * the prime suspect this check exists to rule out.
 *
 * T-424's shared isolated-stack and CDP modules own process supervision,
 * locking, pipe framing, and browser target lifecycle. This file keeps only
 * overlay-specific scan, probe, fault, and reporting behavior.
 */
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Clear space demanded on every side of an open overlay. */
const EDGE_PADDING = 8;

/**
 * Failures this check may report without going red — each with the reason it
 * is tolerated and the condition that retires it.
 *
 * An entry that matches nothing in a run fails the run. A tolerated failure
 * that stops happening is a line saying something untrue about the code, and
 * the only way it gets deleted is if something makes it impossible to ignore.
 *
 * Match the measured cause as well as the key: a regex alone would excuse a
 * larger overflow, an unrelated edge, or hidden content on the same submenu.
 */
const KNOWN_FAILURES = [];

/**
 * The checks each trigger has to contribute before a run counts as having
 * covered it. A trigger that stops resolving does not fail anything by itself
 * — its samples move quietly into "out of reach" — so without a floor the
 * check can lose whole surfaces and still exit 0. `displaced-close` and
 * `metadata-close` matter most: they are the only probes that can tell a
 * focus restore of ours from Radix's own.
 *
 * Enforced only on a full default scan with no fault seeded, because a
 * narrowed --scan-height and a short-circuited fault pass both measure less
 * on purpose. The numbers are the observed counts less a small margin;
 * re-derive them from a run's own per-trigger line after changing the page.
 *
 * Note what that scope costs: the widened scan this file recommends for
 * chasing a report is itself a non-default scan, so the run with the most
 * samples is also the run with no floor under them. `--scan-height=0` reports
 * `comment 0/3 submenu 0/3` and still exits 0. Read the per-trigger line
 * yourself when the parameters are not the defaults — it is printed on every
 * run precisely so that it can be read.
 */
const MIN_CHECKS = {
  // The floors were calibrated with the sidebar on the page, and stand as
  // they were; the counts beside them are from the Details sheet (T-800).
  // Its body scrolls 0, 17 and 119px at the three viewports, so of the six
  // sheet positions a viewport scans, those past that range clamp to
  // scrollTop 0: six distinct positions in all, and the rest of these
  // samples re-measure one of them after a fresh open of the sheet. What a
  // floor still catches is a trigger, or a viewport, that stops resolving.
  status: 10, // 18 observed since T-891; 16 before it
  labels: 14, // 18
  assignees: 11, // 18
  // The first row's, beside the status, since T-891: 14 and 13 when they
  // were sections further down the sheet.
  notifications: 14, // 18
  more: 14, // 18
  comment: 3, // 18
  submenu: 3, // 18
  "submenu-rounded": 1, // Fixed left anchor at 360×640; independent of timeline wrapping.
  // One per viewport, and no margin: this probe either finds the metadata
  // block at some scroll position of the sheet's body or it does not.
  "metadata-close": 3,
  // 2 observed, and no margin on purpose. The third sample is lost on
  // 360×520, and not to geometry: at the foot of the sheet's body there
  // (scrollTop 119) the first trigger in reach is Labels, partly under the
  // sheet's title bar, and it is the body's scroll anchor. The spacer
  // `displace()` inserts above it makes Chrome's scroll anchoring raise the
  // body by the spacer's height — measured 119 → 3125 — so Labels stays on
  // screen and the probe takes its "trigger stayed on screen" exit. With
  // `overflow-anchor: none` on the body Labels lands at 3136 instead. Treat
  // this 2 as a shortfall rather than a ceiling: displace past the anchoring
  // and a third sample is there to be had, at which point raise this number.
  "displaced-close": 2,
  // One per viewport, and no margin, as for the metadata dialog.
  "title-bar-close": 3,
};

/** Each `mobile: true`, each a width the card's screenshots could have come from. */
const VIEWPORTS = [
  { width: 412, height: 915 },
  { width: 360, height: 640 },
  { width: 360, height: 520 },
];

/** The sidebar's triggers, which below `lg` exist only in the Details sheet. */
const SIDEBAR = ["status", "labels", "assignees", "notifications", "more"];

// ---------------------------------------------------------------- arguments

/**
 * A default run takes a few minutes. Widen it (`--scan-height=900
 * --scan-step=10`) when chasing a report rather than guarding a change —
 * MIN_CHECKS is calibrated against these, and stands down when they change,
 * which leaves a widened run's coverage unguarded. See MIN_CHECKS.
 */
const DEFAULTS = { scanHeight: 300, scanStep: 60 };

function parseArgs(argv) {
  const opts = {
    serverPort: 0,
    webPort: 0,
    seedFault: null,
    selfTest: false,
    selfTestReadings: false,
    ...DEFAULTS,
    close: "outside",
    keep: false,
  };
  for (const arg of argv) {
    const [key, value] = arg.includes("=") ? arg.split(/=(.*)/s) : [arg, null];
    switch (key) {
      case "--server-port":
      case "--web-port":
      case "--scan-height":
      case "--scan-step":
        if (value === null) fail(`${key} needs a value: ${key}=<n>`);
        opts[
          {
            "--server-port": "serverPort",
            "--web-port": "webPort",
            "--scan-height": "scanHeight",
            "--scan-step": "scanStep",
          }[key]
        ] = Number(value);
        break;
      case "--seed-fault":
        if (!FAULTS[value]) fail(`unknown fault: ${value}`);
        opts.seedFault = value;
        break;
      case "--close":
        if (value !== "outside" && value !== "escape")
          fail("--close takes outside or escape");
        opts.close = value;
        break;
      case "--self-test":
        opts.selfTest = true;
        break;
      case "--self-test-readings":
        opts.selfTestReadings = true;
        break;
      case "--keep":
        opts.keep = true;
        break;
      default:
        fail(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function fail(message) {
  console.error(`overlay-viewport-smoke: ${message}`);
  process.exit(2);
}

// -------------------------------------------------------------------- seeding

/**
 * Enough body and timeline that the foot of the page, where the scan stands,
 * is far below the fold. The paragraph's claim about the sidebar predates the
 * Details sheet; it stays word for word because its length is part of the
 * page every scan position is measured on.
 */
function seedBody() {
  const paragraph =
    "The report arrives as a handful of key frames and no recording, so the " +
    "page under test has to be long enough that the sidebar lands past the " +
    "fold at every width being scanned.";
  return Array.from(
    { length: 12 },
    (_, i) => `### Section ${i + 1}\n\n${paragraph}`,
  ).join("\n\n");
}

async function seed(serverPort) {
  const base = `http://127.0.0.1:${serverPort}/api`;
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    if (!response.ok) {
      throw new Error(
        `${method} ${path} → ${response.status} ${await response.text()}`,
      );
    }
    return await response.json();
  };

  await call("POST", "/auth/login");
  const slug = "smoke";
  await call("POST", "/projects", {
    slug,
    name: "Overlay smoke",
    description: "",
  });

  const statuses = await call("GET", `/projects/${slug}/statuses`);
  const shipped = statuses.find((s) => s.name === "Shipped") ?? statuses.at(-1);

  const issue = await call("POST", `/projects/${slug}/issues`, {
    title: "the card the overlays sit on",
    body: seedBody(),
  });
  for (let i = 1; i <= 14; i++) {
    await call("POST", `/projects/${slug}/issues/${issue.number}/comments`, {
      body: `Comment ${i}. Another line of timeline, so the page keeps growing.`,
    });
  }
  // Last, so the timeline carries the status events too — the reported card
  // was sitting on Shipped when the menu misbehaved.
  await call("PATCH", `/projects/${slug}/issues/${issue.number}`, {
    status_id: shipped.id,
  });

  // The metadata probe gets a card of its own. Entries on the scanned card
  // would lengthen its sidebar, and every sheet scan position is measured
  // from the foot of the sheet — one extra summary line moves all of them,
  // and the probes calibrated against those positions would quietly measure
  // a different page.
  const withMetadata = await call("POST", `/projects/${slug}/issues`, {
    title: "the card the metadata dialog sits on",
    body: seedBody(),
  });
  await call(
    "PATCH",
    `/projects/${slug}/issues/${withMetadata.number}/metadata`,
    {
      entries: [
        { namespace: "orch", key: "phase", value: "impl" },
        { namespace: "ci", key: "run", value: "green" },
      ],
    },
  );

  return {
    slug,
    number: issue.number,
    metadataNumber: withMetadata.number,
    cookie,
    status: shipped.name,
  };
}

// ------------------------------------------------------------- the page probes

/**
 * Installed before every document: everything the checks need to read out of
 * the page, in one place, so a probe is one round trip rather than five.
 */
function pageHelpers() {
  const byText = (selector, text) =>
    [...document.querySelectorAll(selector)].find(
      (element) => element.textContent.trim() === text,
    ) ?? null;

  // The sheet is a Radix dialog: its content, sidebar and all, exists only
  // while it is open, so a sidebar trigger resolves only with the sheet up.
  const SHEET = '[data-slot="sheet-content"]';
  const sheet = () => document.querySelector(SHEET);
  const sheetBody = () =>
    sheet()?.querySelector('[data-slot="sheet-body"]') ?? null;
  const field = (section) =>
    document.querySelector(
      `section[data-sidebar-section="${section}"] button[data-field-value]`,
    );

  const find = (name) => {
    switch (name) {
      case "status":
      case "labels":
      case "assignees":
        return field(name);
      // The bell and the ⋯ stand beside the status, in no section (T-891).
      case "notifications":
        return document.querySelector(
          '[data-testid="issue-sidebar"] button[aria-label^="Notifications:"]',
        );
      case "more":
        return document.querySelector(
          '[data-testid="issue-sidebar"] button[aria-label="More actions"]',
        );
      case "comment": {
        // Whichever comment menu is nearest the middle of the viewport: the
        // timeline holds a dozen, and the reachable one is the point.
        const middle = window.innerHeight / 2;
        return (
          [
            // On a phone, the time (T-1275).
            ...document.querySelectorAll(
              ":is(.todou-comment, .todou-action-item) .todou-entry-time",
            ),
          ].sort(
            (a, b) =>
              Math.abs(a.getBoundingClientRect().top - middle) -
              Math.abs(b.getBoundingClientRect().top - middle),
          )[0] ?? null
        );
      }
      case "metadata":
        return document.querySelector('[data-testid="metadata-open"]');
      case "submenu-trigger":
        return byText(
          '[data-slot="dropdown-menu-sub-trigger"]',
          "Reference in a new issue",
        );
      default:
        throw new Error(`no such trigger: ${name}`);
    }
  };

  // The dialog is here for `settled()` and `outsidePoint()` — the metadata
  // probe below needs both — and never reaches `clipped()`, which grades a
  // popper against the viewport and would read a deliberately large modal as
  // an overflowing menu.
  const OVERLAYS =
    '[data-slot="dropdown-menu-content"],[data-slot="popover-content"],' +
    '[data-slot="dropdown-menu-sub-content"],[data-slot="dialog-content"]';

  // A dismissal tap is aimed blind, and a popover is non-modal, so the tap
  // reaches whatever is under it. Following a link from there would be scored
  // as the document scrolling to its top. Nothing here ever needs to leave the
  // page, and buttons still work — Radix acts on pointerdown, not on click.
  document.addEventListener(
    "click",
    (event) => {
      if (event.target?.closest?.("a[href]")) event.preventDefault();
    },
    true,
  );

  /**
   * Where a thumb could land on `element`, or null when none of it is
   * reachable. Inside the sheet "reachable" also means inside the body's
   * visible box: a trigger scrolled under the sheet's title bar still has a
   * bounding box on screen.
   */
  const pointOn = (element) => {
    if (element === null) return null;
    const rect = element.getBoundingClientRect();
    const body = sheetBody();
    const clip =
      body?.contains(element) === true
        ? body.getBoundingClientRect()
        : { top: 0, left: 0, bottom: Infinity, right: Infinity };
    const top = Math.max(rect.top, 0, clip.top);
    const bottom = Math.min(rect.bottom, window.innerHeight, clip.bottom);
    const left = Math.max(rect.left, 0, clip.left);
    const right = Math.min(rect.right, window.innerWidth, clip.right);
    if (bottom - top < 1 || right - left < 1) return null;
    const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
    // A point the trigger does not own is a point the finger would miss.
    const hit = document.elementFromPoint(point.x, point.y);
    return hit !== null && element.contains(hit) ? point : null;
  };

  let pinnedComment = null;

  window.__smoke = {
    // Natural scan positions can all flip the submenu left as timestamps wrap.
    // Keep one explicit left-edge anchor to exercise right-side rounding, using
    // the real menu and its real width/collision middleware.
    pinComment() {
      const element = find("comment");
      if (!element) return false;
      pinnedComment = { element, style: element.getAttribute("style") };
      Object.assign(element.style, {
        position: "fixed",
        left: "8px",
        top: `${window.innerHeight / 2}px`,
      });
      return true;
    },
    unpinComment() {
      if (!pinnedComment) return;
      const { element, style } = pinnedComment;
      if (style === null) element.removeAttribute("style");
      else element.setAttribute("style", style);
      pinnedComment = null;
    },

    /** Where a thumb could land on the trigger, or null when none of it is reachable. */
    tapPoint(name) {
      return pointOn(find(name));
    },

    /**
     * The Details button a thumb can reach: the floating title bar's once the
     * heading has scrolled away, the one under the title before that. The
     * bar's copy is `inert` while hidden, which `pointOn` reads as a miss.
     */
    detailsPoint() {
      for (const row of ["issue-return-row-controls", "issue-title-controls"]) {
        const point = pointOn(
          document.querySelector(
            `[data-testid="${row}"] button[aria-label="Details"]`,
          ),
        );
        if (point !== null) return point;
      }
      return null;
    },

    /**
     * Open, done sliding in, and done growing: the sections below Status
     * fetch their own data the first time the sheet mounts them, and a scan
     * position measured from the foot of a body still growing is a position
     * on a sheet nobody sees.
     */
    sheetState() {
      const content = sheet();
      if (content === null) return { open: false };
      const body = sheetBody();
      return {
        open: content.getAttribute("data-state") === "open",
        moving: content
          .getAnimations()
          .some((animation) => animation.playState === "running"),
        loading:
          content.querySelector(
            '[data-slot="skeleton"],[data-testid="metadata-loading"]',
          ) !== null,
        height: body?.scrollHeight ?? null,
      };
    },
    sheetBottom: () => {
      const body = sheetBody();
      return body === null ? null : body.scrollHeight - body.clientHeight;
    },
    async scrollSheetTo(top) {
      const body = sheetBody();
      if (body === null) return null;
      body.scrollTop = top;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return body.scrollTop;
    },

    /**
     * Resolves once nothing can still be carrying an open overlay along, and
     * says how long that took. An animation's clock only advances when the
     * browser produces a frame, and one still pending holds at its start, so
     * on a loaded machine two readings 50ms apart can show the same mid-entry
     * rectangle (T-841). A paused animation is left out: it will not move,
     * and its `finished` never comes.
     *
     * Then two frames, because floating-ui converges a frame at a time too:
     * a capped width resizes the overlay, ResizeObserver reports it at the
     * next rendering, and only then is the position recomputed. Two frames
     * keep a reading from being compared with the very frame before it.
     */
    async atRest(budgetMs) {
      const start = performance.now();
      const deadline = start + budgetMs;
      for (;;) {
        const running = [...document.querySelectorAll(OVERLAYS)]
          .filter((element) => element.getAttribute("data-state") === "open")
          .flatMap((element) => {
            const chain = [];
            for (let node = element; node; node = node.parentElement)
              chain.push(node);
            return chain;
          })
          .flatMap((node) => node.getAnimations())
          .filter(
            (animation) =>
              Number.isFinite(animation.effect?.getComputedTiming().endTime) &&
              (animation.pending || animation.playState === "running"),
          );
        const left = deadline - performance.now();
        if (running.length === 0 || left <= 0) break;
        await Promise.race([
          Promise.all(
            running.map((animation) => animation.finished.catch(() => {})),
          ),
          new Promise((resolve) => setTimeout(resolve, left)),
        ]);
      }
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return performance.now() - start;
    },

    /** Every open overlay, measured. */
    overlays() {
      return [...document.querySelectorAll(OVERLAYS)]
        .filter((element) => element.getAttribute("data-state") === "open")
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const wrapper = element.closest(
            "[data-radix-popper-content-wrapper]",
          );
          const trigger =
            element.getAttribute("data-slot") === "dropdown-menu-sub-content"
              ? find("submenu-trigger")?.getBoundingClientRect()
              : null;
          return {
            slot: element.getAttribute("data-slot"),
            form: element.getAttribute("data-form"),
            // The condition orz hides a menu sheet on (`SHEET_PARENT`): a
            // submenu's sheet standing in its place.
            standsAside: element.matches(
              ':has([data-slot="dropdown-menu-sub-content"][data-state="open"])',
            ),
            top: rect.top,
            left: rect.left,
            bottom: rect.bottom,
            right: rect.right,
            width: rect.width,
            height: rect.height,
            visibility: style.visibility,
            devicePixelRatio,
            innerWidth,
            visualViewportWidth: visualViewport?.width ?? null,
            availableWidth: style.getPropertyValue(
              "--radix-popper-available-width",
            ),
            transform: style.transform,
            wrapperTransform: wrapper
              ? getComputedStyle(wrapper).transform
              : null,
            side: element.getAttribute("data-side"),
            triggerRight: trigger?.right ?? null,
          };
        });
    },

    /**
     * A closing overlay animates out and keeps the body's pointer-events
     * blocked meanwhile, so a tap sent the moment `data-state` flips lands on
     * nothing and the next check silently measures a menu that never opened.
     *
     * With the sheet up the body stays blocked for as long as the sheet is,
     * so what a closing overlay blocks is read off the sheet instead: Radix
     * sets `pointer-events: none` on every layer under a modal one.
     */
    settled() {
      return (
        document.querySelectorAll(OVERLAYS).length === 0 &&
        getComputedStyle(sheet() ?? document.body).pointerEvents !== "none"
      );
    },

    /**
     * Somewhere a finger can land to dismiss: covered by no open overlay, and
     * with nothing that would act on the tap under it or near it. A popover is
     * non-modal, so an outside tap really does reach what is under it —
     * dismissing on the navbar navigates, and a check that scored that would
     * read a page load as a scroll of the whole document.
     *
     * Near it, because Chromium's touch adjustment snaps a tap onto a nearby
     * node that acts on taps, within an area at most 32 DIP across
     * (`kMaxAdjustmentSizeDip` in
     * https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/core/page/touch_adjustment.cc),
     * so the eight points 16px out from it, straight and diagonally, have to
     * be clear as well. And `cursor: pointer` counts as acting on a tap: it
     * is the only mark a non-semantic element with an `onClick` leaves, such
     * as the floating title bar. Under a menu none of this sees anything: orz
     * lays a cover over the page, and every point answers with the root. The
     * tap there reaches nothing but the cover either, which is what
     * `title-bar-close` is there to check.
     */
    outsidePoint() {
      const boxes = [...document.querySelectorAll(OVERLAYS)].map((element) =>
        element.getBoundingClientRect(),
      );
      const covered = (x, y) =>
        boxes.some(
          (box) =>
            x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
        );
      // With the sheet up the tap lands on the sheet, where a reader closing
      // a menu inside it would put it. Its scrim is outside the sheet too,
      // and a non-modal popover leaves the sheet listening there: one tap
      // would close both, and every later sample would stand on a page the
      // scan never placed.
      const open = sheet();
      const surface = open?.getBoundingClientRect() ?? null;
      const onSurface = (x, y) =>
        surface === null ||
        (x >= surface.left &&
          x <= surface.right &&
          y >= surface.top &&
          y <= surface.bottom);
      const ACTS_ON_A_TAP =
        "a,button,input,textarea,select,summary,label,[role='button']," +
        "[role='link'],[role='menuitem'],[role='option'],[tabindex]";
      // The comment box by its frame, not by points around the tap: a tap in
      // the gap below the folded composer, past every 16px probe, was still
      // snapped into its editor. The focus unfolded the composer, and the
      // next tap's pointerdown refolded it — moving the sidebar 88px between
      // that tap's pointerdown and its click, and a popover trigger opens on
      // the click (T-677). Twice the probes' clearance, since the snap
      // measured here reached past it.
      const REACH = 32;
      // Under the modal sheet the page takes no tap, the comment box included,
      // so there is nothing for a tap on the sheet to be snapped into.
      const editors =
        open !== null
          ? []
          : [...document.querySelectorAll("[data-slot='markdown-editor']")].map(
              (element) => element.getBoundingClientRect(),
            );
      const nearAnEditor = (x, y) =>
        editors.some(
          (box) =>
            x > box.left - REACH &&
            x < box.right + REACH &&
            y > box.top - REACH &&
            y < box.bottom + REACH,
        );
      // Off the viewport `elementFromPoint` returns null: nothing there to act.
      // The sheet's own `tabindex="-1"` is Radix's, so the dialog can hold
      // focus, and it encloses every point on the sheet: counted, it left no
      // point to tap at all. A tap there focuses the sheet it is already in.
      const actsOnATap = (x, y) => {
        const hit = document.elementFromPoint(x, y);
        if (hit === null) return false;
        const actor = hit.closest(ACTS_ON_A_TAP);
        return (
          (actor !== null && actor !== open) ||
          getComputedStyle(hit).cursor === "pointer"
        );
      };
      const CLEARANCE = 16;
      const clear = (x, y) =>
        [-CLEARANCE, 0, CLEARANCE].every((dx) =>
          [-CLEARANCE, 0, CLEARANCE].every((dy) => !actsOnATap(x + dx, y + dy)),
        );
      // A modal menu leaves the sheet under it `pointer-events: none` until
      // it closes, and hit testing then sees straight through to the scrim:
      // every button on the sheet would read as clear. Judged as the sheet
      // will be when the tap's click arrives instead, and put back at once.
      const lifted = open !== null && open.style.pointerEvents === "none";
      if (lifted) open.style.pointerEvents = "auto";
      try {
        for (let y = 8; y < window.innerHeight; y += 24) {
          for (const x of [window.innerWidth / 2, 8, window.innerWidth - 8]) {
            if (!onSurface(x, y) || covered(x, y) || nearAnEditor(x, y))
              continue;
            if (document.elementFromPoint(x, y) === null || !clear(x, y))
              continue;
            return { x, y };
          }
        }
        return null;
      } finally {
        if (lifted) open.style.pointerEvents = "none";
      }
    },

    /**
     * The middle of the title bar that floats over a scrolled page, while
     * nothing covers it, and whether an open overlay does.
     */
    titleBarPoint: () =>
      pointOn(
        document.querySelector(
          '[data-testid="floating-title-bar"][data-state="shown"]',
        ),
      ),
    underOverlay: ({ x, y }) =>
      [...document.querySelectorAll(OVERLAYS)].some((element) => {
        const box = element.getBoundingClientRect();
        return (
          x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
        );
      }),

    here: () => location.href,

    /**
     * What I1 and I3 hold still: the window, and the sheet's body while the
     * sheet is up. A string, so one `!==` compares both, and a sheet that
     * closed under a probe reads as a change rather than as a match.
     */
    position: () => {
      const body = sheetBody();
      return body === null
        ? `${window.scrollY}`
        : `${window.scrollY} sheet ${body.scrollTop}`;
    },
    sheetOpen: () => sheet() !== null,
    bottom: () => document.documentElement.scrollHeight - window.innerHeight,
    // Two frames before answering: the phone header (T-585) slides in or out
    // on the next scroll event, and a probe has to aim at the page it moved.
    async scrollTo(y) {
      window.scrollTo(0, y);
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return window.scrollY;
    },

    /**
     * Grow the page above a trigger until it leaves the viewport, without
     * touching the scroll position. This is the one route comment-4447 found
     * to a trigger that is off-screen while its menu is open — new timeline
     * entries arriving over SSE do exactly this — and it is what makes I3
     * falsifiable rather than vacuous.
     */
    displace(name, pixels) {
      const element = find(name);
      if (element === null) return false;
      const spacer = document.createElement("div");
      spacer.style.height = `${pixels}px`;
      spacer.dataset.smokeSpacer = "";
      element.parentElement.insertBefore(spacer, element);
      return element.getBoundingClientRect().top > window.innerHeight;
    },

    /** One trigger, for a page `ready()` deliberately says nothing about. */
    has: (name) => find(name) !== null,

    /**
     * Every trigger a scan walks, not just two: a lookup that silently stops
     * resolving turns into "out of reach" samples, which cost nothing and
     * look like a narrower page rather than a broken check.
     * `submenu-trigger` is absent here because it only exists once the
     * comment menu is open; MIN_CHECKS is what guards that one. The sidebar's
     * exist only inside the open sheet, so the page is asked for the button
     * that opens it, and `missing(SIDEBAR)` asks the sheet once it is up.
     */
    ready() {
      return (
        document.querySelector('button[aria-label="Details"]') !== null &&
        find("comment") !== null
      );
    },
    missing: (names) => names.filter((name) => find(name) === null),
  };
}

// ------------------------------------------------------------------- the faults

/**
 * Each fault must make exactly one invariant fail. A run that seeds a fault and
 * still comes back green is a broken check, not a passing one — which is what
 * `--self-test` exists to notice, and why each one names the invariant it owns.
 */
const FAULTS = {
  scroll: {
    invariant: "I1",
    // An arrow, not a method: this is stringified into the page, and
    // `inject() {…}` is a method shorthand rather than an expression there.
    inject: () => {
      const move = () => {
        // react-remove-scroll pins the page with
        // `body[data-scroll-locked] { overflow: hidden !important }`, so a
        // plain scrollTo while an overlay is open is clamped to where it
        // already is. The fault has to lift the lock, or it seeds nothing.
        document.body.removeAttribute("data-scroll-locked");
        document.body.style.setProperty("overflow", "auto", "important");
        window.scrollTo(0, Math.max(0, window.scrollY - 300));
      };
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (
              node.dataset?.slot?.endsWith("-content") ||
              node.querySelector?.('[data-slot$="-content"]')
            )
              setTimeout(move, 0);
          }
        }
      }).observe(document, { childList: true, subtree: true });
    },
  },
  "restore-scrolls": {
    invariant: "I3",
    // The scan's own I3 samples would satisfy `stopWhen` long before a
    // displaced close, and a displaced close is the only shape that grades
    // the restore rather than the lock that held the page while it was open.
    stops: (failure) => failure.key.includes("metadata-close"),
    // An arrow, not a method: this is stringified into the page, and
    // `inject() {…}` is a method shorthand rather than an expression there.
    inject: () => {
      const focus = HTMLElement.prototype.focus;
      // `preventScroll` dropped from the call — the one-word edit the
      // argument exists to stop from landing unnoticed.
      HTMLElement.prototype.focus = function () {
        return focus.call(this);
      };
    },
  },
  "title-bar-live": {
    invariant: "I3",
    // The scan's own taps meet the bar at some positions, and they are not
    // what this fault is there to grade.
    stops: (failure) => failure.key.includes("title-bar-close"),
    // An arrow, not a method: this is stringified into the page, and
    // `inject() {…}` is a method shorthand rather than an expression there.
    inject: () => {
      const style = document.createElement("style");
      // As the bar was before T-1128: a row that lets presses through, and two
      // halves in it that take them back.
      style.textContent =
        '[data-testid="issue-return-row"]{pointer-events:none !important}' +
        '[data-testid="floating-title-bar"],' +
        '[data-testid="issue-return-row-controls"]' +
        "{pointer-events:auto !important}";
      document.head.append(style);
    },
  },
  geometry: {
    invariant: "I2",
    // An arrow, not a method: this is stringified into the page, and
    // `inject() {…}` is a method shorthand rather than an expression there.
    inject: () => {
      const style = document.createElement("style");
      style.textContent =
        '[data-slot="dropdown-menu-content"],[data-slot="popover-content"],' +
        '[data-slot="dropdown-menu-sub-content"]' +
        "{max-height:none !important;min-height:200vh !important}";
      document.head.append(style);
    },
  },
};

/**
 * Overlay animations stretched to 2s: no defect, so not a fault — a fault has
 * to break an invariant, and this has to break none. It stands in for a
 * machine too loaded to draw (T-841): a reading taken before the entry
 * finishes catches a sheet still 12px below the bottom edge. Two seconds
 * stays inside `positionAfterClose`'s budget, since the exit slows as well.
 */
const SLOW_MOTION = {
  // An arrow, not a method: this is stringified into the page, and
  // `inject() {…}` is a method shorthand rather than an expression there.
  inject: () => {
    const style = document.createElement("style");
    style.textContent =
      '[data-slot="dropdown-menu-content"],[data-slot="popover-content"],' +
      '[data-slot="dropdown-menu-sub-content"]' +
      "{animation-duration:2000ms !important}";
    document.head.append(style);
  },
};

// ------------------------------------------------------------------ the checks

async function tap(page, point) {
  await page.cdp.send(
    "Input.dispatchTouchEvent",
    { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] },
    page.sessionId,
  );
  await page.cdp.send(
    "Input.dispatchTouchEvent",
    { type: "touchEnd", touchPoints: [] },
    page.sessionId,
  );
}

/**
 * How the overlay gets dismissed. A phone has no Escape key, so the tap
 * outside is the close a reported symptom would have come through; both run
 * the same `onCloseAutoFocus`, and which one was used is worth being able to
 * show rather than assert.
 */
async function closeOverlay(page, how) {
  if (how === "outside") {
    const point = await evaluate(page, () => window.__smoke.outsidePoint());
    if (point !== null) return await tap(page, point);
    // Counted, because the header still says "closing by a tap outside": on a
    // narrow viewport the 16px clearance can leave no point at all, and every
    // close that lands here grades Escape's restore instead.
    escapeFallbacks++;
  }
  return await pressEscape(page);
}

let escapeFallbacks = 0;

async function pressEscape(page) {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await page.cdp.send(
      "Input.dispatchKeyEvent",
      { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
      page.sessionId,
    );
  }
}

/**
 * Wait for the issue page to stop growing, then let go of its landing hold.
 *
 * An issue page lands at the foot of the document and holds it there
 * (`landAtBottom`, T-527): every time the body resizes it scrolls back to the
 * bottom, until the reader's first wheel, touch, pointer or key input. The
 * scan positions itself with `scrollTo`, which is not input, so the hold keeps
 * pulling the page down under it. And the timeline (T-602) renders its newest
 * entries first and fills the rest in from idle callbacks, so the document is
 * still growing after `ready()`: the scan positions computed from `bottom`
 * then drift over the sidebar, and a probe taken mid-fill is dragged away
 * between aiming and tapping.
 *
 * Settled means no unfilled placeholder left and a height unchanged for a
 * second — longer than the fill's idle-callback `timeout: 500`, so the gap
 * between two batches is not mistaken for the end. One Shift press then
 * releases the hold: a real key event, as everything else here is, and a key
 * no shortcut on the page acts on alone.
 */
async function settle(page, budgetMs = 15000, quietMs = 1000) {
  const deadline = Date.now() + budgetMs;
  let last = null;
  let since = Date.now();
  for (;;) {
    const now = await evaluate(page, () => ({
      height: document.documentElement.scrollHeight,
      unfilled: document.querySelectorAll("[data-unfilled]").length,
    }));
    if (
      last === null ||
      now.height !== last.height ||
      now.unfilled !== last.unfilled
    ) {
      since = Date.now();
    }
    last = now;
    if (now.unfilled === 0 && Date.now() - since >= quietMs) break;
    if (Date.now() > deadline) {
      throw new Error(`the issue page never settled: ${JSON.stringify(last)}`);
    }
    await sleep(50);
  }
  for (const type of ["rawKeyDown", "keyUp"]) {
    await page.cdp.send(
      "Input.dispatchKeyEvent",
      { type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 },
      page.sessionId,
    );
  }
}

/**
 * Bring the Details sheet up with a tap on whichever Details button a thumb
 * can reach, and wait until it has slid in and stopped growing. Null once it
 * is up; otherwise why it is not, which the caller reports as a sample that
 * measured nothing rather than as one out of reach.
 */
async function openSheet(page, budgetMs = 10000) {
  if (!(await evaluate(page, () => window.__smoke.sheetOpen()))) {
    const point = await evaluate(page, () => window.__smoke.detailsPoint());
    if (point === null) return "no Details button within reach";
    await tap(page, point);
  }
  const deadline = Date.now() + budgetMs;
  let last = null;
  let quiet = 0;
  for (;;) {
    const state = await evaluate(page, () => window.__smoke.sheetState());
    const still =
      state.open &&
      !state.moving &&
      !state.loading &&
      last !== null &&
      state.height === last.height;
    quiet = still ? quiet + 1 : 0;
    if (quiet >= 3) return null;
    if (Date.now() > deadline)
      return `the Details sheet never settled: ${JSON.stringify(state)}`;
    last = state;
    await sleep(50);
  }
}

/**
 * The sheet is modal: with it up, nothing on the page behind it takes a tap,
 * so every page trigger starts by putting it away. Escape rather than its
 * close button, because this is set-up and not a sample — nothing here
 * grades how the sheet closes.
 */
async function closeSheet(page, budgetMs = 3000) {
  const deadline = Date.now() + budgetMs;
  let nextPress = Date.now();
  while (
    await evaluate(
      page,
      () =>
        window.__smoke.sheetOpen() ||
        getComputedStyle(document.body).pointerEvents === "none",
    )
  ) {
    if (Date.now() > deadline)
      throw new Error("the Details sheet would not close");
    // Again every second: an Escape that reached a menu still closing
    // inside the sheet closed that menu, not the sheet.
    if (Date.now() >= nextPress) {
      await pressEscape(page);
      nextPress += 1000;
    }
    await sleep(25);
  }
}

/**
 * Stand the window at `y` with the sheet up and its body `offset` above its
 * own foot — the sheet's counterpart of a window scan position. Re-placed per
 * trigger, as the window is: a probe that moved either would otherwise hand
 * the next one a baseline it never stood on.
 */
async function placeInSheet(page, y, offset) {
  if (!(await evaluate(page, () => window.__smoke.sheetOpen()))) {
    await evaluate(page, (to) => window.__smoke.scrollTo(to), y);
  }
  const why = await openSheet(page);
  if (why !== null) return { why };
  const windowY = await evaluate(page, (to) => window.__smoke.scrollTo(to), y);
  const foot = await evaluate(page, () => window.__smoke.sheetBottom());
  const top = await evaluate(
    page,
    (to) => window.__smoke.scrollSheetTo(to),
    Math.max(0, foot - offset),
  );
  return { why: null, windowY, top };
}

async function waitForOverlays(page, want, budgetMs = 2000) {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const overlays = await evaluate(page, () => window.__smoke.overlays());
    if (overlays.length === want) return overlays;
    if (Date.now() > deadline) return overlays;
    await sleep(25);
  }
}

/**
 * The longest `atRest` wait since it was last zeroed. The slow-motion pass
 * reads it to show its slowdown reached the overlays at all: were that to
 * stop working, the pass would be an ordinary scan that cannot fail.
 */
let longestAnimationWait = 0;

/**
 * Read the overlays once their boxes stop moving. Capping a width feeds back
 * into floating-ui's next recompute — size() runs after flip(), so the
 * available width it publishes is the one for the placement before the cap —
 * and measuring mid-convergence reports a position no user ever sees. Returns
 * the last reading either way, so an overlay that never settles is still
 * judged rather than silently skipped.
 *
 * Every reading waits for the overlays to come to rest first (`atRest`): two
 * equal readings alone do not mean settled on a machine too busy to draw
 * between them. The budget is generous for the same reason; a run that
 * settles normally never comes near it.
 */
async function settleOverlays(page, want, budgetMs = 5000) {
  await waitForOverlays(page, want);
  const deadline = Date.now() + budgetMs;
  const read = async () => {
    const waited = await evaluate(
      page,
      (ms) => window.__smoke.atRest(ms),
      Math.max(0, deadline - Date.now()),
    );
    longestAnimationWait = Math.max(longestAnimationWait, waited);
    return await evaluate(page, () => window.__smoke.overlays());
  };
  let previous = await read();
  for (;;) {
    await sleep(50);
    const current = await read();
    const same =
      current.length === previous.length &&
      current.every((overlay, i) => {
        const before = previous[i];
        return (
          Math.round(overlay.top) === Math.round(before.top) &&
          Math.round(overlay.left) === Math.round(before.left) &&
          Math.round(overlay.bottom) === Math.round(before.bottom) &&
          Math.round(overlay.right) === Math.round(before.right)
        );
      });
    if (same || Date.now() > deadline) return current;
    previous = current;
  }
}

/**
 * Wait out the close animation, then read the scroll position it settled on.
 *
 * Two frames after the overlay leaves the DOM, not at once: the metadata
 * dialog hands focus back a frame later (`onCloseAutoFocus` in
 * `metadata-dialog.tsx`, T-430), so a read the moment it unmounts comes before
 * the restore it is meant to grade.
 */
async function positionAfterClose(page, budgetMs = 3000) {
  const deadline = Date.now() + budgetMs;
  while (!(await evaluate(page, () => window.__smoke.settled()))) {
    if (Date.now() > deadline) break;
    await sleep(25);
  }
  await evaluate(
    page,
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  return await evaluate(page, () => window.__smoke.position());
}

/**
 * A failure is keyed on what broke and where, and carries the numbers
 * separately — see the self-test, which has to tell a fault's failure from one
 * the tree already had.
 */
function moved(invariant, where, when, from, to) {
  return {
    invariant,
    key: `${invariant} ${where} ${when}`,
    detail: `page moved on ${when}, ${from} → ${to}`,
  };
}
function recordFailure(tally, failure) {
  const known = KNOWN_FAILURES.find((entry) => entry.match(failure));
  if (known === undefined) tally.failures.push(failure);
  else {
    tally.matched.add(known);
    tally.known.push({ ...failure, why: known.why });
  }
}

function clipped(overlays, viewport, where) {
  return overlays.flatMap((overlay) => {
    const problems = offViewport(overlay, viewport);
    if (problems.length === 0) return [];
    return [
      {
        invariant: "I2",
        key: `I2 ${where} ${overlay.slot}`,
        overlay,
        problems,
        detail:
          `${overlay.slot} outside the viewport — ${problems.join(", ")}; ` +
          `rect=${overlay.left},${overlay.top}..${overlay.right},${overlay.bottom} ` +
          `layout=${overlay.innerWidth} visual=${overlay.visualViewportWidth} ` +
          `dpr=${overlay.devicePixelRatio} available=${overlay.availableWidth} ` +
          `transform=${overlay.transform} wrapper=${overlay.wrapperTransform} ` +
          `side=${overlay.side} triggerRight=${overlay.triggerRight} ` +
          `form=${overlay.form}`,
      },
    ];
  });
}

/**
 * I2, against one measured overlay.
 *
 * A menu or picker in its phone form — orz's menu sheet, `data-form="sheet"`,
 * which every one of them takes below `md` without a fine pointer, so at
 * every viewport here — is docked to the bottom edge across the whole width
 * by design. On the three edges it is docked to it is held to the viewport
 * itself rather than to 8px inside it; its free top edge keeps the 8px. And
 * the sheet a submenu's sheet has taken the place of is hidden by design, so
 * `visibility: hidden` is excused on that one, and only while it stands aside.
 */
function offViewport(overlay, viewport) {
  const docked = overlay.form === "sheet";
  const edge = docked ? 0 : EDGE_PADDING;
  const problems = [];
  if (overlay.top < EDGE_PADDING)
    problems.push(`top ${overlay.top} < ${EDGE_PADDING}`);
  if (overlay.left < edge) problems.push(`left ${overlay.left} < ${edge}`);
  if (overlay.bottom > viewport.height - edge)
    problems.push(`bottom ${overlay.bottom} > ${viewport.height - edge}`);
  if (overlay.right > viewport.width - edge)
    problems.push(`right ${overlay.right} > ${viewport.width - edge}`);
  if (overlay.visibility === "hidden" && !(docked && overlay.standsAside))
    problems.push("visibility: hidden");
  return problems;
}

/**
 * Open one overlay from one trigger at one scan position and judge all three
 * invariants. Returns a list of failures, or null when the trigger had no
 * reachable pixel here.
 *
 * `at.y` is the window's position. A sidebar trigger is reached through the
 * Details sheet, whose body is stood `at.offset` above its own foot — the same
 * offset the window stands above the document's.
 */
async function probe(page, viewport, trigger, at, how) {
  const size = `${viewport.width}×${viewport.height}`;
  let where;
  if (SIDEBAR.includes(trigger)) {
    const placed = await placeInSheet(page, at.y, at.offset);
    if (placed.why !== null) {
      return { inert: placed.why, where: `${size} y=${at.y} ${trigger}` };
    }
    where = `${size} y=${placed.windowY} sheet=${placed.top} ${trigger}`;
  } else {
    // Re-scrolled per trigger, not per position: a probe that moved the page
    // would otherwise hand the next one a baseline it never stood on, and
    // every trigger after the first would report a failure belonging to the
    // first.
    await closeSheet(page);
    const y = await evaluate(page, (to) => window.__smoke.scrollTo(to), at.y);
    where = `${size} y=${y} ${trigger}`;
  }
  const before = await evaluate(page, () => window.__smoke.position());
  const point = await evaluate(
    page,
    (name) => window.__smoke.tapPoint(name),
    trigger,
  );
  if (point === null) return null;

  const failures = [];
  await tap(page, point);
  const overlays = await settleOverlays(page, 1);
  const afterOpen = await evaluate(page, () => window.__smoke.position());

  if (overlays.length === 0) return { inert: "no overlay opened", where };
  if (afterOpen !== before) {
    failures.push(moved("I1", where, "open", before, afterOpen));
  }
  failures.push(...clipped(overlays, viewport, where));

  const here = await evaluate(page, () => window.__smoke.here());
  await closeOverlay(page, how);
  const afterClose = await positionAfterClose(page);
  if ((await evaluate(page, () => window.__smoke.here())) !== here) {
    return { inert: "the dismissal navigated", where };
  }
  // A dismissal that took the sheet down with it measured the sheet's close,
  // not the overlay's, and the position string would call it a move.
  if (
    SIDEBAR.includes(trigger) &&
    !(await evaluate(page, () => window.__smoke.sheetOpen()))
  ) {
    return { inert: "the dismissal closed the Details sheet", where };
  }
  if (afterClose !== afterOpen) {
    failures.push(moved("I3", where, "close", afterOpen, afterClose));
  }
  return { failures, where };
}

/** The submenu, which only exists once its parent menu is open. */
async function probeSubmenu(page, viewport, y, how, name = "submenu") {
  await closeSheet(page);
  const at = await evaluate(page, (to) => window.__smoke.scrollTo(to), y);
  const before = await evaluate(page, () => window.__smoke.position());
  const where = `${viewport.width}×${viewport.height} y=${at} ${name}`;
  const point = await evaluate(page, () => window.__smoke.tapPoint("comment"));
  if (point === null) return null;
  await tap(page, point);
  if ((await waitForOverlays(page, 1)).length === 0) {
    return { inert: "comment menu did not open", where };
  }

  const failures = [];
  const subPoint = await evaluate(page, () =>
    window.__smoke.tapPoint("submenu-trigger"),
  );
  if (subPoint === null) {
    await closeOverlay(page, how);
    await positionAfterClose(page);
    return { skipped: "submenu trigger out of reach", where };
  }
  await tap(page, subPoint);
  const overlays = await settleOverlays(page, 2);
  if (overlays.length < 2) {
    await closeOverlay(page, how);
    await closeOverlay(page, how);
    await positionAfterClose(page);
    return { inert: "submenu did not open", where };
  }
  const afterOpen = await evaluate(page, () => window.__smoke.position());
  if (afterOpen !== before) {
    failures.push(moved("I1", where, "open", before, afterOpen));
  }
  failures.push(...clipped(overlays, viewport, where));
  await closeOverlay(page, how);
  await closeOverlay(page, how);
  const afterClose = await positionAfterClose(page);
  if (afterClose !== afterOpen) {
    failures.push(moved("I3", where, "close", afterOpen, afterClose));
  }
  return { failures, where };
}

async function probeRoundedSubmenu(page, viewport, how) {
  await closeSheet(page);
  const y = await evaluate(page, () =>
    window.__smoke.scrollTo(window.__smoke.bottom()),
  );
  if (!(await evaluate(page, () => window.__smoke.pinComment()))) {
    return { inert: "no comment trigger to anchor", where: "submenu-rounded" };
  }
  try {
    return await probeSubmenu(page, viewport, y, how, "submenu-rounded");
  } finally {
    await evaluate(page, () => window.__smoke.unpinComment());
  }
}

/**
 * I3 with the trigger off-screen at close time — the only shape in which the
 * focus restore can move the page, and therefore the only one that tells the
 * override in DropdownMenuContent from Radix's own restore.
 */
async function probeDisplacedClose(page, viewport, how) {
  const where = `${viewport.width}×${viewport.height} displaced-close`;
  // At the foot of the document, with the sheet's body at its own foot. The
  // spacer then pushes the trigger out of the sheet body's visible box rather
  // than out of the document's, and a restore that scrolls moves that body.
  const bottom = await evaluate(page, () => window.__smoke.bottom());
  const placed = await placeInSheet(page, bottom, 0);
  if (placed.why !== null) return { inert: placed.why, where };
  // Whichever sidebar trigger this viewport can actually reach at the foot of
  // the sheet. Insisting on the status pill cost two of the three viewports
  // — and this is the one probe that tells the override from Radix's own
  // restore, so it is the last one that should go quiet.
  let name = null;
  let point = null;
  for (const candidate of SIDEBAR) {
    point = await evaluate(page, (n) => window.__smoke.tapPoint(n), candidate);
    if (point !== null) {
      name = candidate;
      break;
    }
  }
  if (name === null) {
    return { skipped: "no sidebar trigger within reach", where };
  }

  await tap(page, point);
  if ((await waitForOverlays(page, 1)).length === 0) {
    return { inert: `${name} menu did not open`, where };
  }
  const displaced = await evaluate(
    page,
    (n, pixels) => window.__smoke.displace(n, pixels),
    name,
    3000,
  );
  const before = await evaluate(page, () => window.__smoke.position());
  await closeOverlay(page, how);
  const after = await positionAfterClose(page);
  if (!displaced) return { skipped: "trigger stayed on screen", where };
  if (!(await evaluate(page, () => window.__smoke.sheetOpen()))) {
    return { inert: "the dismissal closed the Details sheet", where };
  }
  return {
    where,
    failures:
      after === before ? [] : [moved("I3", where, "close", before, after)],
  };
}

/**
 * Close a comment's menu by a tap on the title bar that floats over the page.
 * The tap is to close the menu and do nothing else: what the bar does with a
 * press is to scroll the page to its top, smoothly, so the position is read
 * once it has stopped changing rather than on the way there.
 */
async function probeTitleBarClose(page, viewport) {
  const where = `${viewport.width}×${viewport.height} title-bar-close`;
  await closeSheet(page);
  await evaluate(page, () => window.__smoke.scrollTo(window.__smoke.bottom()));
  const bar = await evaluate(page, () => window.__smoke.titleBarPoint());
  if (bar === null) return { inert: "no title bar within reach", where };
  const point = await evaluate(page, () => window.__smoke.tapPoint("comment"));
  if (point === null) return { skipped: "no comment menu in reach", where };

  const before = await evaluate(page, () => window.__smoke.position());
  await tap(page, point);
  if ((await settleOverlays(page, 1)).length === 0) {
    return { inert: "comment menu did not open", where };
  }
  if (await evaluate(page, (at) => window.__smoke.underOverlay(at), bar)) {
    await pressEscape(page);
    await positionAfterClose(page);
    return { skipped: "the menu covers the title bar", where };
  }
  await tap(page, bar);
  let after = await positionAfterClose(page);
  if (!(await evaluate(page, () => window.__smoke.settled()))) {
    await pressEscape(page);
    return { inert: "the tap on the title bar closed nothing", where };
  }
  for (let still = 0; still < 3; ) {
    await sleep(100);
    const now = await evaluate(page, () => window.__smoke.position());
    still = now === after ? still + 1 : 0;
    after = now;
  }
  return {
    where,
    failures:
      after === before ? [] : [moved("I3", where, "close", before, after)],
  };
}

/**
 * The same shape as the displaced close for the metadata dialog, whose restore is its own code rather
 * than the shared overlay one (T-430): the opener is displaced out of the
 * viewport while the dialog is up, so only a restore that scrolls can move the
 * page. A modal is graded on I3 alone — `clipped()` measures a popper against
 * the viewport, and a dialog is meant to be large.
 *
 * It looks for its own scroll position instead of taking the foot of the
 * sheet: where the section lands in the sheet's body is a layout question
 * this check has no business pinning. On its own card, too — see `seed`.
 *
 * The dialog opens over the sheet and leaves it standing, so the opener is
 * displaced inside the sheet's body, and a restore that scrolls moves that
 * body rather than the window.
 */
async function probeMetadataClose(page, target, viewport, how) {
  const where = `${viewport.width}×${viewport.height} metadata-close`;
  await page.cdp.send(
    "Page.navigate",
    {
      url: `${target.url}/projects/${target.slug}/issues/${target.metadataNumber}`,
    },
    page.sessionId,
  );
  // Not `ready()`: this card has no comments, so no comment menu either.
  const deadline = Date.now() + 30000;
  while (
    (await evaluate(
      page,
      () => document.querySelector('button[aria-label="Details"]') !== null,
    )) !== true
  ) {
    if (Date.now() > deadline)
      return { inert: "the metadata card never rendered", where };
    await sleep(200);
  }
  // This card lands at its foot and is held there too, and the search below
  // positions itself with `scrollTo` just as the scan does.
  await settle(page);
  const bottom = await evaluate(page, () => window.__smoke.bottom());
  const placed = await placeInSheet(page, bottom, 0);
  if (placed.why !== null) return { inert: placed.why, where };
  if (!(await evaluate(page, () => window.__smoke.has("metadata")))) {
    return { inert: "the metadata block never rendered in the sheet", where };
  }
  const foot = await evaluate(page, () => window.__smoke.sheetBottom());
  let point = null;
  for (let offset = 0; offset <= 1200; offset += 100) {
    await evaluate(
      page,
      (to) => window.__smoke.scrollSheetTo(to),
      Math.max(0, foot - offset),
    );
    point = await evaluate(page, () => window.__smoke.tapPoint("metadata"));
    if (point !== null) break;
  }
  if (point === null) return { skipped: "metadata block out of reach", where };

  await tap(page, point);
  if ((await waitForOverlays(page, 1)).length === 0) {
    return { inert: "the metadata dialog did not open", where };
  }
  const displaced = await evaluate(
    page,
    (pixels) => window.__smoke.displace("metadata", pixels),
    3000,
  );
  const before = await evaluate(page, () => window.__smoke.position());
  await closeOverlay(page, how);
  const after = await positionAfterClose(page);
  if (!displaced) return { skipped: "the block stayed on screen", where };
  if (!(await evaluate(page, () => window.__smoke.sheetOpen()))) {
    return { inert: "the dismissal closed the Details sheet", where };
  }
  return {
    where,
    failures:
      after === before ? [] : [moved("I3", where, "close", before, after)],
  };
}

// ------------------------------------------------------------------- one pass

async function runPass(
  page,
  target,
  opts,
  { stopWhen = null, limit = Number.POSITIVE_INFINITY } = {},
) {
  // `skipped` is the honest one — no pixel of the trigger was inside the
  // viewport, so a finger could not have started this. `inert` is the
  // suspicious one: the tap landed on the trigger and nothing opened, which
  // means the check measured nothing and must not read as a pass.
  const tally = {
    checks: 0,
    skipped: 0,
    inert: [],
    failures: [],
    known: [],
    // Per trigger, because a total cannot say which surface stopped being
    // measured: dropping one trigger moves its samples into `skipped`, and
    // both counts stay plausible.
    byTrigger: {},
    // Which KNOWN_FAILURES entries this run actually saw. One that saw nothing
    // is stale, and the run says so rather than carrying it another year.
    matched: new Set(),
  };
  const record = (name, result) => {
    tally.byTrigger[name] ??= { checks: 0, skipped: 0, inert: 0 };
    const seen = tally.byTrigger[name];
    if (result === null || result.skipped) {
      tally.skipped++;
      seen.skipped++;
    } else if (result.inert) {
      tally.inert.push(`${result.where}: ${result.inert}`);
      seen.inert++;
    } else {
      seen.checks++;
      tally.checks++;
      for (const failure of result.failures) {
        recordFailure(tally, failure);
      }
    }
  };
  const fallbacksBefore = escapeFallbacks;
  /**
   * Fault passes stop at the failure they were seeded to cause, not at any;
   * the slow-motion pass stops at `limit` checks, each of them seconds long.
   */
  const done = () =>
    (stopWhen !== null && tally.failures.some(stopWhen)) ||
    tally.checks >= limit;

  for (const viewport of VIEWPORTS) {
    await page.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 0,
        mobile: true,
      },
      page.sessionId,
    );
    await page.cdp.send(
      "Emulation.setTouchEmulationEnabled",
      { enabled: true, maxTouchPoints: 1 },
      page.sessionId,
    );

    await page.cdp.send(
      "Page.navigate",
      { url: `${target.url}/projects/${target.slug}/issues/${target.number}` },
      page.sessionId,
    );
    const deadline = Date.now() + 30000;
    while (!(await evaluate(page, () => window.__smoke?.ready() ?? false))) {
      if (Date.now() > deadline) {
        const state = await evaluate(page, () => ({
          url: location.href,
          title: document.title,
          helper: typeof window.__smoke,
          details:
            document.querySelector('button[aria-label="Details"]') !== null,
          missing: window.__smoke?.missing(["comment"]),
        }));
        throw new Error(
          `the issue page never rendered: ${JSON.stringify(state)}`,
        );
      }
      await sleep(200);
    }
    await settle(page);
    // The sidebar's triggers, asked of the sheet once up front, for the
    // reason `ready()` gives.
    const unopened = await openSheet(page);
    if (unopened !== null) throw new Error(unopened);
    const missing = await evaluate(
      page,
      (names) => window.__smoke.missing(names),
      SIDEBAR,
    );
    if (missing.length > 0) {
      throw new Error(
        `the Details sheet never rendered: missing ${missing.join(", ")}`,
      );
    }

    const bottom = await evaluate(page, () => window.__smoke.bottom());
    const positions = [];
    for (let offset = 0; offset <= opts.scanHeight; offset += opts.scanStep) {
      positions.push({ y: Math.max(0, bottom - offset), offset });
    }

    for (const at of positions) {
      for (const trigger of [...SIDEBAR, "comment"]) {
        record(trigger, await probe(page, viewport, trigger, at, opts.close));
        if (done()) return tally;
      }
      record("submenu", await probeSubmenu(page, viewport, at.y, opts.close));
      if (done()) return tally;
    }

    if (viewport.width === 360 && viewport.height === 640) {
      record(
        "submenu-rounded",
        await probeRoundedSubmenu(page, viewport, opts.close),
      );
      if (done()) return tally;
    }

    record(
      "displaced-close",
      await probeDisplacedClose(page, viewport, opts.close),
    );
    if (done()) return tally;

    record("title-bar-close", await probeTitleBarClose(page, viewport));
    if (done()) return tally;

    // Last in the viewport, because it navigates away from the scanned card.
    record(
      "metadata-close",
      await probeMetadataClose(page, target, viewport, opts.close),
    );
    if (done()) return tally;
  }

  tally.escapeFallbacks = escapeFallbacks - fallbacksBefore;
  return tally;
}

/**
 * Install the helpers, plus a fault's or SLOW_MOTION's `inject` when one is
 * given, before every document.
 */
async function arm(page, inject) {
  for (const id of page.injected ?? []) {
    await page.cdp.send(
      "Page.removeScriptToEvaluateOnNewDocument",
      { identifier: id },
      page.sessionId,
    );
  }
  page.injected = [];
  const sources = [`(${pageHelpers.toString()})()`];
  // A document-start script runs before the parser has made <html>, so an
  // injection that touches the DOM at once throws and installs nothing —
  // silently, and the run then reads as a clean pass. Hold each one until
  // there is a document. pageHelpers only defines a global, so it needs no
  // such wait.
  if (inject) {
    sources.push(
      `(() => { const run = ${inject.toString()};
         if (document.readyState === "loading")
           document.addEventListener("DOMContentLoaded", run, { once: true });
         else run(); })()`,
    );
  }
  for (const source of sources) {
    const { identifier } = await page.cdp.send(
      "Page.addScriptToEvaluateOnNewDocument",
      { source },
      page.sessionId,
    );
    page.injected.push(identifier);
  }
}

function report(label, tally) {
  console.log(
    `${label}: ${tally.checks} checks, ${tally.skipped} out of reach, ` +
      `${tally.inert.length} opened nothing, ${tally.failures.length} failures` +
      (tally.known.length > 0 ? `, ${tally.known.length} known` : ""),
  );
  const perTrigger = Object.entries(tally.byTrigger)
    .map(([name, t]) => `${name} ${t.checks}/${t.checks + t.skipped + t.inert}`)
    .join("  ");
  if (perTrigger !== "") console.log(`  checked  ${perTrigger}`);
  for (const failure of tally.failures)
    console.log(`  ${failure.key}: ${failure.detail}`);
  for (const known of tally.known)
    console.log(`  known ${known.key}: ${known.detail} — ${known.why}`);
  for (const inert of tally.inert) console.log(`  ? ${inert}`);
  if (tally.escapeFallbacks > 0)
    console.log(
      `  ${tally.escapeFallbacks} closes found no clear point outside and pressed Escape`,
    );
  return tally;
}

/**
 * Triggers that came back under their floor. Only meaningful on a full default
 * scan; anything narrower is measuring less by request.
 */
function underFloor(tally, opts) {
  if (opts.seedFault !== null) return [];
  if (
    opts.scanHeight !== DEFAULTS.scanHeight ||
    opts.scanStep !== DEFAULTS.scanStep
  ) {
    return [];
  }
  return Object.entries(MIN_CHECKS)
    .filter(([name, floor]) => (tally.byTrigger[name]?.checks ?? 0) < floor)
    .map(
      ([name, floor]) =>
        `${name}: ${tally.byTrigger[name]?.checks ?? 0} checks, floor ${floor}`,
    );
}

function reportFloors(tally, opts) {
  const short = underFloor(tally, opts);
  for (const line of short) console.log(`coverage below its floor — ${line}`);
  return short.length === 0;
}

/** Entries that saw nothing this run, which is a failure of the list itself. */
function stale(tally) {
  return KNOWN_FAILURES.filter((entry) => !tally.matched.has(entry));
}

function reportStale(tally) {
  const gone = stale(tally);
  for (const entry of gone) {
    console.log(
      `stale known failure, delete it: ${entry.name} — ${entry.retire}`,
    );
  }
  return gone.length === 0;
}

/**
 * Replays T-468's last readings through the same classifier and retirement
 * check. Its entry is gone since @orz/ui rounds a menu's collision edges
 * (UI-291), so the 0.03125px it tolerated has to fail I2 again.
 */
function selfTestReadings() {
  const viewport = { width: 360, height: 640 };
  const reading = {
    slot: "dropdown-menu-sub-content",
    top: 195,
    left: 216,
    bottom: 235,
    right: 352.03125,
    width: 136.03125,
    height: 40,
    visibility: "visible",
    devicePixelRatio: 1,
    innerWidth: 360,
    visualViewportWidth: 360,
    availableWidth: "136.03125px",
    transform: "none",
    wrapperTransform: "matrix(1, 0, 0, 1, 216, 195)",
    side: "right",
    triggerRight: 215.96875,
  };
  const repaired = { right: 352, width: 136 };
  const cases = [
    ["bad: T-468's residual", {}, viewport, 1, 0, 0],
    ["good: right edge repaired", repaired, viewport, 0, 0, 0],
    ["bad: another edge", { ...repaired, top: 7 }, viewport, 1, 0, 0],
    ["bad: hidden", { ...repaired, visibility: "hidden" }, viewport, 1, 0, 0],
  ];
  let passed = true;
  for (const [name, patch, size, unexpected, known, obsolete] of cases) {
    const tally = { failures: [], known: [], matched: new Set() };
    for (const failure of clipped(
      [{ ...reading, ...patch }],
      size,
      `${size.width}×${size.height} y=3886 submenu-rounded`,
    ))
      recordFailure(tally, failure);
    const fresh = reportStale(tally);
    const held =
      tally.failures.length === unexpected &&
      tally.known.length === known &&
      Number(!fresh) === obsolete;
    const exit = tally.failures.length === 0 && fresh ? 0 : 1;
    console.log(
      `${held ? "ok" : "FAIL"} reading ${name}: ${tally.failures.length} unexpected, ` +
        `${tally.known.length} known, ${stale(tally).length} stale; run would exit ${exit}`,
    );
    for (const failure of tally.failures) console.log(`  ${failure.detail}`);
    passed &&= held;
  }
  return passed ? 0 : 1;
}

// ----------------------------------------------------------------------- main

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selfTestReadings) return selfTestReadings();
  let stack = null;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "overlay-smoke-",
      keep: opts.keep,
      serverPort: opts.serverPort,
      webPort: opts.webPort,
    });
    const seeded = await seed(stack.serverPort);

    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const context = await browser.newContext();
    const equals = seeded.cookie.indexOf("=");
    const page = await context.newPage({
      cookie: {
        name: seeded.cookie.slice(0, equals),
        value: seeded.cookie.slice(equals + 1),
        domain: "127.0.0.1",
        path: "/",
      },
    });
    const url = stack.webUrl;
    const target = {
      url,
      slug: seeded.slug,
      number: seeded.number,
      metadataNumber: seeded.metadataNumber,
    };
    console.log(
      `issue ${seeded.slug}#${seeded.number} on ${seeded.status}, web ${url}, ` +
        `scan ${opts.scanHeight}px up in ${opts.scanStep}px steps, ` +
        `closing by ${opts.close === "outside" ? "a tap outside" : "Escape"}`,
    );

    if (!opts.selfTest) {
      await arm(page, opts.seedFault && FAULTS[opts.seedFault].inject);
      const tally = report(
        opts.seedFault ? `fault:${opts.seedFault}` : "clean",
        await runPass(page, target, opts),
      );
      // Faults deliberately change the fingerprint; only clean readings can
      // establish that a known failure has actually been repaired.
      const fresh = opts.seedFault !== null || reportStale(tally);
      const covered = reportFloors(tally, opts);
      if (tally.inert.length > 0 || !fresh || !covered) return 1;
      if (opts.seedFault === null) return tally.failures.length === 0 ? 0 : 1;
      const invariant = FAULTS[opts.seedFault].invariant;
      const bit = tally.failures.some((f) => f.invariant === invariant);
      if (!bit)
        console.log(`the ${opts.seedFault} fault broke no ${invariant}`);
      return bit ? 0 : 1;
    }
    if (selfTestReadings() !== 0) return 1;

    await arm(page, null);
    const clean = report("clean", await runPass(page, target, opts));

    // A failure the clean run already had proves nothing about the fault, so
    // each fault pass has to produce one the clean run did not — otherwise a
    // pre-existing breakage would sign off the check on the fault's behalf.
    // Keyed on what failed and where, never on the numbers: a clipped overlay
    // measures -76px on one run and -78px on the next, and a string compare
    // would read that jitter as a brand-new failure and sign the fault off.
    // Tolerated failures count as pre-existing too: a fault must not be signed
    // off by something the tree was already doing, listed or not.
    const already = new Set(
      [...clean.failures, ...clean.known].map((failure) => failure.key),
    );
    const isNew = (invariant) => (failure) =>
      failure.invariant === invariant && !already.has(failure.key);

    const faulted = {};
    for (const [fault, { invariant, stops }] of Object.entries(FAULTS)) {
      await arm(page, FAULTS[fault].inject);
      const stopWhen =
        stops === undefined
          ? isNew(invariant)
          : (failure) => isNew(invariant)(failure) && stops(failure);
      faulted[fault] = report(
        `fault:${fault}`,
        await runPass(page, target, opts, { stopWhen }),
      );
    }

    // Six: at 412×915, the size T-841 was reported at, the six triggers at
    // the foot of the page all open a sheet.
    const SLOW_CHECKS = 6;
    longestAnimationWait = 0;
    await arm(page, SLOW_MOTION.inject);
    const slow = report(
      "slow motion",
      await runPass(page, target, opts, { limit: SLOW_CHECKS }),
    );
    const slowWait = Math.round(longestAnimationWait);

    const verdicts = [
      ["clean run is green", clean.failures.length === 0],
      ["every known failure still happens", reportStale(clean)],
      ["every trigger met its coverage floor", reportFloors(clean, opts)],
      ["clean run measured something", clean.checks > 0],
      ["every clean tap opened its overlay", clean.inert.length === 0],
      [
        "fault:scroll breaks I1 anew",
        faulted.scroll.failures.some(isNew("I1")),
      ],
      [
        "fault:geometry breaks I2 anew",
        faulted.geometry.failures.some(isNew("I2")),
      ],
      // Keyed on the metadata sample rather than on I3 at large: the fault
      // reaches every restore on the page, and a menu going red would sign
      // this one off without the dialog's own restore ever being graded.
      [
        "fault:restore-scrolls breaks I3 at the metadata dialog anew",
        faulted["restore-scrolls"].failures.some(
          (failure) =>
            isNew("I3")(failure) && failure.key.includes("metadata-close"),
        ),
      ],
      [
        "fault:title-bar-live breaks I3 at the title bar anew",
        faulted["title-bar-live"].failures.some(
          (failure) =>
            isNew("I3")(failure) && failure.key.includes("title-bar-close"),
        ),
      ],
      [
        `slow motion is green over ${SLOW_CHECKS} checks`,
        slow.checks >= SLOW_CHECKS &&
          slow.failures.length === 0 &&
          slow.inert.length === 0,
      ],
      // Half the slowed 2s. Unslowed, the longest wait is the 100ms entry
      // plus two frames.
      [
        `slow motion reached the overlays — longest wait ${slowWait}ms, needs 1000ms`,
        slowWait >= 1000,
      ],
    ];
    console.log("");
    for (const [what, held] of verdicts)
      console.log(`${held ? "ok  " : "FAIL"} ${what}`);
    return verdicts.every(([, held]) => held) ? 0 : 1;
  } finally {
    await stack?.cleanup();
  }
}
async function main() {
  try {
    return await run();
  } catch (error) {
    console.error(`overlay-viewport-smoke: ${error.stack ?? error}`);
    return 2;
  }
}

process.exitCode = await main();
