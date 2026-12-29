/*
 * Browser probes for a comment header's shape: the author and the time share
 * one line while they fit, the time wraps under them only when they do not
 * (T-696), and the time ends the header at every width, with what the reader
 * may do before it (T-1275).
 *
 * Like user-baseline-faults.mjs, this module has no process, fixture, React
 * or runner imports — `probeSplitHeader` is serialized with `fn.toString()`
 * and executed inside a Chromium page by the runner's `evaluate`, so it can
 * only reach the DOM. The runner (scripts/user-baseline-smoke.mjs) owns the
 * isolated stack, the seeding, the viewports and the reporting.
 *
 * The one measurement deliberately absent is height. Header heights near a
 * wrap threshold move with the *rendered timestamp*: the same fixture gave
 * 77.8px and 53.8px at 360px eighteen minutes apart, because
 * `9/19/2026, 5:39:xx PM` is a few pixels wider than `…5:57:xx PM`. Every
 * assertion below uses containment, adjacency, or the exported class token
 * contract. Same-run geometry is retained as a diagnostic, not proof that
 * desktop rules are unchanged.
 */

/** Anything closer than this reads as the same line, or the same edge. */
const EPSILON = 0.5;

/** The gap between two things on the header's line. */
const COLUMN_GAP = 8;

/** Criterion 7's floor: below this the identity items have visibly merged. */
const MIN_IDENTITY_GAP = 4;

/**
 * Run inside Chromium. How many headers this page is drawing, and nothing
 * else — the production spec routes have no ready signal to wait on, and
 * polling `probeSplitHeader` instead would measure the whole page every
 * 250ms while the answer is still "not yet".
 */
export function probeSplitHeaderCount() {
  const count = (host) => {
    let found = 0;
    for (const meta of host.querySelectorAll(
      '[data-testid="comment-header-meta"]',
    )) {
      // The same condition the measurement applies, not merely "the element
      // exists": the source view mounts its annotations into a shadow root
      // before they have a box, and a readiness check looser than the
      // measurement lets the measurement run against nothing.
      //
      // The row, two levels up: the meta's own parent is the baseline line
      // (T-487).
      const rect = meta.parentElement?.parentElement?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) found += 1;
    }
    for (const element of host.querySelectorAll("*")) {
      if (element.shadowRoot) found += count(element.shadowRoot);
    }
    return found;
  };
  return count(document);
}

/**
 * Run inside Chromium. Finds every comment header drawn on the current page,
 * optionally damages one rule, and reports the geometry the criteria are
 * written against.
 *
 * `stress` is stubbed content, not seeded content, and every report says so:
 * five-digit ids need thousands of comments to arrive honestly, and what the
 * criteria need from them is the width, which the stub reproduces exactly.
 */
export async function probeSplitHeader(options = {}) {
  const fault = options.fault ?? null;
  const stress = options.stress === true;

  // Import the values the running app uses, inside its Vite/DOM context.
  // Looking only at the rendered classList would also include each caller's
  // legitimate desktop classes, which are outside this constant.
  const exported = await import(
    "/src/components/shared/comment-header-meta.tsx"
  );
  const classConstants = Object.fromEntries(
    ["COMMENT_HEADER_IDENTITY"].map((name) => [name, exported[name]]),
  );
  // Mutate real class tokens and install the same changes on their DOM
  // targets below.
  const tokenFaults = {
    "desktop-identity-flex": ["COMMENT_HEADER_IDENTITY", "contents", "flex"],
  };
  const tokenFault = tokenFaults[fault];
  if (tokenFault) {
    const [name, removed, added] = tokenFault;
    if (typeof classConstants[name] === "string") {
      classConstants[name] = [
        ...classConstants[name]
          .split(/\s+/)
          .filter((token) => token && token !== removed),
        added,
      ].join(" ");
    }
  }
  const classContract = Object.entries(classConstants).map(([name, value]) => {
    const tokens =
      typeof value === "string"
        ? value.trim().split(/\s+/).filter(Boolean)
        : [];
    return {
      name,
      tokens,
      valid: tokens.length > 0,
      // What `src/css` draws on the one class of its own here is under the
      // breakpoint too.
      unconditional: tokens.filter(
        (token) =>
          token !== "contents" &&
          token !== "todou-comment-identity" &&
          !token.startsWith("max-sm:"),
      ),
    };
  });
  await document.fonts.ready;
  if (!document.fonts.check('12px "Atkinson Hyperlegible Next UI"')) {
    return {
      status: "error",
      reason: "Atkinson Hyperlegible Next UI did not load",
    };
  }

  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none"
    );
  };

  const contentBox = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      left:
        rect.left +
        parseFloat(style.borderLeftWidth) +
        parseFloat(style.paddingLeft),
      right:
        rect.right -
        parseFloat(style.borderRightWidth) -
        parseFloat(style.paddingRight),
    };
  };

  // pierre renders the source and diff views into shadow roots, so a flat
  // query would find the timeline's headers and none of the spec ones.
  const metasIn = (host) => {
    const found = [
      ...host.querySelectorAll('[data-testid="comment-header-meta"]'),
    ];
    for (const element of host.querySelectorAll("*")) {
      if (element.shadowRoot) found.push(...metasIn(element.shadowRoot));
    }
    return found;
  };

  const seen = new Map();
  const headers = [];
  for (const meta of metasIn(document)) {
    // The meta's own parent is the baseline line the row centres as one
    // group (T-487); the row is its parent. Walked structurally rather than
    // matched on the line's class, for the reason the identity below is.
    const line = meta.parentElement;
    const row = line?.parentElement ?? null;
    if (!row || !visible(row)) continue;
    // Named by the surface that drew it, so a failure says which entry point
    // moved rather than "header 3". The fixture's sections name their own;
    // the previews and the annotation bubble are portalled to `document.body`
    // by Radix and have to be named by what they landed in. Both previews
    // answer to one name — they are the same shape, and which of the two
    // failed is one line away in the report.
    const section = row.closest("section[id^='fixture-']");
    const base =
      section?.id.replace(/^fixture-/, "") ??
      (row.closest("[data-slot='hover-card-content']")
        ? "hover-card"
        : row.closest(".todou-spec-thread--place-source")
          ? "diff-annotation"
          : row.closest("[data-slot='popover-content']")
            ? "spec-annotation-bubble"
            : row.closest("[data-slot='card-content']")
              ? "unplaced-comment"
              : null);
    if (base === null) continue;
    const nth = (seen.get(base) ?? 0) + 1;
    seen.set(base, nth);
    const id = nth === 1 ? base : `${base}#${nth}`;

    // What the row lays out, read through the line, which holds the identity,
    // the meta and the marks between them.
    const children = [...row.children].flatMap((child) =>
      child === line ? [...child.children] : [child],
    );
    // Structural, never by the classes under test: an identity group found
    // by `max-sm:flex` would go missing exactly when the class did,
    // and the criterion would pass by measuring nothing.
    const identity =
      children.find(
        (child) =>
          child !== meta &&
          (child.matches("a[href^='/users/']") ||
            child.querySelector("a[href^='/users/']") !== null),
      ) ?? null;
    // What the meta holds between the id and the time. On a phone a comment's
    // time is itself what the reader presses, and no control beside it.
    const actions = [...meta.children].filter(
      (child) =>
        !child.matches(".select-all") && child.querySelector("time") === null,
    );
    headers.push({ id, row, line, meta, identity, actions });
  }

  if (headers.length === 0) {
    return { status: "error", reason: "no comment header on this page" };
  }

  // Below `sm` no header draws its id (T-696), so the stubbed id has no
  // width to add there; the runner stresses at 640 instead, the narrowest
  // width that lays every id out. The long pill below is what the narrow
  // stress runs are for.
  if (stress) {
    for (const { meta, identity } of headers) {
      const token = meta.querySelector(".select-all");
      if (token) token.textContent = "#comment-99999";
      // A model name as long as the ones harnesses report, so the author's
      // group has more than it can fit and has to give something up — the
      // pill truncating is criterion 8's whole point, and the seeded name
      // fits beside the author at every width this runner measures.
      const model = identity?.querySelector(
        '[data-testid="agent-context-badge"] .truncate',
      );
      if (model) model.textContent = "openai-codex/gpt-6-astra-preview-2026-11";
    }
  }

  if (fault === "strip" || options.strip === true) {
    // Useful same-run geometry only: unconditional regressions survive on
    // both sides, so equality here cannot establish criterion 5.
    const stripIn = (host) => {
      for (const element of host.querySelectorAll("*")) {
        for (const name of [...element.classList]) {
          if (name.startsWith("max-sm:")) element.classList.remove(name);
        }
        if (element.shadowRoot) stripIn(element.shadowRoot);
      }
    };
    stripIn(document);
  }

  for (const { meta, identity } of headers) {
    if (tokenFault) {
      const [, removed, added] = tokenFault;
      identity?.classList.remove(removed);
      identity?.classList.add(added);
    }
    switch (fault) {
      case "meta-unconditional":
        // The meta's class string is not one of the exported constants.
        // Exercise its real DOM token on both measurement pages.
        meta.classList.add("w-full");
        break;
      case "id-shown":
        // The rule the user set for phones: no id there, not even on the
        // comment the address names. Undo it on that one header.
        for (const { meta: each } of headers) {
          const token = each.querySelector(".select-all");
          if (token) token.style.display = "inline";
        }
        break;
      case "meta-full":
        // A meta that claims the whole line goes under the author whether
        // or not the two would have fitted side by side.
        meta.style.flexBasis = "100%";
        break;
      case "meta-left":
        // The right-hand edge comes from the meta's auto margin; without it
        // the time trails the author and the line is ragged on the right.
        meta.style.marginLeft = "0px";
        break;
      case "time-first": {
        // As it was: the time, and what the reader may do after it.
        const time = [...meta.children].find((child) =>
          child.querySelector("time"),
        );
        if (time) time.style.order = "-1";
        break;
      }
      case "identity-wrap":
        // The author's group allowed to break, with nothing in it willing
        // to give way first — the pill and the name then take a line each.
        if (identity) {
          identity.style.flexWrap = "wrap";
          for (const child of identity.children) {
            child.style.flexShrink = "0";
            child.style.minWidth = "max-content";
          }
        }
        break;
      case "identity-block":
        if (identity) identity.style.display = "block";
        break;
      default:
        break;
    }
  }

  const round = (value) =>
    value === null ? null : Math.round(value * 100) / 100;
  // Defined in here, not at module level: this function is serialized into
  // the page and reaches nothing outside its own body.
  const overlaps = (a, b) => a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5;

  const rows = headers.map((header) => {
    const { id, row, line, meta, identity, actions } = header;
    const box = contentBox(row);
    const rowRect = row.getBoundingClientRect();
    // Not the button round a phone's time: its ground reaches past the words
    // on purpose, and is only drawn while it is held.
    const shown = [...row.querySelectorAll("*")].filter(
      (el) => visible(el) && !el.matches(".todou-entry-time"),
    );
    const overflowRight =
      shown.length === 0
        ? 0
        : Math.max(...shown.map((el) => el.getBoundingClientRect().right)) -
          box.right;

    const liveActions = actions.filter(visible);
    // The line's content edges are what the time is held against.
    const lineBox = contentBox(line);
    const metaRect = meta.getBoundingClientRect();
    // What the meta needs, not what it was given: a meta stretched across
    // the line reports the line's width as its own, which would make any
    // wrap look necessary.
    const metaParts = [...meta.children]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => el.getBoundingClientRect());
    const metaNeeds =
      metaParts.length === 0
        ? metaRect.width
        : metaParts.reduce((sum, box) => sum + box.width, 0) +
          8 * (metaParts.length - 1);
    const token = meta.querySelector(".select-all");
    const time = meta.querySelector("time");
    const idRect =
      token && token.getClientRects().length > 0
        ? token.getBoundingClientRect()
        : null;
    const timeRect = time?.getBoundingClientRect() ?? null;
    const identityRect =
      identity && visible(identity) ? identity.getBoundingClientRect() : null;
    // What the line lays out between the author's group and the meta — a
    // spec annotation's `outdated` mark (T-826) — comes before the time on
    // the author's line, so it is part of what has to fit.
    let between = 0;
    for (
      let el = identity?.nextElementSibling ?? null;
      el && el !== meta;
      el = el.nextElementSibling
    ) {
      if (visible(el)) between += 8 + el.getBoundingClientRect().width;
    }
    const actionRects = liveActions.map((el) => el.getBoundingClientRect());

    const kids = identity ? [...identity.children].filter(visible) : [];
    const identityGaps = [];
    for (let i = 1; i < kids.length; i++) {
      const before = kids[i - 1].getBoundingClientRect();
      const after = kids[i].getBoundingClientRect();
      // Overlapping vertical ranges, not equal tops: a chip and an agent
      // badge share a line by their baselines and have boxes of different
      // heights, so equal tops is a condition neither of them ever meets —
      // and a gap measurement that never runs reads exactly like one that
      // always passes.
      if (before.bottom > after.top && after.bottom > before.top) {
        identityGaps.push(round(after.left - before.right));
      }
    }

    return {
      id,
      metaTokens: [...meta.classList],
      hasIdentity: identity !== null,
      actions: liveActions.length,
      // How far before the time the last of them ends, and whether they are
      // all on its line.
      actionLead:
        actionRects.length === 0 || timeRect === null
          ? null
          : round(
              timeRect.left -
                Math.max(...actionRects.map(({ right }) => right)),
            ),
      actionsOnTimeLine:
        timeRect !== null &&
        actionRects.every((box) => overlaps(box, timeRect)),
      overflowRight: round(overflowRight),
      rowScrolls: row.scrollWidth > row.clientWidth + 1,
      lineWidth: round(lineBox.right - lineBox.left),
      lineRight: round(lineBox.right),
      identityWidth: identityRect ? round(identityRect.width) : null,
      betweenWidth: round(between),
      metaWidth: round(metaNeeds),
      idShown: idRect !== null,
      idText: token?.textContent ?? null,
      // Criterion 3's question: did the time leave the author's line?
      wrapped:
        identityRect && timeRect ? !overlaps(identityRect, timeRect) : null,
      timeRight: timeRect === null ? null : round(timeRect.right),
      // Criterion 8: every drawn member of the author's group on one line.
      identityLines:
        kids.length === 0
          ? 0
          : kids.some(
                (kid) =>
                  !overlaps(
                    kid.getBoundingClientRect(),
                    kids[0].getBoundingClientRect(),
                  ),
              )
            ? 2
            : 1,
      identityGaps,
      // Same-run diagnostic, relative to the row so one header's shift does
      // not report every header below it as moved too.
      fingerprint: shown.map((element) => ({
        tag: element.tagName.toLowerCase(),
        text: (element.textContent ?? "").slice(0, 40),
        top: round(element.getBoundingClientRect().top - rowRect.top),
        left: round(element.getBoundingClientRect().left - rowRect.left),
      })),
    };
  });

  return {
    status: "ok",
    fault,
    stress,
    classContract,
    rows,
    documentOverflows:
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth + 1,
  };
}

/**
 * Run inside Chromium. Selects a whole header with a `Range` and leaves the
 * selection in place for the runner's real Ctrl+C; `mode: "read"` reads back
 * what the paste produced.
 */
export async function probeHeaderCopy(options = {}) {
  const mode = options.mode ?? "select";
  if (mode === "read") {
    if (options.fault === "split-copy-both-error") {
      document.querySelector("#split-header-clipboard-sink")?.remove();
    }
    const sink = document.querySelector("#split-header-clipboard-sink");
    if (!sink) return { error: "clipboard sink vanished" };
    sink.focus();
    try {
      const text = await navigator.clipboard.readText();
      sink.value = text;
      return { value: sink.value };
    } catch (error) {
      return { error: String(error) };
    }
  }

  await document.fonts.ready;
  if (options.strip === true) {
    for (const element of document.querySelectorAll("[class]")) {
      for (const name of [...element.classList]) {
        // `max-sm:hidden` stays: the id is not on a phone's screen, so it is
        // not in what a phone copies either (T-696). Criterion 6 is about
        // the narrow *layout* leaving the bytes alone, and every other
        // narrow token is layout.
        if (name.startsWith("max-sm:") && name !== "max-sm:hidden")
          element.classList.remove(name);
      }
    }
  }
  const meta = document.querySelector(
    "#fixture-comment-item [data-testid='comment-header-meta']",
  );
  const row = meta?.parentElement ?? null;
  if (!row) return { error: "no comment header to select" };
  row.scrollIntoView({ block: "center" });

  // Measurement apparatus, not product markup: the paste has to land
  // somewhere a read can see it.
  let sink = document.querySelector("#split-header-clipboard-sink");
  if (!sink) {
    sink = document.createElement("textarea");
    sink.id = "split-header-clipboard-sink";
    sink.style.cssText =
      "position:fixed;left:0;bottom:0;width:240px;height:40px;z-index:9999";
    document.body.append(sink);
  }
  sink.value = "";
  // A failed Ctrl+C must not re-read the same nonempty payload from an earlier
  // probe and make both sides look identical. An unchanged clipboard is empty
  // after this reset and assessSplitCopy rejects it.
  try {
    await navigator.clipboard.writeText("");
  } catch (error) {
    return { error: `clipboard reset failed: ${String(error)}` };
  }

  const range = document.createRange();
  range.selectNodeContents(row);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return { selected: selection?.toString() ?? "" };
}

/**
 * Grade one measured page. Criterion 5 checks exported constants and meta DOM
 * tokens against the pre-existing base/caller classes.
 * The stripped baseline supplies geometry diagnostics only: an unconditional
 * token survives stripping, making equality insufficient evidence of safety.
 */
export function assessSplitHeaders(measured, width, baseline = null) {
  const failures = [];
  const diagnostics = [];
  const note = (criterion, row, detail) =>
    failures.push({ criterion, row, detail });

  if (measured.status !== "ok") {
    return {
      failures: [{ criterion: 0, row: "-", detail: measured.reason }],
      diagnostics,
    };
  }
  const narrow = width < 640;
  if (!narrow) {
    const contracts = measured.classContract ?? [];
    for (const name of ["COMMENT_HEADER_IDENTITY"]) {
      const contract = contracts.find((entry) => entry.name === name);
      if (!contract?.valid) {
        note(5, name, "missing or empty DOM-side class constant");
      } else if (contract.unconditional.length) {
        note(
          5,
          name,
          `unconditional token(s): ${contract.unconditional.join(" ")}`,
        );
      }
    }
  }

  if (measured.documentOverflows) {
    note(2, "document", "the page scrolls sideways");
  }

  for (const row of measured.rows) {
    if (!narrow) {
      // CommentHeaderMeta's own; its gap and its text are drawn by
      // `todou-comment-meta` (T-1077). Do not derive this allowlist from
      // current product source: doing so would silently bless an unconditional
      // regression such as w-full.
      const metaBaseTokens = new Set([
        "todou-comment-meta",
        "ml-auto",
        "flex",
        "flex-wrap",
        "items-baseline",
        "whitespace-nowrap",
      ]);
      if (!Array.isArray(row.metaTokens) || row.metaTokens.length === 0) {
        note(5, row.id, "missing or empty DOM meta box class tokens");
      } else {
        const unconditional = row.metaTokens.filter(
          (token) => !token.startsWith("max-sm:") && !metaBaseTokens.has(token),
        );
        if (unconditional.length) {
          note(
            5,
            row.id,
            `meta box unconditional token(s): ${unconditional.join(" ")}`,
          );
        }
      }
    }
    if (!row.hasIdentity) {
      note(0, row.id, "no identity group in this header");
      continue;
    }

    // 2. Zero overflow, at every width and under the five-digit stress id.
    if (row.overflowRight > EPSILON) {
      note(2, row.id, `overflows its header by ${row.overflowRight}px`);
    }
    if (row.rowScrolls) note(2, row.id, "the header scrolls");

    // 1. What the reader may do stands before the time, on its line.
    if (row.actionLead !== null && row.actionLead < -EPSILON) {
      note(1, row.id, `controls reach ${-row.actionLead}px past the time`);
    }
    if (!row.actionsOnTimeLine) {
      note(1, row.id, "controls are not on the time's line");
    }

    // 4. Whichever line the time is on, it ends that line, at the right edge.
    if (row.timeRight === null) {
      note(4, row.id, "no time in this header");
    } else if (Math.abs(row.timeRight - row.lineRight) > EPSILON) {
      note(
        4,
        row.id,
        `the time ends at ${row.timeRight}, the header line at ${row.lineRight}` +
          (row.wrapped ? " (wrapped)" : ""),
      );
    }

    if (!narrow) {
      // Equality cannot pass criterion 5; differences still help diagnosis.
      const before = baseline?.rows?.find((entry) => entry.id === row.id);
      if (!before) {
        diagnostics.push({
          row: row.id,
          detail: "no stripped baseline for this header",
        });
        continue;
      }
      if (before.fingerprint.length !== row.fingerprint.length) {
        diagnostics.push({
          row: row.id,
          detail: `${row.fingerprint.length} elements, baseline has ${before.fingerprint.length}`,
        });
        continue;
      }
      for (const [index, now] of row.fingerprint.entries()) {
        const was = before.fingerprint[index];
        if (
          now.text !== was.text ||
          Math.abs(now.top - was.top) > EPSILON ||
          Math.abs(now.left - was.left) > EPSILON
        ) {
          diagnostics.push({
            row: row.id,
            detail: `${now.tag} ${JSON.stringify(now.text)} at (${now.top},${now.left}), baseline (${was.top},${was.left})`,
          });
        }
      }
      continue;
    }

    // 3. The time leaves the author's line only when the two do not fit
    //    side by side.
    if (row.wrapped === null) {
      note(3, row.id, "no identity or time to compare");
    } else if (
      // Strict by an epsilon: the engine wraps a pair that misses by a
      // fraction of a pixel, and so must this.
      row.wrapped &&
      row.identityWidth + row.betweenWidth + COLUMN_GAP + row.metaWidth <=
        row.lineWidth - EPSILON
    ) {
      note(
        3,
        row.id,
        `time wrapped though ${row.identityWidth}` +
          (row.betweenWidth > 0 ? ` + ${row.betweenWidth}` : "") +
          ` + ${COLUMN_GAP} + ${row.metaWidth} fits ${row.lineWidth}`,
      );
    }

    // 9. Below `sm` no header draws its id, named or not (T-696).
    if (row.idShown) {
      note(9, row.id, `id ${JSON.stringify(row.idText)} drawn below sm`);
    }

    // 8. The author's group never breaks: what runs out of room truncates.
    if (row.identityLines > 1) {
      note(8, row.id, "the author's group takes more than one line");
    }

    // 7. The group still spaces what it now owns.
    for (const gap of row.identityGaps) {
      if (gap < MIN_IDENTITY_GAP) {
        note(7, row.id, `identity items ${gap}px apart`);
      }
    }
  }

  return { failures, diagnostics };
}

/** Criterion 6: successful nonempty probes before byte-for-byte comparison. */
export function assessSplitCopy(after, before) {
  const failures = [];
  const validString = (value) =>
    typeof value === "string" && value.trim().length > 0;
  for (const [side, run] of [
    ["current", after],
    ["stripped", before],
  ]) {
    if (
      run?.status !== "ok" ||
      run.error ||
      !Array.isArray(run.fixtureErrors) ||
      run.fixtureErrors.length ||
      run.pasted?.error ||
      !validString(run.selected) ||
      !validString(run.pasted?.value)
    ) {
      failures.push({
        criterion: 6,
        row: side,
        detail: `${side} copy probe failed or returned invalid/empty text: ${run?.error ?? run?.pasted?.error ?? JSON.stringify(run)}`,
      });
    }
  }
  const payload = after?.pasted?.value ?? null;
  const was = before?.pasted?.value ?? null;
  // No trimming for equality: trailing newlines remain part of the payload.
  if (failures.length === 0 && payload !== was) {
    failures.push({
      criterion: 6,
      row: "copy",
      detail: `clipboard bytes changed: ${JSON.stringify(payload)} vs ${JSON.stringify(was)}`,
    });
  }
  return { failures, payload, was };
}
