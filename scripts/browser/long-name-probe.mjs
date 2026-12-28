/*
 * Browser probe for the surfaces a long display name pushes off screen.
 * Serialized into a real Chromium page by scripts/lib/browser-cdp.mjs's
 * evaluate(), so it has no imports and can only reach the DOM.
 *
 * The shell header's account button (T-500) and an event row's inline author
 * (T-501). Both are `UserChip` under a name that does not fit, and each was
 * measured running past a 390px viewport — 572 and 475 — while the issue
 * header's own chip, fixed in T-486, stayed inside. And the project's name in
 * that header, which on a phone the account's name used to take the room of
 * (T-1178): it is graded by whether it is cut. And the header's own marks, the
 * logo, the project's icon and the switcher, which a long account name used to
 * push out between 640 and 900 (T-1249): each is graded by whether all of it is
 * painted.
 *
 * The bar a card's title is pinned in, on a phone, is graded by what is left
 * of the title beside a long status, and by its Details button (T-1251).
 *
 * The head of a comment and of the description is graded, in a window wider than
 * a phone, by its author, time and buttons standing on one line (T-1270).
 *
 * Any other page is graded by the document not scrolling sideways, by nothing
 * painted past the window, by the controls it names in `pressable`, which a
 * name drawn over them would take the press from, and by the words it names in
 * `legible`, which another name's length may shorten and not push out.
 *
 * What counts as "off screen" is the painted box, not the layout box. A chip
 * that ellipsises still has a full-width name span inside it; that span's
 * rectangle reaches past the viewport and is clipped to nothing, and reading
 * rectangles alone reports it as an overflow that no reader can see and no
 * scrollbar answers. Every rectangle here is intersected with the clipping
 * ancestors above it first.
 */

/**
 * Run inside Chromium. `faults` restores a pre-fix shape before measuring and
 * is undone by the caller reloading, never by this function: a clean read on a
 * mutated page is not a restore.
 */
export async function probeLongNameOverflow(options = {}) {
  const {
    faults = {},
    expectPressure = true,
    // Which surfaces this page is expected to draw: the issue list has no
    // event row, and a surface the page never had is not a missing one.
    surfaces: graded = ["account-button", "event-author"],
    // Selectors of controls that have to be there, whole and uncovered.
    pressable = [],
    // Selectors of words, of each of which a few letters have to be left.
    legible = [],
    // A stylesheet that puts a row back to how it was drawn before its fix.
    faultCss = "",
  } = options;
  const known = [
    "accountUnshrinkable",
    "chipUncapped",
    "accountNamed",
    "marksGiveWay",
  ];
  if (Object.keys(faults).some((key) => !known.includes(key))) {
    throw new Error("unknown long-name fault");
  }
  await document.fonts.ready;

  const round = (value) =>
    Number.isFinite(value) ? Number(value.toFixed(3)) : null;
  const clips = (value) => ["auto", "clip", "hidden", "scroll"].includes(value);
  /** The box actually painted: the rectangle, cut down by every clipper. */
  const painted = (element) => {
    const box = element.getBoundingClientRect();
    let { left, right } = box;
    for (
      let parent = element.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      const style = getComputedStyle(parent);
      if (!clips(style.overflowX)) continue;
      const bounds = parent.getBoundingClientRect();
      const margin = parseFloat(style.overflowClipMargin) || 0;
      left = Math.max(left, bounds.left - margin);
      right = Math.min(right, bounds.right + margin);
    }
    return { left, right };
  };
  const paintedRight = (element) => painted(element).right;
  const viewport = document.documentElement.clientWidth;

  const header = document.querySelector("header");
  const row = header?.querySelector('[data-shell-row="primary"]');
  const account = row
    ? [...row.querySelectorAll("button")].find((button) =>
        button.querySelector('[data-slot="avatar"]'),
      )
    : null;
  const eventAuthor = document.querySelector(
    '[id^="event-"] a[href^="/users/"]',
  );

  if (faults.accountUnshrinkable && account) {
    // The cluster and the button as they stood before T-500: content-sized and
    // refusing to narrow, so the name has no way to reach the ellipsis.
    account.parentElement.style.flex = "0 0 auto";
    account.parentElement.style.minWidth = "auto";
    account.parentElement.style.maxWidth = "none";
    account.style.flexShrink = "0";
    account.style.minWidth = "auto";
    account.style.maxWidth = "none";
  }
  if (faults.marksGiveWay && account) {
    // Everything before the tabs as it was before T-1249: a box that gives way
    // first, and down to nothing, to a name as long as it likes.
    const breadcrumb = row.querySelector(".todou-masthead-breadcrumb");
    breadcrumb.style.flex = "0 1000 auto";
    breadcrumb.style.minWidth = "0";
    account.parentElement.style.flex = "0 1 auto";
    account.parentElement.style.maxWidth = "none";
    account.style.maxWidth = "none";
  }
  if (faults.accountNamed && account) {
    // As wide as it was with a name of a dozen letters in it, before T-1178.
    account.style.width = "124px";
  }
  if (faults.chipUncapped) {
    // The chip's percentage cap taken off, which is what let an inline-block
    // author in a sentence grow without bound before T-501; and its giving way
    // where the sentence is a row.
    const style = document.createElement("style");
    style.dataset.longNameFault = "chipUncapped";
    style.textContent =
      'a[href^="/users/"], span[class*="inline-block"]{max-width:none !important;flex-shrink:0 !important}';
    document.head.append(style);
  }
  if (faultCss !== "") {
    const style = document.createElement("style");
    style.dataset.longNameFault = "css";
    style.textContent = faultCss;
    document.head.append(style);
  }
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );

  const coverageErrors = [];
  const failures = [];
  const surfaces = {};
  const measure = (name, element) => {
    if (!element) {
      coverageErrors.push(`${name}-not-rendered`);
      return;
    }
    const box = element.getBoundingClientRect();
    const right = paintedRight(element);
    // The name inside the chip, which is what ellipsises; a case where it has
    // not been asked to give anything up is a case that graded nothing.
    const truncating =
      element.querySelector(".todou-user-chip-name")?.parentElement ?? null;
    const ellipsised =
      truncating !== null &&
      getComputedStyle(truncating).textOverflow === "ellipsis" &&
      truncating.scrollWidth > truncating.clientWidth + 0.5;
    surfaces[name] = {
      width: round(box.width),
      right: round(box.right),
      paintedRight: round(right),
      pastViewport: round(right - viewport),
      ellipsised,
      title: element.getAttribute("title"),
      text: element.textContent.trim().length,
    };
    if (right > viewport + 0.5) failures.push(`${name}-past-viewport`);
    if (truncating === null) {
      coverageErrors.push(`${name}-name-not-found`);
    } else if (expectPressure && !ellipsised) {
      coverageErrors.push(`${name}-name-not-under-pressure`);
    }
  };
  if (graded.includes("account-button")) measure("account-button", account);
  if (graded.includes("event-author")) measure("event-author", eventAuthor);
  if (graded.includes("project-name")) {
    const name = row?.querySelector('a[href^="/projects/"] > span:last-child');
    if (!name) coverageErrors.push("project-name-not-rendered");
    else {
      surfaces["project-name"] = {
        text: name.textContent,
        drawn: name.clientWidth,
        needs: name.scrollWidth,
      };
      if (name.scrollWidth > name.clientWidth + 0.5)
        failures.push("project-name-cut");
    }
  }

  if (graded.includes("header-marks")) {
    const marks = {
      logo: row?.querySelector(".todou-masthead-mark"),
      icon: row?.querySelector(".todou-project-icon"),
      switcher: row?.querySelector('button[aria-label="Switch project"]'),
    };
    for (const [name, element] of Object.entries(marks)) {
      if (!element) {
        coverageErrors.push(`${name}-not-rendered`);
        continue;
      }
      const { width } = element.getBoundingClientRect();
      const { left, right } = painted(element);
      const drawn = Math.max(0, right - left);
      surfaces[name] = { width: round(width), drawn: round(drawn) };
      if (width === 0 || drawn < width - 0.5) failures.push(`${name}-cut`);
    }
  }

  if (graded.includes("pinned-bar")) {
    window.scrollTo(0, document.documentElement.scrollHeight / 2);
    const bar = '[data-testid="floating-title-bar"]';
    for (let i = 0; i < 60; i++) {
      if (document.querySelector(`${bar}[data-state="shown"]`)) break;
      await new Promise(requestAnimationFrame);
    }
    const title = document.querySelector(
      `${bar}[data-state="shown"] .todou-compact-issue-identity-title`,
    );
    const details = document.querySelector(
      '[data-testid="issue-return-row-controls"] button[aria-label="Details"]',
    );
    if (!title || !details) coverageErrors.push("pinned-bar-not-shown");
    else {
      const seen = (element) => {
        const { left, right } = painted(element);
        return Math.max(0, Math.min(right, viewport) - left);
      };
      surfaces["pinned-bar"] = {
        title: round(seen(title)),
        details: round(seen(details)),
      };
      // Three letters and the ellipsis, at the least.
      if (seen(title) < 48) failures.push("pinned-title-gone");
      if (seen(details) < details.getBoundingClientRect().width - 0.5)
        failures.push("pinned-details-cut");
    }
  }

  if (graded.includes("comment-head")) {
    const heads = [...document.querySelectorAll(".todou-comment-head")];
    if (heads.length === 0) coverageErrors.push("comment-head-not-rendered");
    const middle = (element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return (top + bottom) / 2;
    };
    surfaces["comment-head"] = heads.map((head) => {
      const parts = {
        name: head.querySelector(".todou-user-chip--named"),
        time: head.querySelector("time"),
        button: head.querySelector("button"),
      };
      for (const [name, element] of Object.entries(parts)) {
        if (!element) coverageErrors.push(`comment-head-${name}-not-rendered`);
      }
      if (Object.values(parts).some((element) => !element)) return null;
      const at = Object.values(parts).map(middle);
      if (Math.max(...at) - Math.min(...at) > 8) {
        failures.push("comment-head-on-lines");
      }
      return at.map(round);
    });
  }

  for (const selector of pressable) {
    const controls = [...document.querySelectorAll(selector)].filter(
      (control) => control.getClientRects().length > 0,
    );
    if (controls.length === 0) coverageErrors.push(`${selector}-not-rendered`);
    for (const control of controls) {
      control.scrollIntoView({ block: "center" });
      const box = control.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      if (hit === null || !control.contains(hit)) {
        failures.push(`${selector}-covered`);
        break;
      }
    }
  }

  for (const selector of legible) {
    const words = [...document.querySelectorAll(selector)];
    if (words.length === 0) coverageErrors.push(`${selector}-not-rendered`);
    for (const word of words) {
      const { left, right } = painted(word);
      const range = document.createRange();
      range.selectNodeContents(word);
      const full = range.getBoundingClientRect().width;
      if (Math.min(right, viewport) - left < Math.min(full, 48) - 0.5) {
        failures.push(`${selector}-gone`);
        break;
      }
    }
  }

  // Anything else painting past the right edge, named rather than summarised:
  // the page-wide number is only meaningful if a reader can see what moved it.
  const strays = [];
  for (const element of document.querySelectorAll("body *")) {
    if (paintedRight(element) <= viewport + 1) continue;
    if (
      [...element.children].some((child) => paintedRight(child) > viewport + 1)
    )
      continue;
    strays.push({
      right: round(paintedRight(element)),
      tag: element.tagName.toLowerCase(),
      className: (element.className?.baseVal ?? element.className ?? "")
        .toString()
        .slice(0, 60),
    });
  }
  const documentWidth = {
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: viewport,
  };
  // Integer CSSOM dimensions: one pixel over is a page that scrolls sideways.
  if (documentWidth.scrollWidth > documentWidth.clientWidth) {
    failures.push("document-scroll-overflow");
  }
  if (strays.length > 0) failures.push("painted-past-viewport");

  return {
    ok: failures.length === 0 && coverageErrors.length === 0,
    failures,
    coverageErrors,
    faults: Object.keys(faults),
    graded,
    viewport,
    documentWidth,
    surfaces,
    strays: strays.slice(0, 8),
  };
}
