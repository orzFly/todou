/**
 * Fields a finger writes in whose words are under 16px. A phone zooms the
 * whole page into such a field as it takes the focus, and leaves it zoomed;
 * no picture shows it.
 */

/** Runs in the page. */
function fieldsUnder(least) {
  if (!matchMedia("(pointer: coarse)").matches) return [];
  return [
    ...document.querySelectorAll(
      "input:not([type=checkbox],[type=radio],[type=file],[type=range],[type=color]),textarea,[contenteditable=true]",
    ),
  ]
    .filter((el) => {
      const { width, height } = el.getBoundingClientRect();
      return width > 2 && height > 2;
    })
    .map((el) => ({
      on: [...el.classList, ...(el.closest("[class]")?.classList ?? [])],
      name: el.getAttribute("aria-label") ?? el.placeholder ?? el.tagName,
      size: Number.parseFloat(getComputedStyle(el).fontSize),
    }))
    .filter(({ size }) => size < least);
}

/** One entry for each part, with the smallest of its fields on the page. */
export async function smallFields(side, least = 16) {
  const { result, exceptionDetails } = await side.page.send(
    "Runtime.evaluate",
    { expression: `(${fieldsUnder})(${least})`, returnByValue: true },
  );
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description);
  }
  const parts = Object.fromEntries(
    Object.entries(side.shortNames).map(([long, short]) => [short, long]),
  );
  const found = new Map();
  for (const { on, name, size } of result.value) {
    const part =
      [...new Set(on.map((c) => parts[c] ?? c))]
        .filter((c) => /^(todou|orz)-/.test(c))
        .join(".") || "no part";
    if (size < (found.get(part)?.size ?? least)) {
      found.set(part, { part, name, size });
    }
  }
  return [...found.values()];
}
