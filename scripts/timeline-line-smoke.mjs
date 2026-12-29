#!/usr/bin/env node
/**
 * The line down a card's timeline (T-1161), which only a layout can check:
 * the avatar of whoever did something, the icons of what they did and the line
 * between them have one middle, the names and the words beside them one edge,
 * from the card's own text to its last comment; the line stops short of an
 * icon by as much over it as under it, goes behind a comment's card and ends
 * at the last thing done; a strip has room for a long name on a window 320px
 * wide, a comment that an address names is not under the strip of its run,
 * and the line and the strip are there to be seen on a page that is black.
 * A comment's own head gives way to the strip where the two have the author at
 * one place, so that nothing jumps, and the strip stays to the end of the run;
 * and what the keyboard goes back to is not under it. The box round a row that
 * an address names has room after the time, and moves nothing (T-1184). Every
 * time down the page ends where the words of a card do, with nothing after it
 * and on the baseline of the name before it; on a phone the time is what opens
 * a menu, there under a finger, and no button is drawn beside it (T-1275). The
 * page fades out under the title and the strips little by
 * little, not over a head that is being taken over, and not at all where
 * nothing has gone under (T-1198). The mark that says which agent it was does
 * not cut the tails off the letters of its name (T-1213). A reference to a
 * card is blue in a text alone: in a row of the timeline and beside it the
 * words are in the page's own ink, and all of them can be read at rest, under
 * a pointer and held down (T-1223). The time and the menu in the first line of
 * a comment that follows another can be pressed wherever they are, whatever
 * the comment opens with (T-1230). The bar that comes to selected text stands
 * under its last letter and points at it, one box with nothing solid in it, and
 * on a phone it is in the middle of the window's foot (T-1277). It comes to a
 * card's own text picked whole by three clicks, whose end is past the text, and
 * in a table on a phone no word of what stands in for a picture is broken that
 * has room in one line (T-1288).
 *
 * In Luna Desk too, whose rows and faces have sizes of their own.
 *
 * Every case runs once as the page is, and once more for each fault, which
 * takes away what keeps it and has to turn it red.
 *
 * Usage: node scripts/timeline-line-smoke.mjs [--only <regex>] [--keep] [--help]
 * Requires the same installed dependencies, Node 24+, flock and CHROMIUM
 * (default /usr/bin/chromium) as the other browser smokes.
 * Exit: 0 every case as expected; 1 an assertion; 2 the infrastructure failed.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    only: { type: "string", default: "." },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const SLUG = "line";
/** Half a device pixel at the density the pages are drawn at. */
const TOLERANCE = 0.25;
/** What the line stops short of an icon by, over it and under it. */
const AIR = 3;
const LONG_NAME = "an-agent-with-a-name-of-32-chars";

const PLACES = {
  desk: { width: 1280, height: 900 },
  phone: { width: 390, height: 800, mobile: true },
  narrow: { width: 320, height: 640, mobile: true },
  luna: { width: 1280, height: 900, theme: { theme: "luna-desk" } },
};
/** Where a groove's own ground is told from the page's, and where it is not. */
const LOOKS = {
  light: { mode: "light" },
  dark: { mode: "dark" },
  black: { mode: "dark", amoled: true },
};

/** Where everything that has a place on the line stands, from the list's edge. */
function measure() {
  const list = document.querySelector(".todou-timeline");
  const edge = list.getBoundingClientRect().x;
  const at = (el) => {
    const r = el.getBoundingClientRect();
    return { from: r.x - edge, middle: r.x + r.width / 2 - edge };
  };
  const all = (selector) =>
    [...document.querySelectorAll(selector)].map((el) => at(el));
  const pieces = [];
  const units = [...list.querySelectorAll(".todou-timeline-unit")];
  for (const unit of units.filter((el) => el.dataset.runMark)) {
    const box = unit.getBoundingClientRect();
    const piece = (which) => {
      const style = getComputedStyle(unit, which);
      if (style.content === "none") return null;
      const top = box.y + Number.parseFloat(style.top);
      return {
        middle:
          box.x +
          Number.parseFloat(style.left) +
          Number.parseFloat(style.width) / 2 -
          edge,
        top,
        bottom: top + Number.parseFloat(style.height),
      };
    };
    const thing = unit
      .querySelector(
        unit.dataset.runMark === "card"
          ? ".todou-comment"
          : ":is(.todou-event-head-row-icon, .todou-action-item-icon) svg",
      )
      .getBoundingClientRect();
    pieces.push({
      mark: unit.dataset.runMark,
      ends: "runEnds" in unit.dataset,
      over: piece("::before"),
      under: piece("::after"),
      thing: { top: thing.top, bottom: thing.bottom },
      unit: { top: box.top, bottom: box.bottom },
    });
  }
  return {
    faces: {
      strip: all(".todou-timeline-run-strip .orz-avatar"),
      alone: all('[data-run="alone"] .todou-user-chip--hung .orz-avatar'),
      card: all(".todou-comment-head .orz-avatar"),
    },
    icons: all(
      '[data-run="in"] > :is(.todou-event-head-row-icon, .todou-action-item-icon) svg',
    ),
    words: all(
      '.todou-user-chip--hung .todou-user-chip-name, [data-run="in"] > .todou-event-head-row-sentence, [data-run="in"] .todou-action-item-body',
    ),
    pieces,
  };
}

const round = (n) => Math.round(n * 100) / 100;

async function oneMiddle(page) {
  const { faces, icons, words, pieces } = await evaluate(page, measure);
  const lines = pieces.flatMap(({ over, under }) =>
    [over, under].filter(Boolean),
  );
  const middles = [...Object.values(faces).flat(), ...icons, ...lines].map(
    ({ middle }) => middle,
  );
  const starts = words.map(({ from }) => from);
  const spread = (all) => round(Math.max(...all) - Math.min(...all));
  // Of each kind there is something to compare, or the seed has changed.
  const seen = {
    strips: faces.strip.length,
    alone: faces.alone.length,
    cards: faces.card.length,
    icons: icons.length,
    words: words.length,
  };
  return {
    ok:
      spread(middles) <= TOLERANCE &&
      spread(starts) <= TOLERANCE &&
      seen.strips >= 2 &&
      seen.alone >= 2 &&
      seen.cards >= 3 &&
      seen.icons >= 5,
    saw: {
      middle: round(middles[0]),
      off: spread(middles),
      words: round(starts[0]),
      wordsOff: spread(starts),
      ...seen,
    },
  };
}

async function lineIsWhole(page) {
  const { pieces } = await evaluate(page, measure);
  const wrong = [];
  const near = (a, b) => Math.abs(a - b) <= 0.75;
  pieces.forEach(({ mark, ends, over, under, thing, unit }, i) => {
    if (mark === "icon") {
      if (!near(thing.top - over.bottom, AIR))
        wrong.push(`${i}: ${round(thing.top - over.bottom)} over its icon`);
      if (!ends && !near(under.top - thing.bottom, AIR))
        wrong.push(`${i}: ${round(under.top - thing.bottom)} under its icon`);
    } else if (!ends && !near(under.top, thing.bottom)) {
      wrong.push(`${i}: ${round(under.top - thing.bottom)} from its card`);
    }
    // From one unit into the next without a gap.
    if (!ends && !near(under.bottom, unit.bottom))
      wrong.push(`${i}: ${round(unit.bottom - under.bottom)} short of its end`);
    if (ends && under !== null) wrong.push(`${i}: goes on past the last`);
  });
  const cards = pieces.filter(({ mark }) => mark === "card").length;
  return {
    ok: wrong.length === 0 && pieces.length >= 8 && cards >= 3,
    saw: { pieces: pieces.length, cards, wrong },
  };
}

async function longName(page) {
  const saw = await evaluate(page, () => {
    const clashes = [];
    for (const strip of document.querySelectorAll(
      ".todou-timeline-run-strip",
    )) {
      const box = strip.getBoundingClientRect();
      const parts = [...strip.children].map((el) => el.getBoundingClientRect());
      parts.forEach((part, i) => {
        const before = parts[i - 1];
        if (before && part.left < before.right - 0.5)
          clashes.push(Math.round(before.right - part.left));
      });
      const last = parts.at(-1);
      if (last.right > box.right + 0.5)
        clashes.push(Math.round(last.right - box.right));
    }
    return {
      clashes,
      wider: document.documentElement.scrollWidth - innerWidth,
      names: [
        ...document.querySelectorAll(
          ".todou-timeline-run-strip .todou-user-chip-name",
        ),
      ].map((el) => el.textContent),
    };
  });
  return {
    ok:
      saw.clashes.length === 0 &&
      saw.wider <= 0 &&
      saw.names.some((name) => name.length === 32),
    saw,
  };
}

async function clearOfTheStrip(page, at) {
  await sleep(1200);
  const saw = await evaluate(
    page,
    (id) => {
      const comment = document.getElementById(id);
      // The strip of its own run: the one before stands behind the title.
      let head = comment.closest(".todou-timeline-unit");
      while (!head.hasAttribute("data-run-head")) head = head.previousSibling;
      return {
        top: Math.round(comment.getBoundingClientRect().top),
        // To the foot of the fade that hangs from it.
        strip: Math.round(
          head.firstElementChild.lastElementChild.getBoundingClientRect()
            .bottom,
        ),
        taller: comment.offsetHeight > innerHeight,
      };
    },
    `comment-${at.tall}`,
  );
  return {
    ok: saw.taller && saw.top >= saw.strip && saw.top < saw.strip + 40,
    saw,
  };
}

/** Where each time on the page ends, and what is about it. */
function measureTimes() {
  const lines = [...document.querySelectorAll(".todou-comment-body p")];
  // The words of a comment: Luna Desk's description has a frame of its own.
  const words = Math.max(
    ...lines
      .filter((p) => p.closest(".todou-comment"))
      .map((p) => p.getBoundingClientRect().right),
  );
  const baseline = (el) => {
    const mark = document.createElement("i");
    mark.style.cssText = "display:inline-block;width:0;height:0";
    el.append(mark);
    const { bottom } = mark.getBoundingClientRect();
    mark.remove();
    return bottom;
  };
  const kinds = {
    description: ".todou-issue-description .todou-comment-head",
    head: ".todou-comment .todou-comment-head",
    corner: ".todou-comment-corner",
    strip: ".todou-timeline-run-strip",
    row: ".todou-event-head-row",
    action: ".todou-action-item",
  };
  const saw = { short: {}, after: [], off: [], icons: 0, count: {} };
  for (const [kind, selector] of Object.entries(kinds)) {
    const places = [...document.querySelectorAll(selector)];
    saw.count[kind] = places.length;
    for (const place of places) {
      // A strip's two are one range, which ends in its last.
      const time = [...place.querySelectorAll("time")].at(-1);
      const box = (
        time.closest(".todou-timeline-run-span") ?? time
      ).getBoundingClientRect();
      const short = Math.round((words - box.right) * 100) / 100;
      if (short !== 0) saw.short[`${kind} ${time.textContent}`] = short;
      for (const el of place.querySelectorAll("a, button, svg")) {
        const { left, width } = el.getBoundingClientRect();
        if (width > 0 && left >= box.right) saw.after.push(kind);
      }
      if (
        place.matches(
          ":is(.todou-comment-head, .todou-comment-corner, .todou-action-item)",
        )
      )
        saw.icons += [...place.querySelectorAll("button")].filter(
          (el) =>
            el.querySelector("svg") &&
            el.offsetWidth > 0 &&
            // Who it was, and no thing to do.
            !el.matches(".todou-agent-badge"),
        ).length;
      const name = place.querySelector(".todou-user-chip-name");
      if (name === null) continue;
      const off = baseline(name) - baseline(time);
      // Under the name, where the two have no room beside each other.
      if (off > -15 && Math.abs(off) > 0.25) saw.off.push(`${kind} ${off}`);
    }
  }
  return saw;
}

async function timesOnOneLine(page) {
  const phone = await evaluate(page, () => innerWidth < 640);
  if (phone) {
    // A button there is orz's for a finger, which has no baseline.
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "coarse" },
        { name: "hover", value: "none" },
      ],
    });
    await sleep(100);
  }
  const saw = await evaluate(page, measureTimes);
  if (phone) {
    // In a head, in a corner and in a row.
    saw.opened = [];
    for (const place of [
      ".todou-issue-description .todou-comment-head",
      ".todou-comment-corner",
      ".todou-action-item",
    ]) {
      const at = await evaluate(
        page,
        async (place) => {
          const time = document.querySelector(`${place} time`);
          time.scrollIntoView({ block: "center", behavior: "instant" });
          await new Promise((done) => setTimeout(done, 200));
          const box = time.getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        },
        place,
      );
      for (const type of ["mousePressed", "mouseReleased"])
        await page.send("Input.dispatchMouseEvent", {
          type,
          ...at,
          button: "left",
          clickCount: 1,
        });
      await sleep(500);
      saw.opened.push(
        await evaluate(page, () => {
          const menu = document.querySelector('[role="menu"]');
          const sheet = menu?.closest('[role="dialog"]') ?? menu;
          const named = sheet?.getAttribute("aria-labelledby");
          return (
            document.getElementById(named)?.textContent ??
            sheet?.getAttribute("aria-label") ??
            ""
          );
        }),
      );
      await page.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await sleep(400);
    }
  }
  const { count } = saw;
  return {
    ok:
      Object.keys(saw.short).length === 0 &&
      saw.after.length === 0 &&
      saw.off.length === 0 &&
      (phone
        ? saw.icons === 0 &&
          saw.opened.join() ===
            "Description actions,Comment actions,Comment actions"
        : saw.icons > 0) &&
      count.description === 1 &&
      Math.min(count.head, count.corner, count.strip, count.row) >= 2 &&
      count.action >= 1,
    saw,
  };
}

async function roomInTheBox(page, at) {
  const saw = await evaluate(
    page,
    (id) => {
      const landed = document.getElementById(id);
      const flashed = landed.classList.contains("anchor-flash");
      const time = (el) =>
        el.querySelector("time").getBoundingClientRect().right;
      // The action it is on, and an event's row, which is boxed as it is.
      const event = [
        ...document.querySelectorAll(".todou-event-head-row"),
      ].find((el) => el.querySelector("time"));
      const rows = [landed, event].map((el) => {
        el.classList.remove("anchor-flash");
        const still = time(el);
        el.classList.add("anchor-flash");
        return {
          room: el.getBoundingClientRect().right - time(el),
          moved: time(el) - still,
        };
      });
      const wider = document.documentElement.scrollWidth - innerWidth;
      return { flashed, rows, wider };
    },
    `comment-${at.act}`,
  );
  return {
    ok:
      saw.flashed &&
      saw.rows.every(
        ({ room, moved }) => room >= 8 && Math.abs(moved) <= TOLERANCE,
      ) &&
      saw.wider <= 0,
    saw,
  };
}

/** What the line and the strip are drawn as, against the page beside them. */
async function seen(page) {
  const at = await evaluate(page, () => {
    const unit = document.querySelector("[data-run-mark][data-run-starts]");
    unit.scrollIntoView({ block: "center" });
    const line = getComputedStyle(unit, "::before");
    const box = unit.getBoundingClientRect();
    const x = box.x + Number.parseFloat(line.left) + 1;
    // Between the strip and the first icon.
    const y = box.y + Number.parseFloat(line.height) - 2;
    // The strip lies over the head of the unit.
    return {
      line: [x, y],
      beside: [x - 8, y],
      strip: [box.x + box.width / 2, box.y + 4],
    };
  });
  await sleep(300);
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  const drawn = await evaluate(
    page,
    async (src, points) => {
      const image = new Image();
      image.src = `data:image/png;base64,${src}`;
      await image.decode();
      const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
      g.drawImage(image, 0, 0);
      const colour = ([x, y]) =>
        [
          ...g.getImageData(x * devicePixelRatio, y * devicePixelRatio, 1, 1)
            .data,
        ].slice(0, 3);
      return Object.fromEntries(
        Object.entries(points).map(([name, point]) => [name, colour(point)]),
      );
    },
    data,
    at,
  );
  const luminance = (rgb) =>
    rgb
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => {
    const [more, less] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return round((more + 0.05) / (less + 0.05));
  };
  const line = ratio(drawn.line, drawn.beside);
  const strip = ratio(drawn.strip, drawn.beside);
  // As quiet as a groove, by the user's word: seen, and no more than that.
  return {
    ok: line >= 1.1 && line <= 1.6 && strip >= 1.05,
    saw: { line, strip, ...drawn },
  };
}

/**
 * A page scrolled over the first comment of a run a pixel at a time, from
 * where its head is whole until the strip has taken that one's place.
 */
async function handsOver(page) {
  const saw = await evaluate(page, async () => {
    const drawn = () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
    const unit = [...document.querySelectorAll('[data-run-mark="card"]')].find(
      (el) => el.querySelector(".todou-comment-head"),
    );
    let head = unit;
    while (!head.hasAttribute("data-run-head")) head = head.previousSibling;
    const strip = head.querySelector(".todou-timeline-run-strip");
    const names = (el) => {
      const face = el.querySelector(".orz-avatar").getBoundingClientRect();
      const name = el
        .querySelector(".todou-user-chip-name")
        .getBoundingClientRect();
      return [face.x, face.y, name.x, name.y];
    };
    const seen = () => getComputedStyle(strip).visibility === "visible";
    // Both ways once, so that a header that hides on scroll has settled.
    scrollTo(0, unit.getBoundingClientRect().top + scrollY - 260);
    await drawn();
    const early = seen();
    let before = names(unit);
    for (let i = 0; i < 260 && !seen(); i++) {
      before = names(unit);
      scrollBy(0, 1);
      await drawn();
    }
    if (!seen()) return { early, never: true };
    const after = names(strip);
    // The run's last row still under it, the strip is still there.
    const run = head.getBoundingClientRect();
    const held = strip.getBoundingClientRect().top;
    scrollBy(0, run.bottom - held - 60);
    await drawn();
    const late = seen() && strip.getBoundingClientRect().top - held;
    scrollBy(0, -run.height);
    await drawn();
    return {
      early,
      moves: after.map((v, i) => Math.round((v - before[i]) * 100) / 100),
      late,
      back: seen(),
    };
  });
  return {
    ok:
      saw.early === false &&
      saw.never !== true &&
      // A pixel is what the page was scrolled by.
      saw.moves.every((by) => Math.abs(by) <= 1.1) &&
      saw.late !== false &&
      Math.abs(saw.late) <= 1 &&
      saw.back === false,
    saw,
  };
}

/** How strong the fades are as a card's own head goes by, a pixel at a time. */
async function fades(page) {
  const saw = await evaluate(page, async () => {
    const drawn = () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
    const title = document.querySelector(".todou-issue-return-row-edge > *");
    const strength = (edge) => {
      const style = getComputedStyle(edge);
      return style.visibility === "hidden" || style.backgroundImage === "none"
        ? 0
        : Number(style.opacity);
    };
    const all = [...document.querySelectorAll("[data-pinned-edge]")];
    scrollTo(0, 0);
    await new Promise((done) => setTimeout(done, 400));
    const atTheTop = all.filter((edge) => strength(edge) > 0).length;
    const unit = [...document.querySelectorAll('[data-run-mark="card"]')].find(
      (el) => el.querySelector(".todou-comment-head"),
    );
    let head = unit;
    while (!head.hasAttribute("data-run-head")) head = head.previousSibling;
    const strip = head.firstElementChild.lastElementChild;
    const by = () =>
      head.getBoundingClientRect().top - title.getBoundingClientRect().top;
    // Twice, as the header of a phone goes on the way down.
    for (let i = 0; i < 2; i++) {
      scrollBy(0, by() - 40);
      await new Promise((done) => setTimeout(done, 400));
    }
    const far = strength(title);
    let before = far;
    let step = 0;
    for (let i = 0; i < 120 && !head.hasAttribute("data-standing"); i++) {
      const was = strength(title);
      scrollBy(0, 1);
      await drawn();
      if (head.hasAttribute("data-standing")) break;
      before = strength(title);
      step = Math.max(step, Math.abs(before - was));
    }
    const after = strength(strip);
    scrollBy(0, 24);
    await drawn();
    return {
      atTheTop,
      far,
      before,
      after,
      step: Math.round(step * 100) / 100,
      whole: strength(strip),
    };
  });
  return {
    ok:
      saw.atTheTop === 0 &&
      saw.far === 1 &&
      saw.before <= 0.1 &&
      saw.after <= 0.1 &&
      saw.step <= 0.12 &&
      saw.whole === 1,
    saw,
  };
}

/**
 * The focus sent to a link that lies under the strip, where the browser takes
 * it for one in plain view: it only knows of what is pinned to the window.
 */
async function focusIsClear(page) {
  const saw = await evaluate(page, async () => {
    const link = document.querySelector('a[href="https://example.com/back"]');
    const still = () => new Promise((done) => setTimeout(done, 400));
    let head = link.closest(".todou-timeline-unit");
    while (!head.hasAttribute("data-run-head")) head = head.previousSibling;
    const strip = () => head.firstElementChild.getBoundingClientRect();
    const top = () => link.getBoundingClientRect().top;
    scrollTo(0, top() + scrollY - 200);
    await still();
    // Twice, as the header of a phone goes on the way down.
    for (let i = 0; i < 2; i++) {
      scrollBy(0, top() - strip().top - 6);
      await still();
    }
    const under = top() >= strip().top && top() < strip().bottom;
    link.focus();
    await still();
    return {
      under,
      link: Math.round(top()),
      strip: Math.round(
        head.firstElementChild.lastElementChild.getBoundingClientRect().bottom,
      ),
    };
  });
  return { ok: saw.under && saw.link >= saw.strip, saw };
}

/**
 * How much of the letters' tails each agent's mark cuts off: a name that may be
 * cut short clips at its own line, and that one can be less high than they are.
 */
async function namesAreWhole(page) {
  const saw = await evaluate(page, () => {
    const g = document.createElement("canvas").getContext("2d");
    return [...document.querySelectorAll(".todou-agent-badge > span")]
      .filter((name) => name.checkVisibility({ visibilityProperty: true }))
      .map((name) => {
        const { fontFamily, fontSize, fontWeight } = getComputedStyle(name);
        const size = Number.parseFloat(fontSize);
        const letters = (px) => {
          g.font = `${fontWeight} ${px}px ${fontFamily}`;
          return g.measureText("gjpqy");
        };
        const range = document.createRange();
        range.selectNodeContents(name);
        // The browser rounds a font's ascent to a pixel, and not its letters.
        const baseline =
          range.getBoundingClientRect().top +
          Math.round(letters(size).fontBoundingBoxAscent);
        const tails = letters(size * 20).actualBoundingBoxDescent / 20;
        const cut = baseline + tails - name.getBoundingClientRect().bottom;
        return { tails, cut };
      });
  });
  const most = Math.max(...saw.map(({ cut }) => cut));
  return {
    ok: saw.length >= 4 && saw.every(({ tails }) => tails > 1) && most <= 0.05,
    saw: { names: saw.length, cut: round(most) },
  };
}

/** What each comment opens with, and what is over its time and its menu. */
async function cornerIsOnTop(page) {
  const saw = await evaluate(page, async () => {
    const under = {};
    const corners = [...document.querySelectorAll(".todou-comment-corner")];
    for (const corner of corners) {
      corner.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise((done) => setTimeout(done, 150));
      const words = corner.parentElement.innerText.slice(-20).trim();
      for (const el of corner.querySelectorAll("a, button")) {
        const box = el.getBoundingClientRect();
        for (let i = 0; i < 25; i++) {
          const hit = document.elementFromPoint(
            box.left + (box.width * ((i % 5) + 0.5)) / 5,
            box.top + (box.height * (Math.floor(i / 5) + 0.5)) / 5,
          );
          if (!corner.contains(hit))
            under[words || "a picture"] = `${hit?.tagName}.${hit?.className}`;
        }
      }
    }
    return { corners: corners.length, under };
  });
  return {
    ok: saw.corners === OPENINGS.length && Object.keys(saw.under).length === 0,
    saw,
  };
}

/** Where the card with references has one, by whether it stands in a text. */
const REFERENCES = {
  "text: a card": ".todou-issue-description a[data-ref-chip]",
  "text: a comment": ".todou-issue-description a.todou-comment-reference-link",
  "row: what blocks it": ".todou-blocks-row a.todou-rich-chip",
  "row: an event": ".todou-event-group-list a.todou-rich-chip",
  // Opened by pointing at the comment that the text names.
  "text: in a preview":
    ".orz-hover-card-content .orz-markdown a[data-ref-chip]",
};

/** The words of a reference over what is drawn under them, pressed for real. */
async function inkByPlace(page) {
  const mouse = (type, at, more) =>
    page.send("Input.dispatchMouseEvent", {
      type,
      ...at,
      pointerType: "mouse",
      ...more,
    });
  const read = (selector) =>
    evaluate(
      page,
      (selector) => {
        const link = document.querySelector(selector);
        if (link === null) return null;
        const g = document
          .createElement("canvas")
          .getContext("2d", { willReadFrequently: true });
        const drawn = (...colors) => {
          for (const color of colors) {
            g.fillStyle = color;
            g.fillRect(0, 0, 1, 1);
          }
          return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const light = (color) =>
          color
            .map((v) => v / 255)
            .map((v) =>
              v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
            )
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const under = [];
        for (let el = link; el; el = el.parentElement)
          under.unshift(getComputedStyle(el).backgroundColor);
        const ink = document.createElement("i");
        ink.style.color = "var(--orz-foreground)";
        link.parentElement.append(ink);
        const own = `${drawn(getComputedStyle(ink).color)}`;
        ink.remove();
        const ground = light(drawn("#fff", ...under));
        const words = [
          link,
          ...link.querySelectorAll(
            ".todou-issue-link-ref, .todou-issue-link-title, .todou-issue-link-note, .todou-comment-reference-identity, .todou-comment-reference-title, .todou-comment-reference-author",
          ),
        ].map((el) => getComputedStyle(el).color);
        const box = link.getClientRects()[0];
        return {
          held: link.matches(":active"),
          pointed: link.matches(":hover"),
          own: words.filter((color) => `${drawn(color)}` === own).length,
          parts: words.length,
          ratio: Math.min(
            ...words.map((color) => {
              const [a, b] = [light(drawn("#fff", ...under, color)), ground];
              return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            }),
          ),
          at: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
        };
      },
      selector,
    );
  const saw = {};
  let ok = true;
  for (const [name, selector] of Object.entries(REFERENCES)) {
    if (name === "text: in a preview") {
      const { at } = await read(REFERENCES["text: a comment"]);
      await mouse("mouseMoved", at);
      for (let i = 0; i < 60 && (await read(selector)) === null; i++)
        await sleep(50);
      // It comes in on a short way.
      await sleep(400);
    }
    const rest = await read(selector);
    if (rest === null) throw new Error(`no reference: ${name}`);
    await mouse("mouseMoved", rest.at);
    // What comes up under it takes a quarter of a second.
    await sleep(350);
    const pointed = await read(selector);
    await mouse("mousePressed", rest.at, { button: "left", clickCount: 1 });
    await sleep(350);
    const held = await read(selector);
    // Let go beside it, so that the page stays.
    await mouse("mouseMoved", { x: 2, y: 2 }, { button: "left", buttons: 1 });
    await mouse("mouseReleased", { x: 2, y: 2 }, { button: "left" });
    if (!pointed.pointed || !held.held)
      throw new Error(`never pointed at or held: ${name}`);
    const all = [rest, pointed, held];
    saw[name] = {
      inPageInk: `${rest.own}/${rest.parts}`,
      ratios: all.map(({ ratio }) => round(ratio)),
    };
    ok &&=
      all.every(({ ratio }) => ratio >= 4.5) &&
      all.every(({ own, parts }) =>
        name.startsWith("text") ? own === 0 : own === parts,
      );
  }
  return { ok, saw };
}

/** What has to do with the first line, each in a comment of its own. */
const OPENINGS = [
  () => "Words.",
  (picture) => `![picture](${picture})`,
  () => "> Quoted words",
  (picture) => `> ![picture](${picture})`,
  () => "> [!NOTE]\n> A note",
  () => "- a list",
  () => "```\ncode\n```",
  () => "| a | table |\n| --- | --- |\n| of | words |",
];

/** A grey picture as wide as the text on any window here. */
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, 128);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The bar at the words a mouse was drawn over, or at the foot of a phone. */
async function quoteBar(page, _at, foot) {
  if (foot) {
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "coarse" },
        { name: "hover", value: "none" },
      ],
    });
  }
  /** The ends of "own text, whose" in the card's own text. */
  const letters = await evaluate(page, () => {
    const text = document.querySelector(
      ".todou-issue-description p",
    ).firstChild;
    text.parentElement.scrollIntoView({ block: "center" });
    return [4, 18].map((i) => {
      const range = document.createRange();
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      const { x, y, width, height, bottom } = range.getBoundingClientRect();
      return { x, y: y + height / 2, width, bottom };
    });
  });
  const [first, last] = letters;
  if (foot) {
    // The handles of the platform's own selection tell the page nothing else.
    await evaluate(page, () => {
      const text = document.querySelector(
        ".todou-issue-description p",
      ).firstChild;
      getSelection().setBaseAndExtent(text, 4, text, 19);
    });
  } else {
    const mouse = (type, x, y, buttons) =>
      page.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", first.x + 1, first.y, 1);
    await mouse("mouseMoved", last.x, last.y, 1);
    await mouse("mouseMoved", last.x + last.width - 1, last.y, 1);
    await mouse("mouseReleased", last.x + last.width - 1, last.y, 0);
  }
  const look = () => {
    const bar = document.querySelector("[data-selection-action]");
    if (bar === null) return null;
    const button = bar.querySelector("button");
    const point = bar.querySelector(".orz-selection-action-point");
    const box = bar.getBoundingClientRect();
    const tip = point?.getBoundingClientRect();
    /** Alpha of the ground of `el`, on a canvas, which knows every spelling. */
    const ground = (el) => {
      const pen = document.createElement("canvas").getContext("2d");
      pen.fillStyle = getComputedStyle(el).backgroundColor;
      pen.fillRect(0, 0, 1, 1);
      return pen.getImageData(0, 0, 1, 1).data[3];
    };
    return {
      words: String(getSelection()),
      top: box.top,
      foot: innerHeight - box.bottom,
      middle: box.x + box.width / 2 - document.documentElement.clientWidth / 2,
      tip: tip && {
        middle: tip.x + tip.width / 2,
        joined: tip.bottom >= box.top,
        drawn: getComputedStyle(point, "::before").content !== "none",
      },
      high: button.getBoundingClientRect().height,
      grounds: [ground(bar), ground(button)],
    };
  };
  let saw = null;
  for (const end = Date.now() + 5_000; saw === null; await sleep(50)) {
    if (Date.now() > end) throw new Error("no bar came to the words");
    saw = await evaluate(page, look);
  }
  const one = saw.grounds[0] === 255 && saw.grounds[1] === 0;
  if (foot) {
    return {
      ok:
        one &&
        saw.tip === undefined &&
        Math.abs(saw.middle) <= 1 &&
        saw.high >= 44 &&
        saw.foot >= 8 &&
        saw.foot <= 40,
      saw,
    };
  }
  const off = saw.tip.middle - (last.x + last.width / 2);
  const gap = saw.top - last.bottom;
  return {
    ok:
      one &&
      saw.tip.drawn &&
      saw.tip.joined &&
      Math.abs(off) <= 1 &&
      gap > 0 &&
      gap <= 16,
    saw: { ...saw, off, gap },
  };
}

/** The bar at a text of one paragraph, all of it picked by three clicks. */
async function quoteWhole(page) {
  const at = await evaluate(page, () => {
    const text = document.querySelector(".todou-issue-description p");
    text.scrollIntoView({ block: "center" });
    const { x, y, height } = text.getBoundingClientRect();
    return { x: x + 40, y: y + height / 2 };
  });
  for (const clickCount of [1, 2, 3])
    for (const type of ["mousePressed", "mouseReleased"])
      await page.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        button: "left",
        clickCount,
      });
  await sleep(700);
  const saw = await evaluate(page, () => {
    const selection = getSelection();
    const text = document.querySelector(".todou-issue-description p");
    return {
      words: String(selection).trim() === text.textContent.trim(),
      past: !text.contains(selection.getRangeAt(0).endContainer),
      bar: document.querySelector("[data-selection-action]") !== null,
    };
  });
  return { ok: saw.words && saw.past && saw.bar, saw };
}

/** The words in a table that are on two lines, beside a picture not loaded. */
async function wordsAreWhole(page) {
  const saw = await evaluate(page, () => {
    const broken = [];
    for (const cell of document.querySelectorAll("td")) {
      const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let text = walk.nextNode(); text; text = walk.nextNode())
        for (const { 0: word, index } of text.data.matchAll(/[\w./]{2,}/g)) {
          const range = document.createRange();
          range.setStart(text, index);
          range.setEnd(text, index + word.length);
          const lines = new Set(
            [...range.getClientRects()].map(({ top }) => Math.round(top)),
          );
          if (lines.size > 1) broken.push(word);
        }
    }
    const title = document.querySelector("td .orz-empty-state-title");
    return { broken, title: title?.textContent };
  });
  return {
    ok: saw.title?.startsWith("screenshot.png") && saw.broken.length === 0,
    saw,
  };
}

const card = (at) => `/projects/${SLUG}/issues/${at.card}`;
const CASES = [
  ...Object.entries(PLACES).flatMap(([name, place]) => [
    {
      name: `one-middle-${name}`,
      place,
      path: card,
      run: oneMiddle,
      faults: {
        "icons-aside": {
          css: "[data-run=in] > :is(.todou-event-head-row-icon, .todou-action-item-icon) { padding-left: 3px !important }",
        },
        "a-card's-head-as-it-was": {
          css: ".todou-comment-head { padding-left: 16px !important }",
        },
      },
    },
    {
      name: `line-is-whole-${name}`,
      place,
      path: card,
      run: lineIsWhole,
      faults: {
        "breaks-elsewhere": {
          css: ".todou-timeline-unit[data-run-mark] { --run-icon: 20px !important }",
        },
        "goes-on-past-the-last": {
          css: '.todou-timeline-unit[data-run-ends]::after { content: "" !important }',
        },
      },
    },
    {
      name: `names-are-whole-${name}`,
      place,
      path: card,
      run: namesAreWhole,
      faults: {
        "a-line-less-high-than-letters": {
          css: ".todou-agent-badge { line-height: 0.9 !important }",
        },
        // What it was. In the default look's size nothing shows at that.
        ...(place.theme && {
          "a-line-as-high-as-the-size": {
            css: ".todou-agent-badge { line-height: 1 !important }",
          },
        }),
      },
    },
    ...(place.mobile
      ? [
          {
            name: `long-name-${name}`,
            place,
            path: card,
            run: longName,
            faults: {
              "a-name-that-does-not-give-way": {
                css: ".todou-timeline-run-strip .todou-user-chip { flex-shrink: 0 !important; max-width: none !important }",
              },
            },
          },
        ]
      : []),
    {
      name: `times-on-one-line-${name}`,
      place,
      path: card,
      run: timesOnOneLine,
      faults: {
        "rows-to-the-card's-edge": {
          css: ".todou-event-head-row { padding-right: 0 !important }",
        },
        "a-head-as-it-was": {
          css: ".todou-comment-head { padding-right: 8px !important }",
        },
        "a-corner-as-it-was": {
          css: ".todou-comment-corner { margin-right: 6px !important }",
        },
        ...(place.mobile
          ? {
              "a-button-has-no-baseline": {
                css: ".todou-comment-head-words::before { content: none !important }",
              },
              "nothing-to-press": {
                css: ".todou-entry-time { pointer-events: none !important }",
              },
            }
          : {
              "the-time-before-the-buttons": {
                css: ".todou-comment-meta-time { order: -1 !important }",
              },
            }),
      },
    },
    {
      name: `hands-over-${name}`,
      place,
      path: card,
      run: handsOver,
      faults: {
        "not-level-with-it": {
          css: ".todou-timeline-run[data-stand-in] { --run-rise: 12px !important }",
        },
        "always-there": {
          css: ".todou-timeline-run[data-stand-in] > .todou-timeline-run-ground { visibility: visible !important }",
        },
      },
    },
    {
      name: `fades-${name}`,
      place,
      path: card,
      run: fades,
      faults: {
        "whole-from-the-first": {
          css: ".todou-pinned-edge { opacity: 1 !important }",
        },
        "cut-off": {
          css: ".todou-pinned-edge { background-image: none !important }",
        },
      },
    },
    {
      name: `focus-is-clear-${name}`,
      place,
      path: card,
      run: focusIsClear,
      faults: {
        "no-room-for-it": {
          css: ".todou-timeline-unit a { scroll-margin-top: 0 !important }",
        },
      },
    },
    {
      name: `clear-of-the-strip-${name}`,
      place,
      path: (at) => `${card(at)}#comment-${at.tall}`,
      run: clearOfTheStrip,
      faults: {
        "no-room-for-it": {
          css: "[id^=comment-] { scroll-margin-top: 0 !important }",
        },
      },
    },
    {
      name: `room-in-the-box-${name}`,
      place,
      path: (at) => `${card(at)}#comment-${at.act}`,
      run: roomInTheBox,
      faults: {
        "against-the-time": {
          css: ".anchor-flash { margin-right: 0 !important; padding-right: 0 !important }",
        },
      },
    },
  ]),
  ...["desk", "luna"].map((name) => ({
    name: `quote-points-at-the-last-letter-${name}`,
    place: PLACES[name],
    path: card,
    run: quoteBar,
    faults: {
      "a-block-in-the-box": {
        css: ".orz-selection-action .orz-button { background: black !important }",
      },
      "no-box": {
        css: ".orz-selection-action { background: none !important }",
      },
      "no-point": {
        css: ".orz-selection-action-point::before { content: none !important }",
      },
      "at-the-side-of-the-text": {
        css: ".orz-selection-action { translate: 200px }",
      },
    },
  })),
  ...Object.entries({
    phone: PLACES.phone,
    "luna-phone": { ...PLACES.phone, theme: PLACES.luna.theme },
  }).map(([name, place]) => ({
    name: `quote-at-the-foot-${name}`,
    place,
    path: card,
    run: (page, at) => quoteBar(page, at, true),
    faults: {
      "as-low-as-under-a-mouse": {
        css: ".orz-selection-action .orz-button { min-height: 0 !important; height: 26px !important }",
      },
      "from-side-to-side": {
        css: ".orz-selection-action { margin-inline: 0 !important }",
      },
    },
  })),
  {
    name: "quote-for-a-text-picked-whole",
    place: PLACES.desk,
    path: card,
    run: quoteWhole,
    // All that keeps it is orz's own: red before `gc1f24bc` (UI-764).
    faults: {},
  },
  ...Object.entries({
    phone: PLACES.phone,
    "luna-phone": { ...PLACES.phone, theme: PLACES.luna.theme },
  }).map(([name, place]) => ({
    name: `words-are-whole-in-a-table-${name}`,
    place,
    path: (at) => `/projects/${SLUG}/issues/${at.table}`,
    units: 1,
    run: wordsAreWhole,
    faults: {
      "breaks-where-it-ends": {
        css: ".orz-empty-state-title { overflow-wrap: anywhere !important }",
      },
    },
  })),
  ...["desk", "phone", "luna"].map((name) => ({
    name: `corner-is-on-top-${name}`,
    place: PLACES[name],
    path: (at) => `/projects/${SLUG}/issues/${at.opens}`,
    units: OPENINGS.length,
    run: cornerIsOnTop,
    faults: {
      "a-float-like-any": {
        css: ".todou-comment-corner { position: static !important }",
      },
    },
  })),
  ...Object.entries(LOOKS).map(([name, theme]) => ({
    name: `seen-on-${name}`,
    place: { ...PLACES.desk, theme },
    path: card,
    run: seen,
    faults:
      name === "black"
        ? {
            "a-groove's-ground-alone": {
              css: ".todou-timeline-run-strip, .todou-timeline-unit { --run-light: transparent !important }",
            },
          }
        : {},
  })),
  ...Object.entries({
    ...LOOKS,
    luna: PLACES.luna.theme,
    // Where the number's blue is the faintest on a ground held down.
    faint: { theme: "catppuccin", variant: "frappe-gray", mode: "dark" },
  }).map(([name, theme]) => ({
    name: `ink-by-place-${name}`,
    place: { ...PLACES.desk, theme },
    path: (at) => `/projects/${SLUG}/issues/${at.refers}`,
    units: 2,
    run: inkByPlace,
    faults: {
      "a-row-as-blue-as-a-text": {
        css: ".todou-rich-chip { --rich-chip-ref: var(--orz-tag-blue) !important; --rich-chip-words: var(--orz-tag-blue) !important }",
      },
      "a-text-in-the-page's-ink": {
        css: ".todou-rich-chip { --rich-chip-ref: var(--orz-foreground) !important; --rich-chip-words: var(--orz-foreground) !important }",
      },
      ...(name === "faint" && {
        "a-number-as-blue-when-held": {
          css: ".todou-rich-chip:active :is(.todou-issue-link-ref, .todou-comment-reference-identity) { color: var(--rich-chip-ref) !important }",
        },
      }),
    },
  })),
];

async function seed(stack) {
  let cookie = "";
  const send = async (method, path, body, headers) => {
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok)
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  const person = (method, path, body) =>
    send(method, path, body, cookie ? { cookie } : {});
  await person("POST", "/auth/login");
  await person("POST", "/projects", {
    slug: SLUG,
    name: "Line",
    description: "",
  });
  const agent = await person("POST", "/agents", {
    login: "bot-one",
    display_name: LONG_NAME,
  });
  const { token } = await person("POST", `/agents/${agent.id}/tokens`, {
    name: "seed",
  });
  await person("POST", `/projects/${SLUG}/members`, {
    login: "bot-one",
    role: "writer",
  });
  const context = JSON.stringify({
    agent: "claude-code",
    model: "claude-opus-5-6",
    session_id: "11111111-aaaa-4bbb-8ccc-000000000001",
  });
  const machine = (method, path, body) =>
    send(method, path, body, {
      authorization: `Bearer ${token}`,
      "x-todou-agent-context": context,
    });
  const { number } = await person("POST", `/projects/${SLUG}/issues`, {
    title: "A card two of them work on",
    body: "Its own text, whose author stands on the line as well.",
  });
  const issue = `/projects/${SLUG}/issues/${number}`;
  const statuses = await person("GET", `/projects/${SLUG}/statuses`);
  const say = (who, body, more = {}) =>
    who("POST", `${issue}/comments`, { body, ...more });
  const move = (who, n) => who("PATCH", issue, { status_id: statuses[n].id });
  const rename = (who, title) => who("PATCH", issue, { title });

  // A run that starts with a row, whose strip is a person's.
  await rename(person, "A card that two of them work on");
  await say(person, "Start with the list.");
  // One that starts with a comment, and has no strip.
  await say(machine, "It can be done.\n\nIn two steps.");
  await move(machine, 1);
  await say(machine, "The first is done.");
  // One thing each.
  await rename(person, "A card that both of them work on");
  await move(machine, 2);
  await say(person, "Go on.");
  // The agent's strip, over a comment taller than any window here.
  await move(machine, 1);
  const act = await say(machine, "is looking at the phone.", {
    kind: "action",
  });
  const tall = await say(
    machine,
    Array.from({ length: 60 }, (_, i) =>
      i === 20
        ? "A paragraph with [a link](https://example.com/back) in it."
        : `Paragraph ${i + 1}.`,
    ).join("\n\n"),
  );
  await say(machine, "A short one after it.");
  await rename(machine, "A card that is nearly done");
  await say(person, "Good.");

  // Cards of their own, so that nothing is written on the first: one that names
  // another in its text and waits for it, and one that names that one.
  const make = (title, body) =>
    person("POST", `/projects/${SLUG}/issues`, { title, body });
  const named = await make("A card that is waited for", "Alone.");
  const refers = await make(
    "A card with references",
    `After #${named.number}.`,
  );
  const other = `/projects/${SLUG}/issues/${refers.number}`;
  await person("POST", `${other}/blocked-by`, { ref: `#${named.number}` });
  const back = await make("A card that names it", `See #${refers.number}.`);
  const again = await person(
    "POST",
    `/projects/${SLUG}/issues/${back.number}/comments`,
    { body: `And #${refers.number} again.` },
  );
  await person("PATCH", other, {
    body: `After #${named.number}, as #${back.number}#comment-${again.id} says.`,
  });
  const opens = await make("What a comment opens with", "");
  const file = new FormData();
  file.append(
    "file",
    new File([png(1200, 200)], "p.png", { type: "image/png" }),
  );
  file.append("issue_number", String(opens.number));
  const uploaded = await fetch(
    `${stack.serverUrl}/api/projects/${SLUG}/attachments`,
    { method: "POST", headers: { cookie }, body: file },
  );
  if (!uploaded.ok) throw new Error(`the picture: ${uploaded.status}`);
  const { url } = await uploaded.json();
  for (const body of OPENINGS) {
    await person("POST", `/projects/${SLUG}/issues/${opens.number}/comments`, {
      body: body(url),
    });
  }
  const picture = "![screenshot.png](https://example.com/screenshot.png)";
  const table = await make(
    "A picture in a narrow table",
    `| a picture | what it is | and one more |\n|---|---|---|\n| ${picture} | some words about the picture that is here, and then more of them | configuration |`,
  );
  return {
    cookie,
    at: {
      card: number,
      table: table.number,
      opens: opens.number,
      tall: tall.id,
      act: act.id,
      refers: refers.number,
    },
  };
}

/** `picture`: where to leave what the case ended on. */
async function once(browser, stack, fixture, test, fault, picture) {
  const context = await browser.newContext();
  const { theme, ...viewport } = test.place;
  const skin = theme?.theme === "luna-desk" ? theme.theme : null;
  try {
    const page = await context.newPage({
      viewport: { deviceScaleFactor: 2, ...viewport },
      cookie: {
        name: fixture.cookie.split("=")[0],
        value: fixture.cookie.slice(fixture.cookie.indexOf("=") + 1),
        url: stack.webUrl,
      },
      scripts: [
        theme &&
          `localStorage.setItem("todou-theme", ${JSON.stringify(JSON.stringify({ ui: { theme: "default", mode: "light", ...theme } }))})`,
        fault &&
          `addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(fault.css)};document.head.append(s)})`,
      ].filter(Boolean),
    });
    try {
      await page.navigate(`${stack.webUrl}${test.path(fixture.at)}`);
      const drawn = (skin, units) =>
        document.querySelectorAll(".todou-timeline-unit").length >= units &&
        document.querySelector("[data-unfilled]") === null &&
        document.querySelector(".todou-issue-description .orz-avatar") !==
          null &&
        (document.documentElement.dataset.skin ?? null) === skin &&
        document.fonts.status === "loaded";
      for (const end = Date.now() + 25_000; ; await sleep(50)) {
        if (
          await evaluate(page, drawn, skin, test.units ?? 12).catch(() => false)
        )
          break;
        if (Date.now() > end) throw new Error("the card was never drawn");
      }
      await sleep(400);
      return await test.run(page, fixture.at);
    } finally {
      if (picture !== undefined) {
        const { data } = await page.send("Page.captureScreenshot", {
          format: "png",
        });
        writeFileSync(picture, Buffer.from(data, "base64"));
      }
    }
  } finally {
    await context.close();
  }
}

async function main() {
  const tests = CASES.filter(({ name }) => new RegExp(args.only).test(name));
  if (args.help || tests.length === 0) {
    console.log(
      `node scripts/timeline-line-smoke.mjs [--only <regex>] [--keep]\n\n${CASES.map(({ name, faults }) => `  ${name}  (faults: ${Object.keys(faults).join(", ")})`).join("\n")}`,
    );
    return args.help ? 0 : 2;
  }
  let stack;
  let exitCode = 0;
  try {
    stack = await createBrowserStack({
      root: ROOT,
      prefix: "timeline-line-smoke-",
      keep: args.keep,
    });
    const fixture = await seed(stack);
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
      // A mouse, which a headless browser says it has none of: without one
      // nothing answers a pointer.
      args: [
        "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
      ],
    });
    stack.addCleanup(() => browser.close());
    const runs = tests.flatMap((test) => [
      { test, name: test.name, wanted: true },
      ...Object.entries(test.faults).map(([fault, how]) => ({
        test,
        fault: how,
        name: `${test.name} / ${fault}`,
        wanted: false,
      })),
    ]);
    // The first page alone: Vite transforms the client for it.
    const [first] = runs;
    await once(browser, stack, fixture, first.test, first.fault).catch(
      () => {},
    );
    const turn = async () => {
      for (let run = runs.shift(); run; run = runs.shift()) {
        const picture = args.keep
          ? resolve(stack.dir, `${run.name.replaceAll(/[^\w-]+/g, "_")}.png`)
          : undefined;
        // One case that never gets where it measures costs the others nothing.
        const { ok, saw } = await once(
          browser,
          stack,
          fixture,
          run.test,
          run.fault,
          picture,
        ).catch((error) => ({ ok: null, saw: String(error) }));
        if (ok === null) exitCode = 2;
        else if (ok !== run.wanted) exitCode ||= 1;
        console.log(
          `${ok === run.wanted ? "ok  " : "FAIL"} ${run.name}: ${ok === null ? "not measured" : ok ? "holds" : "red"} ${JSON.stringify(saw)}`,
        );
      }
    };
    await Promise.all([1, 2, 3, 4].map(turn));
  } catch (error) {
    exitCode = 2;
    console.error(`timeline-line-smoke: ${error.stack ?? error}`);
  } finally {
    try {
      await stack?.cleanup();
    } catch (error) {
      exitCode = 2;
      console.error(`timeline-line-smoke: ${error.stack ?? error}`);
    }
  }
  return exitCode;
}

process.exitCode = await main();
