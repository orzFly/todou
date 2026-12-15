/**
 * Split a structured label name at the first colon. A leading colon is not a
 * prefix (":oops" stays whole) — hence > 0, not >= 0.
 */
export function splitLabelName(name: string): {
  prefix: string | null;
  value: string;
} {
  const i = name.indexOf(":");
  if (i > 0) return { prefix: name.slice(0, i + 1), value: name.slice(i + 1) };
  return { prefix: null, value: name };
}

// Code-unit order rather than localeCompare/Intl.Collator: those depend on
// the runtime's locale and ICU build, so server, browser and terminal would
// disagree on the same set of labels (T-996).
function compareCaseless(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Labels without a scope come first, then scoped ones by scope, then by value
 * (T-996). The scope is compared without its colon, so "area:web" sorts
 * before "area-x:a".
 */
export function compareLabelNames(a: string, b: string): number {
  const sa = splitLabelName(a);
  const sb = splitLabelName(b);
  if (sa.prefix === null || sb.prefix === null) {
    if (sa.prefix !== null) return 1;
    if (sb.prefix !== null) return -1;
    return compareCaseless(a, b);
  }
  return (
    compareCaseless(sa.prefix.slice(0, -1), sb.prefix.slice(0, -1)) ||
    compareCaseless(sa.value, sb.value)
  );
}

export function sortLabels<T extends { name: string }>(
  labels: readonly T[],
): T[] {
  return [...labels].sort((a, b) => compareLabelNames(a.name, b.name));
}
