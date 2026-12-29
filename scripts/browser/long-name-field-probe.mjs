/*
 * Browser probe for form fields that show a long name (T-919). Serialized into
 * a real Chromium page by scripts/lib/browser-cdp.mjs's evaluate(), so it has
 * no imports and can only reach the DOM.
 *
 * Two fields, each a `SelectButton` holding a name that never wraps: Generate for
 * on the New token form, and Project in the move dialog. Each sat in a grid
 * with no column definition, whose implicit `auto` column cannot be narrower
 * than the min-content of its cells; a picked name is that min-content, so the
 * column, the trigger and the ▾ grew with it. On the Tokens page that widened
 * the whole layout viewport (543 at 390px); the dialog clips, so there the ▾
 * was cut off instead.
 *
 * The caller owns the authenticated page, navigation, and picking the name.
 */

/**
 * Run inside Chromium. `field` is "issue-for" or "move-project". `faults`
 * restores a pre-fix shape before measuring and is undone by the caller opening
 * a fresh page, never by this function.
 */
export async function probeLongNameField(options = {}) {
  const { field, faults = {} } = options;
  if (!["issue-for", "move-project"].includes(field)) {
    throw new Error("unknown long-name field");
  }
  if (Object.keys(faults).some((key) => key !== "gridAuto")) {
    throw new Error("unknown long-name field fault");
  }
  await document.fonts.ready;

  const round = (value) =>
    Number.isFinite(value) ? Number(value.toFixed(3)) : null;
  const viewport = document.documentElement.clientWidth;

  let trigger = null;
  let container = null;
  if (field === "issue-for") {
    trigger = document.querySelector('button[aria-labelledby$="-for-value"]');
    container = trigger?.closest("form") ?? null;
  } else {
    container =
      [...document.querySelectorAll('[role="dialog"]')].find((dialog) =>
        [...dialog.querySelectorAll("label")].some(
          (label) => label.textContent === "Project",
        ),
      ) ?? null;
    const label = container
      ? [...container.querySelectorAll("label")].find(
          (candidate) => candidate.textContent === "Project",
        )
      : null;
    trigger = label?.id
      ? ([...container.querySelectorAll("button")].find((button) =>
          (button.getAttribute("aria-labelledby") ?? "")
            .split(" ")
            .includes(label.id),
        ) ?? null)
      : null;
  }

  const coverageErrors = [];
  if (!trigger || !container) {
    coverageErrors.push(`${field}-not-rendered`);
    return {
      ok: false,
      failures: [],
      coverageErrors,
      field,
      faults: Object.keys(faults),
      viewport,
    };
  }

  let faultTarget = null;
  if (faults.gridAuto) {
    // The pre-fix grid: no column definition, so back to one implicit `auto`
    // column. Whichever grid holds the field is the one the fix wrote.
    for (
      let parent = trigger.parentElement;
      parent && !faultTarget;
      parent = parent.parentElement
    ) {
      if (["grid", "inline-grid"].includes(getComputedStyle(parent).display)) {
        faultTarget = parent;
      }
    }
    if (faultTarget) {
      faultTarget.style.gridTemplateColumns = "none";
      // In a dialog orz keeps such a column no wider than the dialog (UI-759).
      faultTarget.style.gridAutoColumns = "auto";
    } else coverageErrors.push(`${field}-fault-not-applied`);
  }
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );

  // The container's content edge, which is where the field column ends: the
  // form draws no padding, the dialog does.
  const outer = container.getBoundingClientRect();
  const style = getComputedStyle(container);
  const inset = (side) =>
    (parseFloat(style[`padding${side}`]) || 0) +
    (parseFloat(style[`border${side}Width`]) || 0);
  const contentLeft = outer.left + inset("Left");
  const contentRight = outer.right - inset("Right");

  const failures = [];
  const box = trigger.getBoundingClientRect();
  const chevron = trigger.querySelector('[data-slot="select-icon"]');
  const chevronBox = chevron?.getBoundingClientRect() ?? null;
  // A missing ▾ would pass the edge check by default: a coverage error, not a
  // pass.
  if (!chevron) coverageErrors.push(`${field}-chevron-not-rendered`);
  if (
    box.right > contentRight + 0.5 ||
    (chevronBox && chevronBox.right > contentRight + 0.5)
  ) {
    failures.push(`${field}-past-box`);
  }

  // The name's full length, which does not depend on the fix: a name that fits
  // the box anyway means this case measured nothing.
  const name = trigger.querySelector(".truncate");
  if (!name) coverageErrors.push(`${field}-name-not-rendered`);
  else if (name.scrollWidth <= contentRight - contentLeft) {
    coverageErrors.push(`${field}-name-not-under-pressure`);
  }

  const documentWidth = {
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: viewport,
  };
  // Integer CSSOM dimensions: one pixel over is a page that scrolls sideways.
  if (documentWidth.scrollWidth > documentWidth.clientWidth) {
    failures.push("document-scroll-overflow");
  }

  return {
    ok: failures.length === 0 && coverageErrors.length === 0,
    failures,
    coverageErrors,
    field,
    faults: Object.keys(faults),
    faultTarget: faultTarget
      ? (faultTarget.className?.baseVal ?? faultTarget.className ?? "")
          .toString()
          .slice(0, 80)
      : null,
    viewport,
    documentWidth,
    box: {
      contentLeft: round(contentLeft),
      contentRight: round(contentRight),
    },
    trigger: { width: round(box.width), right: round(box.right) },
    chevronRight: chevronBox ? round(chevronBox.right) : null,
    // Not `name`: the smoke spreads this result under its case's name.
    picked: name
      ? {
          scrollWidth: name.scrollWidth,
          clientWidth: name.clientWidth,
          ellipsised: name.scrollWidth > name.clientWidth + 0.5,
        }
      : null,
  };
}
