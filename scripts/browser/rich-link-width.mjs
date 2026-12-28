import { evaluate } from "../lib/browser-cdp.mjs";

/** Shared by the copy smoke and the focused width regression. */
export function checkParagraphOverflow(overflow, at = {}) {
  return overflow.paragraphsOver.length === 0
    ? []
    : [
        {
          name: "paragraph-overflows-horizontally",
          detail: JSON.stringify(overflow.paragraphsOver),
          ...at,
        },
      ];
}

/** Widths are sampled a quarter of a pixel apart, both ends included. */
const STEP_PX = 0.25;
const WIDTHS = [120, 360];

/**
 * How many widths one call mounts at most. A whole scan in one call took 7 to
 * 9 of the ten seconds a CDP command has on an idle machine, and all ten on a
 * busy one (T-1073). The room comes from here and not from a longer limit,
 * which would keep a page that really hangs waiting just as long.
 */
const WIDTHS_PER_CALL = 100;

/**
 * At each width, a reference alone in a paragraph, and how far three things
 * reach that are not to:
 *
 * - `letters`: the words past the paragraph's own edge;
 * - `ground`: what is drawn under them once pointed at, past the 0.3em it has
 *   beside them (T-1207);
 * - `overlap`: the ground of one line into that of the next, which would be
 *   twice as dark where they meet, as it is see-through.
 *
 * `fault` is a rule for the copies, so that the caller can see each of the
 * three noticed.
 */
function measureWidths(widths, selector, fault) {
  const link = [...document.querySelectorAll(selector)].find(
    (one) => one.getClientRects().length > 0,
  );
  if (!link) return null;
  const root = link.closest(".orz-markdown");
  const host = document.createElement("div");
  host.id = "width-bench";
  host.style.cssText = "position:fixed;left:0;top:0;visibility:hidden";
  const sheet = document.createElement("style");
  sheet.textContent = fault ? `#width-bench ${fault}` : "";
  const samples = widths.map((width) => {
    const paragraph = document.createElement("p");
    paragraph.style.cssText = `width:${width}px;position:absolute;top:0;left:0`;
    paragraph.append(link.cloneNode(true));
    host.append(paragraph);
    return paragraph;
  });
  document.head.append(sheet);
  root.append(host);
  const worst = { letters: 0, ground: 0, overlap: 0 };
  let broken = 0;
  try {
    for (const paragraph of samples) {
      const chip = paragraph.firstElementChild;
      const edge = paragraph.getBoundingClientRect().right;
      const pieces = [...chip.getClientRects()].filter(
        ({ width, height }) => width > 0 && height > 0,
      );
      if (pieces.length > 1) broken += 1;
      const room = 0.3 * parseFloat(getComputedStyle(chip).fontSize);
      const words = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = words.nextNode(); node; node = words.nextNode()) {
        // Kept for a screen reader alone, and clipped to nothing.
        if (node.parentElement.closest("[data-ref-title-rest]")) continue;
        // The space a line breaks at hangs past its end, and is not drawn.
        range.setStart(node, 0);
        range.setEnd(node, node.data.trimEnd().length);
        for (const { right } of range.getClientRects())
          worst.letters = Math.max(worst.letters, right - edge);
      }
      for (const [index, piece] of pieces.entries()) {
        worst.ground = Math.max(worst.ground, piece.right - edge - room);
        const next = pieces[index + 1];
        if (next && next.left < piece.right && piece.left < next.right)
          worst.overlap = Math.max(worst.overlap, piece.bottom - next.top);
      }
    }
  } finally {
    host.remove();
    sheet.remove();
  }
  return { ...worst, broken };
}

const KINDS = {
  issue: "a[data-ref-chip].todou-rich-chip",
  comment: "a.todou-comment-reference-link.todou-rich-chip",
};

/** One rule for each reading, which it has to go up by. */
const FAULTS = {
  letters: "a * { white-space: nowrap !important }",
  ground:
    "a { margin-inline: -1em !important; padding-inline: 1em !important }",
  overlap: "a { padding-block: 0.4em !important }",
};

/** Half a tenth: sub-pixel layout rounds an edge that only touches. */
const TOLERANCE = 0.05;

async function scan(page, selector, fault) {
  const [from, to] = WIDTHS;
  const widths = [];
  for (let width = from; width <= to; width += STEP_PX) widths.push(width);
  const calls = [];
  for (let at = 0; at < widths.length; at += WIDTHS_PER_CALL) {
    const reading = await evaluate(
      page,
      measureWidths,
      widths.slice(at, at + WIDTHS_PER_CALL),
      selector,
      fault,
    );
    if (reading === null) return null;
    calls.push(reading);
  }
  const most = (key) => Math.max(...calls.map((call) => call[key]));
  return {
    samples: widths.length,
    broken: calls.reduce((sum, { broken }) => sum + broken, 0),
    letters: most("letters"),
    ground: most("ground"),
    overlap: most("overlap"),
  };
}

export async function probeRichLinkWidth(page) {
  const readings = [];
  const failures = [];
  const coverageErrors = [];
  for (const [kind, selector] of Object.entries(KINDS)) {
    const clean = await scan(page, selector, null);
    if (clean === null) {
      coverageErrors.push(`width-${kind}-missing`);
      continue;
    }
    readings.push({ kind, ...clean });
    if (clean.broken === 0) coverageErrors.push(`width-${kind}-never-broke`);
    for (const [reading, rule] of Object.entries(FAULTS)) {
      if (clean[reading] > TOLERANCE) failures.push(`${kind}-${reading}`);
      const faulted = await scan(page, selector, rule);
      if (faulted[reading] <= TOLERANCE)
        failures.push(`${kind}-${reading}-fault-not-detected`);
    }
  }
  // A paragraph too wide has to be named whatever the page around it does.
  const injectedOverflow = await evaluate(page, () => {
    const paragraph = document.createElement("p");
    paragraph.style.width = "200px";
    const child = document.createElement("span");
    child.style.cssText = "display:inline-block;width:210px";
    paragraph.append(child);
    document.body.append(paragraph);
    const by = paragraph.scrollWidth - paragraph.clientWidth;
    paragraph.remove();
    return { paragraphsOver: by > 0 ? [{ index: 0, by }] : [] };
  });
  return { readings, failures, coverageErrors, injectedOverflow };
}

/**
 * A reference to a comment elsewhere, in a paragraph that gets narrower: the
 * names in it are cut short to their last letters, and below some width it
 * wraps as well. Of what is left of a name before the ellipsis:
 *
 * - `cut`: how much of the letters' tails its box takes off (T-1218);
 * - `sunk`: how far it stands from the line of the letters after the ellipsis.
 */
async function measureShortened(fault) {
  const link = [
    ...document.querySelectorAll("a.todou-comment-reference-link"),
  ].find(
    (one) =>
      one.querySelector('[data-comment-segment="slug"]') &&
      one.getClientRects().length > 0,
  );
  const paragraph = link?.closest("p");
  if (!paragraph) return null;
  const sheet = document.createElement("style");
  sheet.textContent = fault ?? "";
  document.head.append(sheet);
  const g = document.createElement("canvas").getContext("2d");
  const drawn = () =>
    new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
  const letters = (element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0];
  };
  const seen = { cut: 0, sunk: 0, oneLine: 0, wrapped: 0 };
  const before = paragraph.style.width;
  try {
    for (let width = 340; width >= 100; width -= 20) {
      paragraph.style.width = `${width}px`;
      await drawn();
      const clipped = link.querySelectorAll("[data-comment-clipped]");
      if (clipped.length === 0) continue;
      seen[link.querySelector("[data-comment-wrap]") ? "wrapped" : "oneLine"]++;
      for (const segment of clipped) {
        const [head, tail] = segment.children;
        const at = letters(head);
        const style = getComputedStyle(head);
        const font = (px) => {
          g.font = `${style.fontWeight} ${px}px ${style.fontFamily}`;
          return g.measureText("gjpqy");
        };
        const size = Number.parseFloat(style.fontSize);
        // The browser rounds a font's ascent to a pixel, and not its letters.
        const foot =
          at.top +
          Math.round(font(size).fontBoundingBoxAscent) +
          font(size * 20).actualBoundingBoxDescent / 20;
        if (style.overflowY !== "visible")
          seen.cut = Math.max(
            seen.cut,
            foot - head.getBoundingClientRect().bottom,
          );
        seen.sunk = Math.max(seen.sunk, Math.abs(at.top - letters(tail).top));
      }
    }
  } finally {
    paragraph.style.width = before;
    sheet.remove();
    await drawn();
  }
  return seen;
}

/** One rule for each reading, which it has to go up by. */
const SHORTENED_FAULTS = {
  cut: ".todou-comment-reference-head { overflow: hidden !important }",
  sunk: ".todou-comment-reference-head { vertical-align: bottom !important }",
};

export async function probeShortenedRef(page) {
  const clean = await evaluate(page, measureShortened, null);
  if (clean === null)
    return { failures: [], coverageErrors: ["shortened-ref-missing"] };
  const failures = [];
  for (const [reading, rule] of Object.entries(SHORTENED_FAULTS)) {
    if (clean[reading] > TOLERANCE) failures.push(`shortened-${reading}`);
    const faulted = await evaluate(page, measureShortened, rule);
    if (faulted[reading] <= TOLERANCE)
      failures.push(`shortened-${reading}-fault-not-detected`);
  }
  return {
    readings: clean,
    failures,
    coverageErrors: ["oneLine", "wrapped"]
      .filter((state) => clean[state] === 0)
      .map((state) => `shortened-ref-never-${state}`),
  };
}
