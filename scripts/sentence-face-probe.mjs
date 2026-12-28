/*
 * Browser probe for T-1207: a status or a label that a timeline sentence
 * names stands on the baseline of the words beside it.
 *
 * `align-middle` had it hang 0.6px under them. Layout says 0.6 and a screen
 * draws a whole pixel, and the rows of user-baseline-smoke.mjs could not see
 * it: they hold a sentence against its author's name, never against what the
 * sentence itself holds.
 *
 * Like pill-parity-probe.mjs this module has no imports, because the runner
 * ships the function through `fn.toString()`.
 */

/**
 * Run inside Chromium. Measures every face in every sentence, then again with
 * `align-middle` put back on each, and once more with that taken off.
 */
export function probeSentenceFaces() {
  const EPSILON = 0.125;
  const FACE = ".todou-status-pill, [data-label-group]";
  /** The rows whose faces stand in running text at every width. */
  const INLINE = ["closed", "moved", "labelled"];
  const sections = [...INLINE, "collapsed-group"].map((id) => ({
    id,
    root: document.getElementById(`fixture-${id}`),
  }));

  const ascents = new Map();
  /** From the top of a text's own box to its baseline, as layout has it. */
  const ascentOf = (element) => {
    const style = getComputedStyle(element);
    const font = [style.fontWeight, style.fontSize, style.fontFamily].join();
    if (!ascents.has(font)) {
      const line = document.createElement("div");
      line.style.cssText =
        "position:absolute;visibility:hidden;white-space:nowrap;line-height:60px";
      const text = document.createElement("span");
      text.textContent = "Hx";
      for (const name of ["fontWeight", "fontSize", "fontFamily"]) {
        text.style[name] = style[name];
      }
      const marker = document.createElement("span");
      marker.style.cssText = "display:inline-block;width:0;height:0";
      line.append(text, marker);
      document.body.append(line);
      ascents.set(
        font,
        marker.getBoundingClientRect().bottom - text.getClientRects()[0].top,
      );
      line.remove();
    }
    return ascents.get(font);
  };

  /** Each piece of text under `root`, line by line, with its baseline. */
  const linesOf = (root, skip) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const lines = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const host = node.parentElement;
      if (!node.data.trim() || (skip && host.closest(skip))) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const { top, bottom, width } of range.getClientRects()) {
        // A line that holds nothing but the space a sentence broke at.
        if (width < 2) continue;
        lines.push({
          words: node.data.trim(),
          top,
          bottom,
          baseline: top + ascentOf(host),
        });
      }
    }
    return lines;
  };

  /** How far under the words of its line each face's name stands. */
  const measure = () => {
    const found = [];
    for (const { id, root } of sections) {
      const sentence = root?.querySelector(".todou-event-head-row-sentence");
      const words = sentence ? linesOf(sentence, FACE) : [];
      for (const face of sentence?.querySelectorAll(FACE) ?? []) {
        const [name] = linesOf(face);
        for (const beside of words) {
          if (beside.top >= name.bottom || beside.bottom <= name.top) continue;
          found.push({
            id,
            pair: `${beside.words} | ${name.words}`,
            under: Math.round((name.baseline - beside.baseline) * 1000) / 1000,
          });
        }
      }
    }
    return found;
  };

  const off = (found) => found.filter(({ under }) => Math.abs(under) > EPSILON);

  const clean = measure();
  const unmeasured = sections
    .map(({ id }) => id)
    // On a phone the merged row's statuses may have a line to themselves.
    .filter((id) => INLINE.includes(id) || window.innerWidth >= 640)
    .filter((id) => !clean.some((entry) => entry.id === id));
  const faces = sections.flatMap(({ root }) => [
    ...(root?.querySelectorAll(FACE) ?? []),
  ]);
  for (const face of faces) face.style.verticalAlign = "middle";
  const faulted = off(measure());
  for (const face of faces) face.style.removeProperty("vertical-align");

  return {
    status: "ok",
    measured: clean.length,
    unmeasured,
    clean: off(clean),
    unseen: INLINE.filter((id) => !faulted.some((entry) => entry.id === id)),
    restored: off(measure()),
  };
}

/** The verdict, outside the page: silence on the damaged rows is a failure. */
export function assessSentenceFaces(measured) {
  if (measured?.status !== "ok") return ["sentence faces did not run"];
  const failures = [];
  const list = (entries) =>
    entries.map(({ pair, under }) => `${pair} (${under}px)`).join(", ");
  if (measured.unmeasured.length > 0) {
    failures.push(`nothing measured in: ${measured.unmeasured.join(", ")}`);
  }
  if (measured.clean.length > 0) {
    failures.push(`off the words' baseline: ${list(measured.clean)}`);
  }
  if (measured.unseen.length > 0) {
    failures.push(
      `\`align-middle\` put back went unnoticed in: ${measured.unseen.join(", ")}`,
    );
  }
  if (measured.restored.length > 0) {
    failures.push(`the fault did not come off: ${list(measured.restored)}`);
  }
  return failures;
}
