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
const FLAT_WIDTHS = [120, 360];
// Wide enough for the uncapped cloned identity: the nested and flex fixtures
// isolate the overflow one flow's payment causes in another, not identity
// allocation.
const PAIRED_WIDTHS = [160, 420];

/**
 * How many widths one call mounts at most. A whole scan in one call took 7 to
 * 9 of the ten seconds a CDP command has on an idle machine, and all ten on a
 * busy one (T-1073). The room comes from here and not from a longer limit,
 * which would keep a page that really hangs waiting just as long.
 */
const WIDTHS_PER_CALL = 100;

/**
 * Run `probe` over a range of widths, a share of them per call. The shares
 * interleave, so that each call covers the whole range: the samples that
 * overflow stand together in bands as wide as a chip's closing edge, some
 * twenty of them, and a call given one end of the range could hold none — its
 * guard would then have had nothing to do, and its readings nothing to say.
 */
async function scan(page, probe, [from, to], ...args) {
  const stride = Math.ceil(((to - from) / STEP_PX + 1) / WIDTHS_PER_CALL);
  const calls = [];
  for (let share = 0; share < stride; share++) {
    const widths = [];
    for (
      let width = from + share * STEP_PX;
      width <= to;
      width += stride * STEP_PX
    )
      widths.push(width);
    calls.push({
      samples: widths.length,
      ...(await evaluate(page, probe, widths, ...args)),
    });
  }
  return {
    calls,
    total: (key) => calls.reduce((sum, call) => sum + call[key], 0),
    max: (key) => Math.max(...calls.map((call) => call[key])),
    narrowest: (key) =>
      calls
        .flatMap((call) => call[key])
        .sort((left, right) => left.width - right.width)
        .slice(0, 3),
  };
}

/**
 * What the page-side probes below share, left on `window` because each of them
 * is serialized into the page on its own. False when the page has no chip to
 * clone.
 */
function installWidthBench() {
  // Comment references only: an issue reference is orz's wrapping LinkChip
  // since T-800, which pays its own edge from inside React (UI-277) and so
  // does nothing for a clone made here; UI-277 graded it in orz's own bed.
  const comment = [
    ...document.querySelectorAll(
      ".todou-comment-reference-link.todou-rich-chip",
    ),
  ].find((link) => !link.querySelector("[data-comment-title]"));
  if (!comment) return false;
  const root = comment.closest(".orz-markdown");
  window.__widthBench = {
    // The first break unit remains ' by'; later author words expose it.
    chip(author = " by Alice Neutral Wideword") {
      const link = comment.cloneNode(true);
      link.querySelector("[data-comment-author]").textContent = author;
      return link;
    },
    overflow: (flow, link) =>
      Math.max(
        0,
        ...[...link.getClientRects()].map(
          (rect) => rect.right - flow.getBoundingClientRect().right,
        ),
      ),
    // The guard measures on the frame after a change, and once more on the
    // frame after a resize it is told of; the third is to spare.
    async frames(count = 3) {
      for (let frame = 0; frame < count; frame++)
        await new Promise((resolve) => requestAnimationFrame(resolve));
    },
    /**
     * Inside a real mounted MarkdownView, so its flow guard is running. `read`
     * starts in the turn that attaches the samples: until it first awaits, it
     * sees the layout the guard has not touched.
     */
    async mount(build, read) {
      await document.fonts.ready;
      const host = document.createElement("div");
      host.style.cssText =
        "position:fixed;left:0;top:0;visibility:hidden;width:380px";
      const samples = build(host);
      root.append(host);
      try {
        return await read(samples, host);
      } finally {
        host.remove();
      }
    },
  };
  return true;
}

function scanFlat(widths) {
  const { chip, frames, mount, overflow } = window.__widthBench;
  return mount(
    // Scan thresholds, not expected absolute geometry. Each sample has the
    // same rendered font/skin, with an identity not pinned by a title budget.
    (host) =>
      widths.map((width) => {
        const paragraph = document.createElement("p");
        paragraph.style.cssText = `width:${width}px;position:absolute;top:0;left:0`;
        const link = chip();
        paragraph.append(link);
        host.append(paragraph);
        return { width, paragraph, link };
      }),
    async (samples) => {
      for (const sample of samples)
        sample.before = overflow(sample.paragraph, sample.link);
      await frames();
      const fixed = samples.map(({ paragraph, link }) =>
        overflow(paragraph, link),
      );
      const safeChanged = samples.filter(
        ({ paragraph, before }) =>
          before <= 0.05 &&
          parseFloat(getComputedStyle(paragraph).paddingRight) > 0,
      );
      // Fault injection restores the old budget synchronously on the same
      // DOM; no competing animation frame can repair it before the reading.
      // Every write before the first read: the samples are out of each
      // other's flow, and alternating the two costs a layout per sample.
      for (const { paragraph } of samples)
        paragraph.style.setProperty("padding-right", "0px", "important");
      const broken = samples.map(({ width, paragraph, link }) => ({
        width,
        over: overflow(paragraph, link),
      }));
      const brokenOver = broken.filter(({ over }) => over > 0.05);
      return {
        fixedOver: fixed.filter((over) => over > 0.05).length,
        brokenOver: brokenOver.length,
        safeChanged: safeChanged.length,
        maxFixed: Math.max(...fixed),
        maxBroken: Math.max(...broken.map(({ over }) => over)),
        brokenExamples: brokenOver,
      };
    },
  );
}

/**
 * Tight lists are different: both the parent and child own inline chips. An
 * ancestor payment can turn an initially safe child into an overflow.
 */
function scanNested(widths, parentFirst) {
  const { chip, frames, mount, overflow } = window.__widthBench;
  return mount(
    (host) =>
      widths.map((width) => {
        const list = document.createElement("ul");
        list.style.cssText = `width:${width}px;position:absolute;top:0;left:0`;
        const parent = document.createElement("li");
        const childList = document.createElement("ul");
        const child = document.createElement("li");
        const parentChip = chip();
        const childChip = chip();
        child.append(childChip);
        childList.append(child);
        parent.append(
          ...(parentFirst ? [parentChip, childList] : [childList, parentChip]),
        );
        list.append(parent);
        host.append(list);
        return { parent, child, parentChip, childChip, width };
      }),
    async (samples) => {
      const parentOnly = samples.filter(
        ({ parent, child, parentChip, childChip }) =>
          overflow(parent, parentChip) > 0.05 &&
          overflow(child, childChip) <= 0.05,
      );
      await frames();
      const examples = samples.flatMap(
        ({ parent, child, parentChip, childChip, width }) => {
          const parentOver = overflow(parent, parentChip);
          const childOver = overflow(child, childChip);
          return parentOver > 0.05 || childOver > 0.05
            ? [{ width, parentOver, childOver }]
            : [];
        },
      );
      return {
        fixedOver: examples.length,
        parentOnlyBefore: parentOnly.length,
        childPaymentsAfter: parentOnly.filter(
          ({ child }) =>
            parseFloat(child.style.getPropertyValue("--ref-chip-gutter")) > 0,
        ).length,
        examples,
      };
    },
  );
}

/**
 * The checks that take one flow each instead of a range of widths. `width` is
 * one the scan saw overflow: a number written here stops being one when the
 * font changes, and every check below then passes on a flow that never paid.
 */
function probeSingleFlows(width) {
  const { chip, frames, mount, overflow } = window.__widthBench;
  return mount(
    // Loose/nested lists must pay at the actual paragraph, not every ancestor.
    (host) => {
      const list = document.createElement("ul");
      list.innerHTML = "<li><ul><li><p></p></li></ul></li>";
      const paragraph = list.querySelector("p");
      paragraph.style.width = `${width}px`;
      const link = chip();
      paragraph.append(link);
      host.append(list);
      return { list, paragraph, link };
    },
    async ({ list, paragraph, link }, host) => {
      const failures = [];
      if (overflow(paragraph, link) <= 0.05)
        failures.push("nested-flow-pressure-missing");
      await frames();
      if (
        [...list.querySelectorAll("li")].some(
          (li) => parseFloat(getComputedStyle(li).paddingRight) > 0,
        )
      )
        failures.push("ancestor-flow-charged");
      if (overflow(paragraph, link) > 0.05)
        failures.push("nested-flow-overflows");
      // A formerly unsafe flow must release its padding when its text changes.
      link.querySelector("[data-comment-author]").textContent = " by A";
      paragraph.style.width = "360px";
      await frames();
      if (parseFloat(getComputedStyle(paragraph).paddingRight) !== 0)
        failures.push("safe-resize-kept-gutter");
      // Removing all chips restores the original inline properties, including
      // the custom-property override used to isolate nested flow budgets.
      link.remove();
      await frames();
      if (
        paragraph.style.paddingRight !== "" ||
        paragraph.style.getPropertyValue("--ref-chip-gutter") !== ""
      )
        failures.push("removed-chip-kept-flow-style");
      // Paragraph-local overflow must fail independently of document overflow.
      const injected = document.createElement("p");
      injected.style.width = "200px";
      const child = document.createElement("span");
      child.style.cssText = "display:inline-block;width:210px";
      injected.append(child);
      host.append(injected);
      return {
        failures,
        injectedOverflow: {
          paragraphsOver: [
            { index: 0, by: injected.scrollWidth - injected.clientWidth },
          ].filter(({ by }) => by > 0),
        },
      };
    },
  );
}

export async function probeRichLinkWidth(page) {
  if (!(await evaluate(page, installWidthBench)))
    return { coverageErrors: ["width-chips-missing"] };
  const readings = [];
  const failures = [];

  const flat = await scan(page, scanFlat, FLAT_WIDTHS);
  const comment = {
    kind: "comment",
    samples: flat.total("samples"),
    fixedOver: flat.total("fixedOver"),
    brokenOver: flat.total("brokenOver"),
    safeChanged: flat.total("safeChanged"),
    maxFixed: flat.max("maxFixed"),
    maxBroken: flat.max("maxBroken"),
    exampleWidths: flat.narrowest("brokenExamples").map(({ width }) => width),
  };
  readings.push(comment);
  if (comment.fixedOver) failures.push("comment-fragment-outside-paragraph");
  if (!comment.brokenOver) failures.push("comment-fault-not-detected");
  if (comment.safeChanged) failures.push("comment-safe-flow-changed");

  // Both DOM orders; discovery order alone is not ancestor order.
  for (const parentFirst of [true, false]) {
    const nested = await scan(page, scanNested, PAIRED_WIDTHS, parentFirst);
    const reading = {
      kind: parentFirst ? "nested-parent-first" : "nested-parent-last",
      samples: nested.total("samples"),
      fixedOver: nested.total("fixedOver"),
      parentOnlyBefore: nested.total("parentOnlyBefore"),
      childPaymentsAfter: nested.total("childPaymentsAfter"),
      examples: nested.narrowest("examples"),
    };
    readings.push(reading);
    if (!reading.parentOnlyBefore)
      failures.push("nested-parent-only-pressure-missing");
    if (reading.fixedOver)
      failures.push("parent-payment-created-child-overflow");
  }

  const single = await evaluate(
    page,
    probeSingleFlows,
    comment.exampleWidths[0] ?? FLAT_WIDTHS[0],
  );
  return {
    readings,
    failures: [...failures, ...single.failures],
    coverageErrors: [],
    injectedOverflow: single.injectedOverflow,
  };
}

function scanSummaryFlex(widths, wideFirst) {
  const { chip, frames, mount, overflow } = window.__widthBench;
  // Two authors of different widths, in both orders across scans: which
  // sibling pays decides which one gets the bill.
  const authors = [" by Alice Neutral Wideword", " by Alice Neutral"];
  if (!wideFirst) authors.reverse();
  const worst = ({ paragraphs }) =>
    Math.max(
      ...paragraphs.map(({ paragraph, link }) => overflow(paragraph, link)),
    );
  const overflowing = (samples) =>
    samples.flatMap((one) =>
      worst(one) > 0.05 ? [{ width: one.width, over: worst(one) }] : [],
    );
  return mount(
    (host) =>
      widths.map((width) => {
        const details = document.createElement("details");
        details.style.cssText = `width:${width}px;position:absolute;top:0;left:0`;
        const summary = document.createElement("summary");
        const paragraphs = authors.map((author) => {
          const paragraph = document.createElement("p");
          const link = chip(author);
          paragraph.append(link);
          summary.append(paragraph);
          return { paragraph, link };
        });
        details.append(summary);
        host.append(details);
        return { width, details, paragraphs };
      }),
    async (samples) => {
      const pressured = overflowing(samples);
      await frames();
      const settled = overflowing(samples);

      // Settled has to mean the guard stopped writing, not that the number
      // stopped moving: a flow that re-pays every frame reads zero and still
      // reflows the page forever. Every pass restores before it re-pays, so a
      // flow that is paying cannot run one without writing.
      let writes = 0;
      const watch = new MutationObserver((records) => {
        writes += records.length;
      });
      for (const { details } of samples)
        watch.observe(details, {
          attributes: true,
          attributeFilter: ["style"],
          subtree: true,
        });
      // One write settles it. A guard that never stops makes every frame slow,
      // and thirty of them would end the call on its limit, with no name.
      for (let frame = 0; frame < 30 && !writes; frame++) await frames(1);
      writes += watch.takeRecords().length;
      watch.disconnect();

      // The fix is those four inline properties and nothing else, so taking
      // them back off is the chip as it shipped — the same payment, unfrozen.
      // Read in the same frame: the guard's own resize notification puts them
      // back on the next one.
      const frozen = ["flex-grow", "flex-shrink", "flex-basis", "min-width"];
      for (const { paragraphs } of samples)
        for (const { paragraph } of paragraphs)
          for (const property of frozen)
            paragraph.style.removeProperty(property);
      const unfrozen = overflowing(samples);

      await frames();
      const refrozen = samples.filter(({ paragraphs }) =>
        paragraphs.some(({ paragraph }) =>
          paragraph.style.getPropertyValue("flex-basis"),
        ),
      );
      return {
        pressuredBefore: pressured.length,
        fixedOver: settled.length,
        unfrozenOver: unfrozen.length,
        quietWrites: writes,
        refrozen: refrozen.length,
        unrecovered: overflowing(samples).length,
        examples: settled,
        unfrozenExamples: unfrozen,
      };
    },
  );
}

/**
 * Flex siblings divide one line's width between them, so a payment at one of
 * them comes out of the other and no ordering can help: they are the same
 * depth. `<summary>` is this repo's own flex row, and a blank line inside one
 * is all the Markdown it takes (T-496).
 */
export async function probeSummaryFlexWidth(page, wideFirst) {
  if (!(await evaluate(page, installWidthBench)))
    return { coverageErrors: ["width-chips-missing"] };
  const flex = await scan(page, scanSummaryFlex, PAIRED_WIDTHS, wideFirst);
  const reading = {
    kind: wideFirst ? "summary-wide-first" : "summary-wide-last",
    samples: flex.total("samples"),
    pressuredBefore: flex.total("pressuredBefore"),
    fixedOver: flex.total("fixedOver"),
    unfrozenOver: flex.total("unfrozenOver"),
    quietWrites: flex.total("quietWrites"),
    refrozen: flex.total("refrozen"),
    examples: flex.narrowest("examples"),
    unfrozenExamples: flex.narrowest("unfrozenExamples"),
  };
  const failures = [];
  // Without a sample the guard has to act on, "no overflow afterwards" is a
  // reading about an empty set.
  if (!reading.pressuredBefore) failures.push("summary-flex-pressure-missing");
  if (reading.fixedOver) failures.push("sibling-payment-created-overflow");
  if (reading.quietWrites) failures.push("summary-flex-guard-kept-writing");
  if (!reading.unfrozenOver) failures.push("summary-flex-fault-not-detected");
  // A guard that had merely stopped running would have been quiet too. Asked
  // of every call, because each one listened for quiet on its own samples.
  if (flex.calls.some((call) => !call.refrozen))
    failures.push("summary-flex-guard-not-live");
  if (flex.total("unrecovered")) failures.push("summary-flex-did-not-recover");
  return { failures, coverageErrors: [], readings: [reading] };
}
