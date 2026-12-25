/** What a run found, in words a person can paste on a card. */

const same = (d, state, path) =>
  [state, path, d.property, d.before, d.after].join("\n");

/**
 * The differences of a page worth a line: not the ones an element was handed
 * down by its parent, nor what is there at rest and so in every state.
 */
function own(found) {
  const at = new Set(found.map((d) => same(d, d.state, d.path)));
  return found.filter(
    (d) =>
      (d.parent === null || !at.has(same(d, d.state, d.parent))) &&
      (d.state === "" || !at.has(same(d, "", d.path))),
  );
}

const cut = (text, most) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text;

/** Differences alike in all but the page, the commonest first. */
export function grouped(pages, most = 60) {
  const groups = new Map();
  for (const { name, environment, found } of pages) {
    for (const d of own(found)) {
      // Where something moved to says little, and differs for each of them.
      const change =
        d.property === "box"
          ? "moved"
          : `${cut(d.before, 90)} -> ${cut(d.after, 90)}`;
      // `a.todou-x:hover`, whichever part it was that the pointer was on.
      const state = /(?::[\w-]+|motion.*)$/.exec(d.state)?.[0];
      const key = `${d.label}${state ? ` [${state}]` : ""} ${d.property}: ${change}`;
      const group = groups.get(key) ?? { count: 0, on: new Set(), first: d };
      group.count++;
      group.on.add(`${name} (${environment})`);
      groups.set(key, group);
    }
  }
  const all = [...groups].sort(([, a], [, b]) => b.count - a.count);
  return [
    ...all.slice(0, most).map(([key, { count, on, first }]) => {
      const [some] = on;
      const words = first.words ? ` "${cut(first.words, 30)}"` : "";
      return `  ${count} x ${key}${words}, ${some}${on.size > 1 ? ` and ${on.size - 1} more` : ""}`;
    }),
    ...(all.length > most ? [`  and ${all.length - most} kinds more`] : []),
  ];
}

const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);

/** `results`: one entry per page and environment that was asked for. */
export function report({ results, environments, coverage, minutes, title }) {
  const out = [title, ""];
  for (const { name } of environments) {
    const pages = results.filter((r) => r.environment === name && !r.skipped);
    out.push(
      `${name}: ${pages.length} pages, ${sum(pages, (p) => p.elements ?? 0)} elements, ` +
        `${sum(pages, (p) => p.parts ?? 0)} parts with their states forced ` +
        `(${sum(pages, (p) => p.read ?? 0)} elements read), ` +
        `${pages.filter((p) => p.real).length} pages differ, ` +
        `${pages.filter((p) => p.timing).length} by timing alone, ` +
        `${pages.filter((p) => p.failed).length} failed`,
    );
  }
  out.push(`${minutes.toFixed(1)} minutes`, "");

  const section = (heading, rows) => {
    if (rows.length > 0) out.push(heading, ...rows, "");
  };
  const where = (r) => `${r.name} (${r.environment})`;
  section(
    "FAILED, not compared:",
    results.filter((r) => r.failed).map((r) => `  ${where(r)}: ${r.failed}`),
  );
  section(
    "DIFFERENT:",
    grouped(
      results.filter((r) => r.real).map((r) => ({ ...r, found: r.real.found })),
    ),
  );
  section(
    "DIFFERENT IN SHAPE OR ONLY IN PIXELS:",
    results
      .filter((r) => r.real?.notes.length > 0)
      .map((r) => `  ${where(r)}: ${r.real.notes.join("; ")}`),
  );
  section(
    "Timing: the old build differs from itself here too, or both are the same when opened again:",
    results.flatMap((r) =>
      r.timing
        ? [
            `  ${where(r)}: ${r.timing.notes.join("; ")}`,
            ...grouped([{ ...r, found: r.timing.found }], 5).map(
              (row) => `  ${row}`,
            ),
          ]
        : [],
    ),
  );
  if (coverage) {
    section(
      coverage.judged
        ? "RULES NO COMPARED ELEMENT WAS HIT BY, and no test is named for:"
        : "Rules this part of the pages did not reach (not judged):",
      coverage.missed.map((r) => `  ${r.sheet}: ${r.key}`),
    );
    section(
      "Rules covered by a unit test instead:",
      coverage.tested.map((r) => `  ${r.sheet}: ${r.key} — ${r.test}`),
    );
    section(
      "NAMED AS COVERED BY A TEST, but hit or gone: take them off the list:",
      coverage.stale.map((key) => `  ${key}`),
    );
    out.push(
      `${coverage.hit} of ${coverage.total} rules hit, ${coverage.tested.length} covered by a test, ${coverage.missed.length} by neither`,
    );
  }
  return out.join("\n");
}
