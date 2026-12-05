/**
 * Description-header width probe, serialized into a real Chromium page by
 * scripts/lib/browser-cdp.mjs's evaluate(). No imports or closure dependencies.
 * The caller owns the authenticated page, route readiness and viewport (390px
 * for the regression; a desktop pass is useful too).
 *
 * Integration, on /projects/:slug/issues/:number with an editable issue:
 *   const plain = await evaluate(page, probeIssueHeaderWidth, {
 *     expectedEdited: false,
 *   });
 *   // PATCH the issue body through the API, reload and await the real header.
 *   const edited = await evaluate(page, probeIssueHeaderWidth, {
 *     expectedEdited: true,
 *   });
 *   // PATCH /me to the schema's 200-character display name, reload, await.
 *   const options = { expectedEdited: true, expectWrap: true };
 *   const long = await evaluate(page, probeIssueHeaderWidth, options);
 *   const chip = await evaluate(page, probeIssueHeaderWidth, options, {
 *     identityShrink0: true,
 *   });
 *   const line = await evaluate(page, probeIssueHeaderWidth, options, {
 *     lineNowrap: true,
 *   });
 *   // Require plain.ok, edited.ok and long.ok. A red is a red only for the
 *   // failures its fault causes: chip needs "header-child-outside" and
 *   // "header-scroll-overflow", line needs "identity-squeezed-by-timestamp".
 *   // Missing elements/font/pressure are coverage errors, NOT a successful red.
 *   // A source-level revert needs no fault argument: run the same clean probe.
 *
 * What it reads, below the breakpoint (T-696):
 *   header row ── line ──── identity group ── chip, [agent badge], [(edited)]
 *              │        └── meta ──────────── <time> (@orz/ui Timestamp)
 *              └─ actions ── [edit body, hidden here], description actions
 * The line wraps and the group does not: when the author and the time do not
 * fit side by side, the time takes a row of its own and the chip keeps its
 * letters. The time never truncates.
 *
 * Seed every case through the API (POST issue, PATCH a different body, PATCH
 * /me), rather than synthesizing an (edited) button. All measurements use the
 * mounted production header and its real UserChip, RevisionHistory, Timestamp
 * and action buttons. Only the timestamp's text and, optionally, one fault's
 * classes are changed; finally restores them even on failure. Do not run
 * concurrently with edits or navigation.
 */
export async function probeIssueHeaderWidth(options = {}, fault = {}) {
  const { expectedEdited = null, expectWrap = false } = options;
  if (expectedEdited !== null && typeof expectedEdited !== "boolean") {
    throw new Error("expectedEdited must be a boolean or null");
  }
  if (
    fault &&
    Object.keys(fault).some(
      (key) => !["lineNowrap", "identityShrink0"].includes(key),
    )
  ) {
    throw new Error("unknown issue-header width fault");
  }
  await document.fonts.ready;
  const coverageErrors = [];
  const failures = [];
  const epsilon = 0.5; // Subpixel rounding tolerance, not a layout target.
  // On every early return too: without it the caller adds a viewport error
  // of its own, and one structural miss reads as two unrelated ones.
  const viewportWidth = document.documentElement.clientWidth;
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden";
  };
  // Locate by semantics/structure, never by the class under test.
  const menus = [
    ...document.querySelectorAll('[aria-label="description actions"]'),
  ].filter(visible);
  if (menus.length !== 1) {
    return {
      ok: false,
      failures,
      coverageErrors: ["expected-one-description-header"],
      viewportWidth,
    };
  }
  const menu = menus[0];
  const actions = menu.parentElement;
  const header = actions?.parentElement;
  // orz's CardHeader (T-883) leads with a module marker, which an icon-less
  // header keeps in the tree but does not render. Only that one is skipped: a
  // marker a style draws is a box in the row the checks below never measure.
  const headerChildren = [...(header?.children ?? [])].filter(
    (child) =>
      !child.matches('[data-slot="module-marker"]') ||
      getComputedStyle(child).display !== "none",
  );
  const line = headerChildren.find(
    (child) => child !== actions && child.querySelector('a[href^="/users/"]'),
  );
  const lineChildren = [...(line?.children ?? [])];
  const meta = lineChildren.find((child) =>
    child.matches('[data-testid="comment-header-meta"]'),
  );
  const group = lineChildren.find((child) => child !== meta);
  const timestamp =
    meta?.children.length === 1 &&
    meta.children[0].matches('time[data-slot="timestamp"]')
      ? meta.children[0]
      : null;
  const instant = new Date(timestamp?.dateTime ?? "");
  const groupChildren = [...(group?.children ?? [])];
  const identity = groupChildren.find((child) =>
    child.matches('a[href^="/users/"]'),
  );
  const revision = groupChildren.find(
    (child) =>
      child.tagName === "BUTTON" && child.textContent.trim() === "(edited)",
  );
  // Present but not required visible: below the breakpoint it is folded into
  // the menu (T-696), and its absence would mean a read-only header instead.
  const edit = actions?.querySelector('[aria-label="edit body"]');
  if (
    headerChildren.length !== 2 ||
    lineChildren.length !== 2 ||
    !meta ||
    !group ||
    !timestamp ||
    Number.isNaN(instant.getTime()) ||
    !identity ||
    !edit
  ) {
    return {
      ok: false,
      failures,
      coverageErrors: ["unexpected-description-header-structure"],
      viewportWidth,
    };
  }
  if (expectedEdited !== null && Boolean(revision) !== expectedEdited) {
    coverageErrors.push("unexpected-body-edited-state");
  }
  const style = getComputedStyle(timestamp);
  if (
    !style.fontFamily.includes("Atkinson Hyperlegible Next UI") ||
    !document.fonts.check(`${style.fontSize} "Atkinson Hyperlegible Next UI"`)
  ) {
    coverageErrors.push("timestamp-font-not-loaded");
  }
  // What the chip gives up, it gives up in a box of its own inside the anchor
  // (T-486). The chip itself must not clip — an agent's badge hangs outside
  // the avatar's box, and a clipping chip both clips that and takes over as
  // the first clipping ancestor T-416 walks out to. Neither is visible in the
  // widths below, so both are preconditions of the identity checks rather
  // than one of them.
  // The avatar rides in a positioned span of its own (T-487), so the box that
  // truncates is the sibling that holds no avatar.
  const truncating = [...identity.children].find(
    (child) =>
      child.tagName === "SPAN" &&
      child.querySelector('[data-slot="avatar"]') === null,
  );
  if (
    !fault?.identityShrink0 &&
    (getComputedStyle(identity).overflowX !== "visible" ||
      truncating === undefined ||
      getComputedStyle(truncating).overflowX === "visible" ||
      getComputedStyle(truncating).textOverflow !== "ellipsis")
  ) {
    coverageErrors.push("identity-truncating-box-missing");
  }
  // The stress text below is written in this probe's copy of Timestamp's
  // format, so the copy has to match what the page writes before anything
  // measured with it counts. An @orz/ui upgrade that changes the format
  // lands here rather than in a search over strings the page never shows.
  const sameYearFields = {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  const formatter = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    ...sameYearFields,
  });
  const original = {
    text: timestamp.textContent,
    identityClassName: identity.className,
    lineClassName: line.className,
  };
  const pageFormatter =
    instant.getFullYear() === new Date().getFullYear()
      ? new Intl.DateTimeFormat(undefined, sameYearFields)
      : formatter;
  if (pageFormatter.format(instant) !== original.text) {
    coverageErrors.push("unrecognized-timestamp-format");
  }

  const rectOf = (element) => {
    const r = element.getBoundingClientRect();
    return {
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    };
  };
  const contentOf = (element) => {
    const r = rectOf(element);
    const css = getComputedStyle(element);
    return {
      left:
        r.left + parseFloat(css.borderLeftWidth) + parseFloat(css.paddingLeft),
      right:
        r.right -
        parseFloat(css.borderRightWidth) -
        parseFloat(css.paddingRight),
    };
  };
  // A hidden button measures 0×0 at the origin, which every comparison below
  // would read as a button pushed out of its group.
  const buttons = [...actions.querySelectorAll("button")].filter(visible);
  const baselineButtons = buttons.map(rectOf);
  const baselineActions = rectOf(actions);
  const locale = formatter.resolvedOptions();
  // The existing browser smoke uses Chromium's Gregorian locale. Fail closed
  // if another calendar would make the Gregorian candidate ranges misleading.
  if (
    locale.calendar !== "gregory" ||
    getComputedStyle(header).direction !== "ltr"
  ) {
    coverageErrors.push("unsupported-calendar-or-direction");
  }
  if (coverageErrors.length)
    return { ok: false, failures, coverageErrors, locale, viewportWidth };

  // Copy the actual text styles, including kerning, letter/word spacing,
  // variable-font axes and feature settings. DOM shaping avoids approximating
  // those settings with a canvas font shorthand. Measure an unclipped text
  // range, not the timestamp's flex allocation or an isolated sum of fields.
  const measurement = document.createElement("span");
  for (const property of style) {
    measurement.style.setProperty(property, style.getPropertyValue(property));
  }
  Object.assign(measurement.style, {
    position: "fixed",
    inset: "0 auto auto 0",
    display: "inline-block",
    visibility: "hidden",
    pointerEvents: "none",
    width: "max-content",
    minWidth: "0",
    maxWidth: "none",
    height: "auto",
    overflow: "visible",
    whiteSpace: "nowrap",
    transform: "none",
    animation: "none",
    transition: "none",
  });
  const measurementRange = document.createRange();
  const measuredWidths = new Map();
  // Each block of candidates is laid out once, one line per string, and read
  // back from that single layout: writing and reading one string at a time
  // forced a layout per string, and the ~18k strings of a search took 9s of
  // the 10s a CDP request is allowed (T-902). The lines take the copied text
  // styles by inheritance; every property that shapes text inherits.
  const measure = (texts) => {
    const pending = [...new Set(texts)].filter(
      (text) => !measuredWidths.has(text),
    );
    const lines = pending.map((text) => {
      const line = document.createElement("span");
      line.style.display = "block";
      line.textContent = text;
      return line;
    });
    measurement.replaceChildren(...lines);
    lines.forEach((line, index) => {
      measurementRange.selectNodeContents(line);
      measuredWidths.set(
        pending[index],
        measurementRange.getBoundingClientRect().width,
      );
    });
    measurement.replaceChildren();
  };
  const widthOf = (text) => {
    measure([text]);
    return measuredWidths.get(text);
  };
  const partsOf = (date) =>
    Object.fromEntries(
      formatter
        .formatToParts(date)
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, part.value]),
    );
  const dateAt = (year, month, day, hour, minute) => {
    const date = new Date(year, month - 1, day, hour, minute, 0);
    // Reject short-month/leap-day rollovers and nonexistent local DST times.
    return date.getFullYear() === year &&
      date.getMonth() + 1 === month &&
      date.getDate() === day &&
      date.getHours() === hour &&
      date.getMinutes() === minute
      ? date
      : null;
  };
  const fieldsOf = (date) => [
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
  ];
  // The cross-year shape, because it is the widest a Timestamp ever writes:
  // the same fields as this year's, plus the year.
  let stressDate = dateAt(5000, 10, 20, 10, 0);
  if (!stressDate) {
    coverageErrors.push("seed-local-date-unavailable");
    return { ok: false, failures, coverageErrors, locale, viewportWidth };
  }
  const search = {
    strategy: "full-string cyclic coordinate ascent",
    measurement: "DOM Range with timestamp computed styles",
    blocks: ["year", "month/day", "hour/dayPeriod", "minute"],
    domains: {
      year: [1000, 9999],
      month: [1, 12],
      day: [1, 31],
      hour: [0, 23],
      minute: [0, 59],
    },
    passes: 0,
    improvements: 0,
    converged: false,
    globalMaximumProven: false,
  };
  let fieldWidths;
  document.body.append(measurement);
  try {
    let bestWidth = widthOf(formatter.format(stressDate));
    search.seed = {
      text: formatter.format(stressDate),
      dateTime: stressDate.toISOString(),
      width: bestWidth,
    };
    const scan = (block) => {
      const candidates = block
        .map((fields) => dateAt(...fields))
        .filter((candidate) => candidate !== null);
      // Every candidate is scored as the real, complete display string;
      // literals and shaping across field boundaries participate in the score.
      const texts = candidates.map((candidate) => formatter.format(candidate));
      measure(texts);
      candidates.forEach((candidate, index) => {
        const width = measuredWidths.get(texts[index]);
        if (width > bestWidth) {
          stressDate = candidate;
          bestWidth = width;
          search.improvements++;
        }
      });
    };
    // Each block holds the other fields fixed. Revisit all blocks after any
    // improvement, since changing a neighbour can change kerning. Ties retain
    // the incumbent. Cached deterministic widths and strictly increasing
    // accepted scores on a finite legal domain guarantee termination; this is
    // a coordinate-wise optimum, not an exhaustive global-maximum proof.
    let previousWidth;
    do {
      previousWidth = bestWidth;
      search.passes++;
      let fields = fieldsOf(stressDate);
      const years = [];
      for (let year = 1000; year <= 9999; year++) {
        years.push([year, ...fields.slice(1)]);
      }
      scan(years);
      fields = fieldsOf(stressDate);
      const days = [];
      for (let month = 1; month <= 12; month++) {
        for (let day = 1; day <= 31; day++) {
          days.push([fields[0], month, day, ...fields.slice(3)]);
        }
      }
      scan(days);
      fields = fieldsOf(stressDate);
      const hours = [];
      // All 24 local hours search hour and dayPeriod together.
      for (let hour = 0; hour <= 23; hour++) {
        hours.push([...fields.slice(0, 3), hour, fields[4]]);
      }
      scan(hours);
      fields = fieldsOf(stressDate);
      const minutes = [];
      for (let minute = 0; minute <= 59; minute++) {
        minutes.push([...fields.slice(0, 4), minute]);
      }
      scan(minutes);
    } while (bestWidth > previousWidth);
    search.converged = true;
    search.selectedWidth = bestWidth;
    search.measuredStrings = measuredWidths.size;
    // Retain the diagnostic interface; these isolated widths do not select
    // candidates and must not be summed to infer the full string's width.
    fieldWidths = Object.fromEntries(
      Object.entries(partsOf(stressDate)).map(([key, value]) => [
        key,
        { value, width: widthOf(value) },
      ]),
    );
  } finally {
    measurement.remove();
  }
  const stressText = formatter.format(stressDate);

  try {
    // Text only: the title and dateTime are Timestamp's own contract and take
    // no part in the header's width.
    timestamp.textContent = stressText;
    if (fault?.lineNowrap) {
      // The time held on the author's row, as it would be if the line stopped
      // wrapping. Removing the class is the whole fault: nowrap is the default,
      // so no other utility has to win over it.
      line.classList.remove("flex-wrap");
    }
    if (fault?.identityShrink0) {
      // The same, for the chip T-486 taught to give its name up: the box it
      // carried before, with the `hover:underline` the call site adds. T-487's
      // half of that box stays — `relative ps-5` is what reserves the avatar it
      // positions, and taking it away would inject a second, different fault.
      identity.className =
        "inline-block shrink-0 whitespace-nowrap relative ps-5 text-sm hover:underline";
    }
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const headerRect = rectOf(header);
    const content = contentOf(header);
    const lineRect = rectOf(line);
    const lineContent = contentOf(line);
    const groupRect = rectOf(group);
    const metaRect = rectOf(meta);
    const actionRect = rectOf(actions);
    const identityRect = rectOf(identity);
    const timestampRect = rectOf(timestamp);
    const members = [...group.children].filter(visible);
    const participants = [...members, timestamp];
    const participantRects = participants.map(rectOf);
    const buttonRects = buttons.map(rectOf);
    const textRange = document.createRange();
    textRange.selectNodeContents(timestamp);
    const naturalWidth = textRange.getBoundingClientRect().width;
    const lineGap = parseFloat(getComputedStyle(line).columnGap) || 0;
    const groupGap = parseFloat(getComputedStyle(group).columnGap) || 0;
    // Overlapping vertical extents, not equal tops: on one baseline the 20px
    // chip and the 18px `(edited)` start 2px apart.
    const sameRow = (a, b) =>
      a.top < b.bottom - epsilon && b.top < a.bottom - epsilon;
    const truncatingWidths = truncating
      ? {
          scrollWidth: truncating.scrollWidth,
          clientWidth: truncating.clientWidth,
        }
      : null;
    const clippedWidth = truncatingWidths
      ? Math.max(0, truncatingWidths.scrollWidth - truncatingWidths.clientWidth)
      : 0;
    const groupNaturalWidth =
      members.reduce(
        (sum, _, index) => sum + participantRects[index].width,
        0,
      ) +
      groupGap * (members.length - 1) +
      clippedWidth;
    const wrapNeeded =
      groupNaturalWidth + lineGap + naturalWidth >
      lineContent.right - lineContent.left + epsilon;
    const wrapped = timestampRect.top >= groupRect.bottom - epsilon;
    const within = (inner, outer) =>
      inner.left >= outer.left - epsilon &&
      inner.right <= outer.right + epsilon;
    const documentWidth = {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
    // These are integer CSSOM dimensions: even one extra pixel is a failure.
    if (documentWidth.scrollWidth > documentWidth.clientWidth) {
      failures.push("document-scroll-overflow");
    }
    if (
      !within(headerRect, {
        left: 0,
        right: document.documentElement.clientWidth,
      })
    ) {
      failures.push("header-outside-viewport");
    }
    if (!within(actionRect, content)) failures.push("actions-outside-header");
    // Down to the participants: the group is `min-w-0`, so a chip that will
    // not shrink runs out of a group that itself stays inside the line.
    if (
      !within(lineRect, content) ||
      !within(groupRect, lineContent) ||
      !within(metaRect, lineContent) ||
      participantRects.some((rect) => !within(rect, lineContent))
    )
      failures.push("header-child-outside");
    // The row, not the group: the group's own scrollable overflow carries the
    // chip's clip margin, which is the bot badge's reserved overhang and not a
    // layout fault.
    if (header.scrollWidth > header.clientWidth + epsilon)
      failures.push("header-scroll-overflow");
    if (
      participantRects.some((rect, i) => {
        if (i === 0 || !sameRow(rect, participantRects[i - 1])) return false;
        const gap = participants[i] === timestamp ? lineGap : groupGap;
        return rect.left < participantRects[i - 1].right + gap - epsilon;
      })
    ) {
      failures.push("header-neighbours-overlap");
    }
    if (timestampRect.width <= 0 || timestampRect.height <= 0)
      failures.push("timestamp-disappeared");
    if (
      Math.abs(actionRect.width - baselineActions.width) > epsilon ||
      buttonRects.some(
        (rect, i) =>
          Math.abs(rect.width - baselineButtons[i].width) > epsilon ||
          Math.abs(rect.height - baselineButtons[i].height) > epsilon ||
          !within(rect, actionRect),
      )
    ) {
      failures.push("action-buttons-lost-space");
    }
    // Where the two do not fit side by side, the time is what moves (T-696):
    // a name clipped on the time's own row gave its letters to the time.
    if (
      sameRow(identityRect, timestampRect) &&
      truncatingWidths &&
      truncatingWidths.scrollWidth > truncatingWidths.clientWidth
    ) {
      failures.push("identity-squeezed-by-timestamp");
    }
    if (expectWrap && !wrapNeeded)
      coverageErrors.push("insufficient-width-pressure");
    return {
      ok: failures.length === 0 && coverageErrors.length === 0,
      failures,
      coverageErrors,
      edited: Boolean(revision),
      fault: Boolean(fault?.lineNowrap) || Boolean(fault?.identityShrink0),
      viewportWidth: document.documentElement.clientWidth,
      documentWidth,
      identity: {
        text: identity.textContent,
        width: identityRect.width,
        overflowX: getComputedStyle(identity).overflowX,
        truncating: truncating
          ? {
              width: rectOf(truncating).width,
              overflowX: getComputedStyle(truncating).overflowX,
              textOverflow: getComputedStyle(truncating).textOverflow,
              ...truncatingWidths,
            }
          : null,
      },
      timestamp: {
        text: stressText,
        dateTime: stressDate.toISOString(),
        yearDomain: [1000, 9999],
        locale,
        fieldWidths,
        search,
        naturalWidth,
        wrapped,
      },
      geometry: {
        header: headerRect,
        content,
        line: lineRect,
        lineContent,
        group: groupRect,
        meta: metaRect,
        actions: actionRect,
        timestamp: timestampRect,
        participants: participantRects,
        buttons: buttonRects,
        gap: lineGap,
        groupGap,
        groupNaturalWidth,
        wrapNeeded,
      },
    };
  } finally {
    timestamp.textContent = original.text;
    identity.className = original.identityClassName;
    line.className = original.lineClassName;
  }
}
