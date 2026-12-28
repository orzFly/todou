/**
 * Search jump-row width probes (T-446), serialized into a real Chromium page
 * by scripts/lib/browser-cdp.mjs's evaluate(). No imports, no closure
 * dependencies. The caller owns the authenticated page, the 390px viewport,
 * and getting the row on screen — the banner by navigating to /search?q=…,
 * the panel by typing into the box and waiting for the offer.
 *
 * Two surfaces, two different questions, and they are not interchangeable:
 *
 * - The banner sits in the page's ordinary flow with nothing containing it, so
 *   a ref it cannot fit pushes the document sideways. `document-scroll-overflow`.
 * - The offer panel is `overflow-y-auto`, which makes its computed `overflow-x`
 *   `auto` as well, so it is its own horizontal scroller and the page never
 *   moves at all. Grading that surface by `document.scrollWidth` yields an
 *   assertion that is green while the row is 972px out of reach — measured, not
 *   supposed. `panel-scroll-overflow` is the one that can see it.
 *
 * Both failures are always reported where they apply; the runner decides which
 * one a case requires and which one it requires to stay green, so the pair
 * above is itself checked rather than described.
 *
 * `probeShortRowParity` is the other direction: a ref with room to spare has to
 * render exactly as it did before any of this, judged against a replica built
 * from the pre-fix markup in the same box and the same fonts rather than
 * against numbers this code could compute for itself.
 *
 * A row that points at a comment signs it on a second line (T-869). Both probes
 * find that byline under the row's first line, and the first line of such a
 * row is still held to the replica: the second line is the only thing it adds.
 * `probeBadgeFold` narrows that byline a pixel at a time and grades what the
 * agent badge shows at every width.
 */

export async function probeRefRowWidth(options = {}, fault = {}) {
  // Each probe is serialized on its own and runs with nothing else in scope,
  // so the pre-fix classes are spelled out in both. Changing either copy
  // changes what this file means by "unchanged". The type and the colour are
  // any ref's (T-757); what stays pre-fix is the rigid `shrink-0`.
  const WAS = {
    ref: "shrink-0 todou-issue-ref",
  };
  const {
    surface = null,
    spelled = null,
    minimumRows = 1,
    author = null,
  } = options;
  if (surface !== "banner" && surface !== "panel") {
    throw new Error('surface must be "banner" or "panel"');
  }
  if (author !== null && spelled === null) {
    throw new Error("author names the byline of the row `spelled` names");
  }
  if (
    fault &&
    Object.keys(fault).some(
      (key) => key !== "rigidToken" && key !== "rigidByline",
    )
  ) {
    throw new Error("unknown search-wrap width fault");
  }
  if (fault?.rigidByline && author === null) {
    throw new Error("rigidByline needs the author of the row it stiffens");
  }
  await document.fonts.ready;
  const failures = [];
  const coverageErrors = [];
  const round = (value) =>
    Number.isFinite(value) ? Number(value.toFixed(2)) : null;
  const rectOf = (element) => {
    const r = element.getBoundingClientRect();
    return {
      left: round(r.left),
      right: round(r.right),
      top: round(r.top),
      width: round(r.width),
      height: round(r.height),
    };
  };

  const panel = document.querySelector('[role="listbox"]');
  const inPanel = (element) => panel !== null && panel.contains(element);
  const blocks = [...document.querySelectorAll("[data-jump-row]")].filter(
    (block) => inPanel(block) === (surface === "panel"),
  );
  if (surface === "panel" && panel === null) {
    return { ok: false, failures, coverageErrors: ["offer-panel-not-open"] };
  }
  if (blocks.length < minimumRows) {
    return {
      ok: false,
      failures,
      coverageErrors: ["too-few-ref-rows"],
      rows: blocks.length,
      wanted: minimumRows,
    };
  }
  const tokenOf = (block) => block.querySelector("[data-jump-part][title]");
  if (blocks.some((block) => tokenOf(block) === null)) {
    return { ok: false, failures, coverageErrors: ["ref-token-missing"] };
  }
  // The second line, where the row has one: under the first line, never inside
  // the block, so nothing the allocator does can reach it.
  const bylineOf = (block) =>
    block
      .closest("[data-jump-line]")
      ?.parentElement?.querySelector(":scope > [data-jump-byline]") ?? null;
  const signed =
    author === null
      ? null
      : (blocks.find(
          (block) => tokenOf(block).getAttribute("title") === spelled,
        ) ?? null);
  const byline = signed === null ? null : bylineOf(signed);
  if (author !== null && byline === null) {
    return { ok: false, failures, coverageErrors: ["byline-missing"] };
  }
  // The title and the author are drawn in the app's own face; a run measured
  // before it arrives would allocate against fallback metrics.
  const titleStyle = getComputedStyle(blocks[0]);
  if (
    !titleStyle.fontFamily.includes("Atkinson Hyperlegible Next UI") ||
    !document.fonts.check(
      `${titleStyle.fontSize} "Atkinson Hyperlegible Next UI"`,
    )
  ) {
    coverageErrors.push("row-font-not-loaded");
  }

  const restore = [];
  try {
    if (fault?.rigidToken) {
      for (const block of blocks) {
        const token = tokenOf(block);
        restore.push({ element: token, className: token.className });
        // Both halves at once, which is the only way this fault reproduces the
        // report: putting `shrink-0` back while the allocator still hands out
        // widths leaves the elision doing its job and the row still fits.
        token.className = WAS.ref;
        for (const clipped of block.querySelectorAll("[style]")) {
          restore.push({ element: clipped, width: clipped.style.width });
          clipped.style.removeProperty("width");
        }
      }
      if (blocks.some((block) => tokenOf(block).className !== WAS.ref)) {
        coverageErrors.push("fault-not-applied");
      }
    }
    if (fault?.rigidByline) {
      // The left half of the byline — who wrote it and the badge — refusing
      // to give anything up: the arrangement the second line exists to avoid.
      const who = byline.firstElementChild;
      restore.push({ element: who, cssText: who.style.cssText });
      who.style.flexShrink = "0";
      who.style.minWidth = "max-content";
      if (getComputedStyle(who).flexShrink !== "0") {
        coverageErrors.push("fault-not-applied");
      }
    }
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );

    // Integer CSSOM dimensions on both: one extra pixel is one pixel the
    // reader has to travel to.
    const documentWidth = {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
    // Which elements actually cross the right edge, outermost only. A
    // page-level number says the page is wide; this says who made it wide, and
    // without it a surface is graded for whatever else happens to share its
    // page — which is how T-500's account chip nearly ended up in this card.
    const offenders = [];
    if (documentWidth.scrollWidth > documentWidth.clientWidth) {
      failures.push("document-scroll-overflow");
      for (const element of document.querySelectorAll("body *")) {
        const r = element.getBoundingClientRect();
        if (r.width === 0 || r.right <= documentWidth.clientWidth + 0.5)
          continue;
        if (offenders.some((entry) => entry.element.contains(element)))
          continue;
        offenders.push({
          element,
          tag: element.tagName.toLowerCase(),
          className: element.className?.baseVal ?? element.className ?? "",
          right: round(r.right),
          width: round(r.width),
          text: (element.textContent ?? "").trim().slice(0, 60),
          inRefRow: blocks.some(
            (block) => block.contains(element) || element.contains(block),
          ),
        });
      }
    }
    const panelWidth =
      panel === null
        ? null
        : {
            scrollWidth: panel.scrollWidth,
            clientWidth: panel.clientWidth,
            overflowX: getComputedStyle(panel).overflowX,
          };
    if (surface === "panel") {
      if (panelWidth.scrollWidth > panelWidth.clientWidth) {
        failures.push("panel-scroll-overflow");
      }
      // The reason the page-level number is useless here. A panel that had
      // stopped containing its own overflow would move the failure to the
      // document and quietly make the pair above agree again.
      if (panelWidth.overflowX === "visible") {
        coverageErrors.push("panel-no-longer-its-own-scroller");
      }
    }

    const rows = blocks.map((block) => {
      const token = tokenOf(block);
      const parts = [...block.children].filter((child) =>
        child.hasAttribute("data-jump-part"),
      );
      return {
        spelled: token.getAttribute("title"),
        text: token.textContent,
        elided: block.querySelectorAll("[style]").length,
        wrapped: round(block.getBoundingClientRect().height),
        block: {
          scrollWidth: block.scrollWidth,
          clientWidth: block.clientWidth,
        },
        row: rectOf(block.parentElement),
        parts: parts.map((part) => ({
          width: rectOf(part).width,
          text: part.textContent,
        })),
      };
    });
    if (spelled !== null) {
      const named = rows.find((row) => row.spelled === spelled);
      if (named === undefined) coverageErrors.push("named-ref-row-missing");
      // Elision is a matter of painting. A token whose DOM lost characters
      // has been truncated instead, and hovering it would confirm a lie.
      else if (named.text !== spelled) failures.push("ref-text-truncated");
    }
    if (rows.some((row) => row.spelled === null || row.spelled === "")) {
      failures.push("ref-title-missing");
    }
    // What the row itself is answerable for, on either surface and regardless
    // of what else shares its page. The two numbers above say whether the
    // surface travels; this one says whether the row made it travel.
    if (rows.some((row) => row.block.scrollWidth > row.block.clientWidth)) {
      failures.push("ref-row-overflow");
    }
    // The byline's own two numbers, for the same reason as the block's: the
    // surface may contain what the line could not, and still be wrong.
    const signature =
      byline === null
        ? null
        : {
            scrollWidth: byline.scrollWidth,
            clientWidth: byline.clientWidth,
            row: rectOf(byline),
            text: byline.textContent,
          };
    if (signature !== null) {
      if (signature.scrollWidth > signature.clientWidth) {
        failures.push("byline-overflow");
      }
      // Ellipsis is painting here too: a name that lost characters in the
      // DOM would read out shortened as well.
      if (!signature.text.includes(author)) {
        failures.push("byline-name-truncated");
      }
    }

    return {
      ok: failures.length === 0 && coverageErrors.length === 0,
      failures,
      coverageErrors,
      surface,
      fault: Boolean(fault?.rigidToken || fault?.rigidByline),
      viewportWidth: document.documentElement.clientWidth,
      documentWidth,
      panelWidth,
      byline: signature,
      // eslint-disable-next-line no-unused-vars -- the node stays out of the report
      overflowing: offenders.map(({ element, ...entry }) => entry),
      rows,
    };
  } finally {
    for (const entry of restore.reverse()) {
      if (entry.className !== undefined)
        entry.element.className = entry.className;
      else if (entry.cssText !== undefined)
        entry.element.style.cssText = entry.cssText;
      else entry.element.style.width = entry.width;
    }
  }
}

/**
 * A ref with room to spare, against a replica of the markup it had before
 * T-446: same box, same fonts, same status pill, the pre-fix classes written
 * out below. Every child is compared by width and by where it sits inside the
 * row, because the symptom of getting this wrong is a few pixels of vertical
 * drift rather than anything that overflows.
 *
 * The replica is the expectation, and nothing in it is computed by the code
 * under test. `itemsStart` is its red: the row centring its line is what
 * keeps a single-line row where it was, and taking that away moves the text
 * against a status pill that stays put. It is taken away inline, over
 * whichever rule centres the row: the replica wears the row's classes, so a
 * fault made of one would also have to know which class that is (T-1039).
 *
 * A row with a byline is graded on its first line alone, against the replica
 * of that line: the icon comes out of the slot that pins it there, the pill
 * out of the first line it shares with the block, and the row's height is not
 * compared because the second line is meant to add to it. `slotUnsized` is
 * that case's red: the slot is one line tall so that the icon is centred on
 * the first line, and without its height the icon sits at the top of the row.
 */
export async function probeShortRowParity(options = {}, fault = {}) {
  // Its own copy; see the note in probeRefRowWidth.
  const WAS = {
    ref: "shrink-0 todou-issue-ref",
    pill: "ml-auto",
  };
  const SLOT_HEIGHT = "h-[1lh]";
  const {
    spelled = null,
    titleClassName = "truncate",
    author = null,
  } = options;
  if (typeof spelled !== "string" || spelled === "") {
    throw new Error("spelled must name the row to compare");
  }
  if (
    fault &&
    Object.keys(fault).some(
      (key) => key !== "itemsStart" && key !== "slotUnsized",
    )
  ) {
    throw new Error("unknown short-row parity fault");
  }
  await document.fonts.ready;
  const failures = [];
  const coverageErrors = [];
  const epsilon = 0.5; // Subpixel rounding tolerance, not a layout target.
  const round = (value) =>
    Number.isFinite(value) ? Number(value.toFixed(2)) : null;

  const block = [...document.querySelectorAll("[data-jump-row]")].find(
    (candidate) =>
      candidate
        .querySelector("[data-jump-part][title]")
        ?.getAttribute("title") === spelled,
  );
  if (block === undefined) {
    return { ok: false, failures, coverageErrors: ["named-ref-row-missing"] };
  }
  // A ref the allocator had to clip is not the case this grades: the whole
  // claim is about the rows that never came under pressure.
  if (block.querySelectorAll("[style]").length > 0) {
    return { ok: false, failures, coverageErrors: ["short-ref-was-elided"] };
  }
  // The link, not the block's parent: on a row with a byline the block sits
  // in a column with the second line under it.
  const row = block.closest("a");
  if (row === null) {
    return { ok: false, failures, coverageErrors: ["row-link-missing"] };
  }
  const alignItems = row.style.alignItems;
  const line = block.closest("[data-jump-line]");
  const byline =
    line?.parentElement?.querySelector(":scope > [data-jump-byline]") ?? null;
  if ((author === null) !== (byline === null)) {
    return {
      ok: false,
      failures,
      coverageErrors: [
        author === null ? "unexpected-byline" : "byline-missing",
      ],
    };
  }
  if (byline !== null && !byline.textContent.includes(author)) {
    return { ok: false, failures, coverageErrors: ["byline-author-differs"] };
  }
  // Ref and title. The author used to be a third, beside them on this line.
  const parts = [...block.children].filter((child) =>
    child.hasAttribute("data-jump-part"),
  );
  if (parts.length !== 2) {
    return {
      ok: false,
      failures,
      coverageErrors: ["unexpected-row-structure"],
      parts: parts.length,
    };
  }
  const slots = [...row.querySelectorAll(":scope > [data-jump-slot]")];
  if (byline !== null && slots.length !== 1) {
    return {
      ok: false,
      failures,
      coverageErrors: ["unexpected-row-structure"],
      slots: slots.length,
    };
  }
  const siblings = [...row.children];
  const icon =
    byline !== null
      ? slots[0].firstElementChild
      : siblings[0] === block
        ? null
        : siblings[0];
  const lineEnd = byline !== null ? line.lastElementChild : siblings.at(-1);
  const pill = lineEnd === block ? null : lineEnd;
  if (icon === null) {
    return {
      ok: false,
      failures,
      coverageErrors: ["unexpected-row-structure"],
    };
  }

  const replica = document.createElement(row.tagName);
  replica.className = row.className;
  const href = row.getAttribute("href");
  if (href !== null) replica.setAttribute("href", href);
  replica.append(icon.cloneNode(true));
  const written = [
    [parts[0].textContent, WAS.ref],
    [parts[1].textContent, titleClassName],
  ];
  for (const [text, className] of written) {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    replica.append(span);
  }
  if (pill !== null) {
    const copy = pill.cloneNode(true);
    copy.className = `${pill.className} ${WAS.pill}`;
    replica.append(copy);
  }

  const slotClasses = slots.map((slot) => slot.className);
  try {
    if (fault?.itemsStart) {
      row.style.alignItems = "flex-start";
      if (getComputedStyle(row).alignItems !== "flex-start") {
        coverageErrors.push("fault-not-confirmed");
      }
    }
    if (fault?.slotUnsized) {
      if (slots.length === 0) coverageErrors.push("fault-not-applicable");
      for (const slot of slots) {
        const tall = slot.getBoundingClientRect().height;
        slot.classList.remove(SLOT_HEIGHT);
        if (slot.getBoundingClientRect().height === tall) {
          coverageErrors.push("fault-not-confirmed");
        }
      }
    }
    row.insertAdjacentElement("afterend", replica);
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );

    const rowRect = row.getBoundingClientRect();
    const replicaRect = replica.getBoundingClientRect();
    const madeOf = (element, origin) => {
      const r = element.getBoundingClientRect();
      return {
        width: round(r.width),
        x: round(r.left - origin.left),
        y: round(r.top - origin.top),
        text: element.textContent,
      };
    };
    const mine = [icon, ...parts, ...(pill === null ? [] : [pill])].map(
      (element) => madeOf(element, rowRect),
    );
    const theirs = [...replica.children].map((element) =>
      madeOf(element, replicaRect),
    );
    if (mine.length !== theirs.length) {
      coverageErrors.push("replica-shape-mismatch");
    } else {
      for (const [index, want] of theirs.entries()) {
        const got = mine[index];
        if (got.text !== want.text) failures.push("short-ref-text-changed");
        if (Math.abs(got.width - want.width) > epsilon)
          failures.push("short-ref-width-changed");
        if (
          Math.abs(got.x - want.x) > epsilon ||
          Math.abs(got.y - want.y) > epsilon
        ) {
          failures.push("short-ref-offset-changed");
        }
      }
    }
    if (byline === null) {
      if (Math.abs(rowRect.height - replicaRect.height) > epsilon) {
        failures.push("short-ref-height-changed");
      }
    } else if (
      byline.getBoundingClientRect().top <
      block.getBoundingClientRect().bottom - epsilon
    ) {
      failures.push("byline-overlaps-first-line");
    }
    if (Math.abs(rowRect.width - replicaRect.width) > epsilon) {
      coverageErrors.push("replica-box-differs");
    }

    return {
      ok: failures.length === 0 && coverageErrors.length === 0,
      failures,
      coverageErrors,
      spelled,
      byline: byline !== null,
      fault: Boolean(fault?.itemsStart || fault?.slotUnsized),
      viewportWidth: document.documentElement.clientWidth,
      geometry: {
        row: { width: round(rowRect.width), height: round(rowRect.height) },
        replica: {
          width: round(replicaRect.width),
          height: round(replicaRect.height),
        },
        mine,
        theirs,
      },
    };
  } finally {
    replica.remove();
    row.style.alignItems = alignItems;
    for (const [index, slot] of slots.entries()) {
      slot.className = slotClasses[index];
    }
  }
}

/**
 * The agent badge under a comment row, narrowed a pixel at a time (T-869).
 *
 * An ellipsis never replaces a line's first character — the browser clips it
 * instead — so a model squeezed below its first letter and the `…` used to
 * read as a different, one-letter model: `✳ c`. At every width the badge's
 * text has to be whole, cut with at least that much showing, or wrapped out of
 * sight below the icon. Each of the three has to happen somewhere in the
 * sweep, or the check proved nothing; `badgeUnfolded` takes the wrap away and
 * is its red.
 */
export async function probeBadgeFold(options = {}, fault = {}) {
  // `from` may be wider than the row: the badge's arrangement depends only on
  // the byline's own width, and a 390px row starts with the model already cut.
  const { spelled = null, author = null, from = null, floor = 120 } = options;
  if (typeof spelled !== "string" || spelled === "") {
    throw new Error("spelled must name the row to sweep");
  }
  if (typeof author !== "string" || author === "") {
    throw new Error("author must name the row's writer");
  }
  if (fault && Object.keys(fault).some((key) => key !== "badgeUnfolded")) {
    throw new Error("unknown badge fold fault");
  }
  await document.fonts.ready;
  const failures = [];
  const coverageErrors = [];
  const round = (value) => Number(value.toFixed(2));

  const panel = document.querySelector('[role="listbox"]');
  const block = [...document.querySelectorAll("[data-jump-row]")].find(
    (candidate) =>
      (panel === null || !panel.contains(candidate)) &&
      candidate
        .querySelector("[data-jump-part][title]")
        ?.getAttribute("title") === spelled,
  );
  if (block === undefined) {
    return { ok: false, failures, coverageErrors: ["named-ref-row-missing"] };
  }
  const byline =
    block
      .closest("[data-jump-line]")
      ?.parentElement?.querySelector(":scope > [data-jump-byline]") ?? null;
  if (byline === null || !byline.textContent.includes(author)) {
    return { ok: false, failures, coverageErrors: ["byline-missing"] };
  }
  const badge = byline.querySelector('[data-testid="agent-context-badge"]');
  const text = badge?.querySelector(":scope > span") ?? null;
  if (text === null) {
    return { ok: false, failures, coverageErrors: ["badge-missing"] };
  }

  // What the first letter and its ellipsis need, in the text's own face.
  const face = getComputedStyle(text);
  const measure = document.createElement("span");
  for (const property of [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "fontStyle",
    "fontStretch",
    "letterSpacing",
  ]) {
    measure.style[property] = face[property];
  }
  measure.style.position = "absolute";
  measure.style.visibility = "hidden";
  measure.style.whiteSpace = "nowrap";
  measure.textContent = `${Array.from(text.textContent)[0]}…`;
  document.body.append(measure);
  const need = measure.getBoundingClientRect().width;
  measure.remove();

  const pristine = { width: byline.style.width, wrap: badge.style.flexWrap };
  const states = { whole: 0, cut: 0, folded: 0, empty: 0 };
  const slivers = [];
  try {
    if (fault?.badgeUnfolded) {
      badge.style.flexWrap = "nowrap";
      if (getComputedStyle(badge).flexWrap !== "nowrap") {
        coverageErrors.push("fault-not-applied");
      }
    }
    const start = from ?? Math.floor(byline.getBoundingClientRect().width);
    if (start <= floor) coverageErrors.push("sweep-empty");
    for (let width = start; width >= floor; width--) {
      byline.style.width = `${width}px`;
      const box = badge.getBoundingClientRect();
      const run = text.getBoundingClientRect();
      // Wrapped onto the badge's second line, below its clipped edge.
      if ((run.top + run.bottom) / 2 > box.bottom - 1) {
        states.folded++;
        continue;
      }
      const shown = Math.max(
        0,
        Math.min(text.clientWidth, box.right - run.left),
      );
      if (text.scrollWidth <= text.clientWidth) states.whole++;
      else if (shown <= 0.5) states.empty++;
      else if (shown + 0.5 < need) slivers.push({ width, shown: round(shown) });
      else states.cut++;
    }
  } finally {
    byline.style.width = pristine.width;
    badge.style.flexWrap = pristine.wrap;
  }
  if (slivers.length > 0) failures.push("badge-text-sliver");
  if (
    !fault?.badgeUnfolded &&
    (states.whole === 0 || states.cut === 0 || states.folded === 0)
  ) {
    coverageErrors.push("badge-fold-unexercised");
  }

  return {
    ok: failures.length === 0 && coverageErrors.length === 0,
    failures,
    coverageErrors,
    spelled,
    fault: Boolean(fault?.badgeUnfolded),
    viewportWidth: document.documentElement.clientWidth,
    need: round(need),
    states,
    slivers: slivers.slice(0, 5),
    sliverCount: slivers.length,
  };
}

/**
 * Run inside Chromium: of each spec file's hit, how wide its words stand and
 * whether the file is on their line. `fileFirst` puts back the columns of
 * before T-1181, in which the file never wrapped.
 */
export function probeHitWords({ short, long }, { fileFirst = false } = {}) {
  const failures = [];
  const measured = {};
  const undo = [];
  const set = (element, property, value) => {
    const before = element.style.getPropertyValue(property);
    element.style.setProperty(property, value);
    undo.push(() => element.style.setProperty(property, before));
  };
  const rows = [...document.querySelectorAll('li > a[href*="/spec?file="]')];
  const wide = innerWidth >= 1024;
  for (const path of [short, ...long]) {
    const row = rows.find((each) => each.textContent.includes(`${path} · v1`));
    const file = row?.querySelector(".todou-search-hit-meta");
    const words = row?.querySelector(".todou-search-hit-snippet");
    if (!file || !words) return { coverageErrors: [`no-hit:${path}`] };
    if (fileFirst) {
      set(row, "display", "grid");
      set(
        row,
        "grid-template-columns",
        wide ? "auto auto minmax(0, 1fr) auto" : "auto minmax(0, 1fr)",
      );
      set(file, "white-space", "nowrap");
      set(file, "max-width", "none");
    }
    const [at, of, box] = [file, words, row].map((element) =>
      element.getBoundingClientRect(),
    );
    const beside = of.left >= at.right;
    measured[path] = { file: at.width, words: of.width, beside };
    if (of.width < 160) failures.push("words-squeezed");
    if (at.right > box.right || of.right > box.right)
      failures.push("past-the-row");
    if (path === short && !beside) failures.push("short-name-alone");
  }
  for (const restore of undo) restore();
  return { failures: [...new Set(failures)], measured };
}

/**
 * Run inside Chromium: of each card found by its title, whether when it was
 * written and its state stand on one line of letters, the title's first, and
 * whether the row is as high as the title alone makes it. `centred` puts back
 * the byline of before T-1209, in the middle of a title however many lines
 * that has.
 */
export function probeHeadLine(titles, { centred = false } = {}) {
  const failures = [];
  const measured = {};
  const undo = [];
  const set = (element, property, value) => {
    const before = element.style.getPropertyValue(property);
    element.style.setProperty(property, value);
    undo.push(() => element.style.setProperty(property, before));
  };
  // Where the foot of an empty inline box stands is where the letters do.
  const letters = (element) => {
    const mark = document.createElement("span");
    mark.style.cssText = "display:inline-block;width:0;height:0";
    element.prepend(mark);
    const { bottom } = mark.getBoundingClientRect();
    mark.remove();
    return bottom;
  };
  const middle = (element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return (top + bottom) / 2;
  };
  const lines = [...document.querySelectorAll(".todou-search-group-line")];
  for (const [name, title] of Object.entries(titles)) {
    const line = lines.find((each) => each.textContent.includes(title));
    const byline = line?.querySelector('[data-byline="wide"]');
    const time = byline?.querySelector("time");
    const face = byline?.querySelector(".todou-user-avatar");
    const state = line?.querySelector(".todou-status-pill > :last-child");
    const words = line?.querySelector(".todou-search-group-title");
    if (!time || !face || !state || time.getClientRects().length === 0)
      return { coverageErrors: [`no-byline:${name}`] };
    if (centred) {
      set(byline, "align-items", "center");
      set(byline, "align-self", "center");
    }
    const off = letters(state) - letters(time);
    const above = middle(time) - middle(face);
    const lower = letters(time) - letters(words);
    const taller =
      line.getBoundingClientRect().height -
      words.getBoundingClientRect().height;
    measured[name] = { off, above, lower, taller };
    if (Math.abs(off) > 0.25) failures.push(`state-off-the-time:${name}`);
    if (Math.abs(lower) > 0.25) failures.push(`time-off-the-title:${name}`);
    if (Math.abs(above) > 0.75) failures.push(`face-off-the-time:${name}`);
    if (taller > 0.25) failures.push(`row-taller-than-title:${name}`);
  }
  const { long } = titles;
  const wraps =
    lines
      .find((each) => each.textContent.includes(long))
      .querySelector(".todou-search-group-title")
      .getBoundingClientRect().height > 30;
  for (const restore of undo) restore();
  return { failures, measured, wraps };
}

/**
 * Run inside Chromium: the box of the first word that is painted as found.
 * `thin` gives it a ground and an ink of a page's own, as before T-1211: of
 * those, high contrast keeps nothing but how thin the ground is.
 */
export function boxOfFoundWord({ thin = false } = {}) {
  const word = document.querySelector(".todou-search-highlight");
  if (word === null) return null;
  word.style.cssText = thin
    ? "background-color:rgb(0 0 0/.15);color:rgb(0 0 0)"
    : "";
  const { x, y, width, height } = word.getBoundingClientRect();
  return { x: x + scrollX, y: y + scrollY, width, height };
}

/**
 * Run inside Chromium: whether the word in a photograph can be read on its
 * ground, and its ground told from the page's.
 */
export async function probeFoundWord(photograph) {
  const image = new Image();
  image.src = `data:image/png;base64,${photograph}`;
  await image.decode();
  const { width, height } = image;
  const g = new OffscreenCanvas(width, height).getContext("2d");
  g.drawImage(image, 0, 0);
  const { data } = g.getImageData(0, 0, width, height);
  const seen = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const colour = data.slice(i, i + 3).join();
    seen.set(colour, (seen.get(colour) ?? 0) + 1);
  }
  const most = [...seen].sort((a, b) => b[1] - a[1]);
  const rgb = (colour) => colour.split(",").map(Number);
  const light = (colour) =>
    rgb(colour)
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => {
    const [more, less] = [light(a), light(b)].sort((p, q) => q - p);
    return (more + 0.05) / (less + 0.05);
  };
  const [ground] = most[0];
  // Its strokes at their fullest: an edge is a mixture.
  const contrast = Math.max(...most.map(([colour]) => ratio(colour, ground)));
  const page = document.createElement("span");
  page.style.color = "Canvas";
  document.body.append(page);
  const canvas = getComputedStyle(page).color.match(/\d+/g).join();
  page.remove();
  const apart = Math.max(
    ...rgb(ground).map((v, i) => Math.abs(v - rgb(canvas)[i])),
  );
  const failures = [];
  if (contrast < 4.5) failures.push("word-unread");
  if (apart < 128) failures.push("ground-unseen");
  return {
    failures,
    measured: { ground, canvas, contrast: Math.round(contrast * 100) / 100 },
  };
}
