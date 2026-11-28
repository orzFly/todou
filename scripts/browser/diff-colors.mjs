import { evaluate } from "../lib/browser-cdp.mjs";
import { browserColorTools, colorsEqual } from "./diff-colors-color.mjs";

// Fixed design recipes over the palette's own diff tokens (diff-colors-theme).
// Only roles whose colour todou's styles.css still produces are measured: the
// prose decorations of the spec review and the statistics' bars and badges.
export async function installRoles(page, config, base) {
  if (!base?.addition || !base?.deletion)
    throw new Error(`fixture: no diff tokens for ${config.theme}`);
  await page.send("Runtime.evaluate", {
    expression: `window.__diffColors = (${browserColorTools.toString()})()`,
  });
  return evaluate(
    page,
    ({ surface, width }, base) => {
      const all = (selector, root = document) => [
        ...root.querySelectorAll(selector),
      ];
      const shown = (e) =>
        e &&
        getComputedStyle(e).display !== "none" &&
        e.getClientRects().length > 0;
      const exact = (root, text, tag = "span") =>
        all(tag, root).filter((e) => e.textContent.trim() === text);
      const roles = [];
      const add = (id, elements, properties, contrast = false) =>
        roles.push({
          id,
          elements: [...new Set(elements)].filter(Boolean),
          properties,
          contrast,
        });
      const A = base.addition;
      const D = base.deletion;
      const mix = (color, percentage, other = "transparent") =>
        `color-mix(in oklab, ${color} ${percentage}%, ${other})`;
      const text = (color) => mix("var(--foreground)", 75, color);
      const bg = (color, percentage) => ({
        "background-color": mix(color, percentage),
      });
      const deletion = { ...bg(D, 10), color: mix("var(--foreground)", 55, D) };
      const table = (selector) =>
        all(`.markdown-body table:not(.markdown-frontmatter) ${selector}`);
      if (surface === "rendered") {
        add("word-ins", all("ins.spec-ins"), bg(A, 24));
        add("word-del", all("del.spec-del:not(.spec-del-block)"), {
          ...bg(D, 16),
          color: mix("var(--foreground)", 65, D),
        });
        add(
          "changed",
          all(
            ".spec-changed:not(tr):not(.spec-fence-diff):not(.spec-annotated):not(.spec-ins-block)",
          ),
          { ...bg(A, 6), "border-left-color": mix(A, 60) },
        );
        add("insert-block", all(".spec-ins-block:not(.spec-annotated)"), {
          ...bg(A, 12),
          "border-left-color": mix(A, 60),
        });
        add(
          "annotated-changed",
          all(
            ".spec-annotated.spec-changed:not(.spec-ins-block):not(.spec-fence-diff)",
          ),
          {
            ...bg(A, 6),
            "border-left-color": mix("var(--color-amber-500)", 60, A),
          },
        );
        add("annotated-insert", all(".spec-annotated.spec-ins-block"), {
          ...bg(A, 12),
          "border-left-color": mix("var(--color-amber-500)", 60, A),
        });
        add("structure", all(".spec-del-structure:not(.markdown-fence)"), {
          ...deletion,
          "border-left-color": mix(D, 60),
          "text-decoration-color": D,
        });
        add("structure-link", all(".spec-del-structure a"), {
          color: deletion.color,
          "text-decoration-color": D,
        });
        add("structure-code", all(".spec-del-structure code"), {
          color: deletion.color,
          "text-decoration-color": D,
        });
        add("table-th", table("th.spec-del-cell"), {
          ...deletion,
          "background-color": mix(D, 14, "var(--muted)"),
        });
        add("table-td", table("td.spec-del-cell"), deletion);
        add(
          "table-row",
          table("tr.spec-del-row td:not(.spec-del-cell)"),
          deletion,
        );
        add(
          "table-changed-border",
          table("tr.spec-changed:not(.spec-annotated)"),
          { "border-left-color": mix(A, 60) },
        );
        add(
          "frontmatter-key",
          all("table.markdown-frontmatter tr.spec-del-row td:first-child"),
          { ...deletion, "text-decoration-color": deletion.color },
        );
        add(
          "frontmatter-td",
          all("table.markdown-frontmatter tr.spec-del-row td:last-child"),
          { ...deletion, "text-decoration-color": deletion.color },
        );
        add("fence-plain", all(".spec-fence-diff:not(.spec-annotated)"), {
          "background-color": "transparent",
          "border-left-color": "transparent",
        });
        add("fence-annotated", all(".spec-fence-diff.spec-annotated"), {
          ...bg(A, 6),
          "border-left-color": mix("var(--color-amber-500)", 60, A),
        });
      }
      const statScope = (prefix, root, { badges = false } = {}) => {
        const cells = { plus: [], minus: [] };
        for (const bar of root
          ? all("span[aria-hidden]", root).filter(
              (e) => e.querySelectorAll(":scope > i").length === 5,
            )
          : []) {
          const row = bar.closest("li") ?? bar.closest("a");
          const txt = row?.textContent ?? "";
          const plus = Number(txt.match(/\+(\d+)/)?.[1] ?? 0);
          const minus = Number(txt.match(/−(\d+)/)?.[1] ?? 0);
          let count =
            plus + minus ? Math.round((plus / (plus + minus)) * 5) : 0;
          if (plus && !count) count = 1;
          if (minus && count === 5) count = 4;
          all(":scope > i", bar).forEach((e, i) => {
            if (i < count) cells.plus.push(e);
            else if (minus) cells.minus.push(e);
          });
        }
        add(`${prefix}-cell-plus`, cells.plus, { "background-color": A });
        add(`${prefix}-cell-minus`, cells.minus, { "background-color": D });
        if (badges)
          for (const glyph of ["A", "D"])
            add(
              `${prefix}-badge-${glyph}`,
              root ? exact(root, glyph) : [],
              {
                color: text(glyph === "A" ? A : D),
                ...bg(glyph === "A" ? A : D, 15),
              },
              true,
            );
      };
      if (surface === "issue") {
        statScope(
          "sidebar",
          document.querySelector('[data-testid="spec-sidebar"]'),
        );
        const title = all("a").find(
          (e) =>
            e.textContent.trim() === "Spec v2" &&
            !e.closest('[data-testid="spec-entry"]'),
        );
        const card = title?.parentElement?.parentElement;
        statScope("timeline", card?.querySelector("ul"), { badges: true });
      }
      if (surface === "files" || (surface === "rendered" && width >= 1024)) {
        const link = all('a[title="plan.md"]').find(shown);
        statScope("rail", link?.parentElement);
      }
      window.__diffRoles = roles;
      return roles.map(({ id, elements, properties }) => ({
        id,
        count: elements.length,
        properties: Object.keys(properties),
      }));
    },
    config,
    base,
  );
}

export async function measureRoles(page, config, state = "normal") {
  const roles = await evaluate(page, () =>
    window.__diffRoles.map((r) => ({ id: r.id, count: r.elements.length })),
  );
  const rows = [];
  const scan = async (id, onlyIndex) => {
    const role = window.__diffRoles.find((r) => r.id === id);
    const indices =
      onlyIndex === null ? role.elements.map((_, i) => i) : [onlyIndex];
    if (onlyIndex !== null)
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
    const results = [];
    for (const index of indices) {
      const e = role.elements[index];
      if (onlyIndex === null)
        e.scrollIntoView({
          block: "center",
          inline: "center",
          behavior: "instant",
        });
      const ancestors = [];
      for (
        let node = e;
        node;
        node = node.parentElement ?? node.getRootNode()?.host
      )
        ancestors.push(node);
      await Promise.all(
        ancestors
          .flatMap((node) => node.getAnimations())
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
          .map((a) => a.finished.catch(() => {})),
      );
      const rect = e.getBoundingClientRect();
      const css = getComputedStyle(e);
      if (
        !e.isConnected ||
        !e.getClientRects().length ||
        !rect.width ||
        !rect.height ||
        css.visibility !== "visible" ||
        Number(css.opacity) === 0
      ) {
        results.push({
          index,
          classification: "fixture",
          reason: "required production node is not connected and visible",
          node: {
            connected: e.isConnected,
            tag: e.tagName,
            text: e.textContent.trim().slice(0, 100),
            rect: {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
            },
            display: css.display,
            visibility: css.visibility,
            opacity: css.opacity,
          },
        });
        continue;
      }
      const props = [];
      for (const [property, recipe] of Object.entries(role.properties))
        props.push({
          property,
          actual: window.__diffColors.normalize(css.getPropertyValue(property)),
          expected: window.__diffColors.resolve(e, recipe),
        });
      const link = role.id.startsWith("rail-") ? e.closest("a[title]") : null;
      const selected =
        !!link &&
        new URL(link.href).searchParams.get("file") ===
          new URL(location.href).searchParams.get("file");
      if (selected && !link.classList.contains("bg-muted")) {
        results.push({
          index,
          classification: "fixture",
          reason: "selected file route has no production selected styling",
        });
        continue;
      }
      results.push({
        index,
        props,
        selected,
        count: role.elements.length,
        text: e.textContent.trim().slice(0, 100),
        contrast: role.contrast ? window.__diffColors.contrast(e) : null,
      });
    }
    return results;
  };
  if (state === "normal") {
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 0,
      y: 0,
    });
    await evaluate(
      page,
      async () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
  }
  for (const role of roles) {
    if (!role.count) {
      rows.push({
        ...config,
        state,
        role: role.id,
        classification: "fixture",
        reason: "required role has zero production nodes",
      });
      continue;
    }
    // Normal samples share one browser call per role; every node still gets
    // scrolled, checked, and measured. Hover retains actual pointer interaction.
    if (state === "normal") {
      for (const measured of await evaluate(page, scan, role.id, null))
        rows.push({ ...config, state, role: role.id, ...measured });
      continue;
    }
    for (let index = 0; index < role.count; index++) {
      const position = await evaluate(
        page,
        async (id, index) => {
          const role = window.__diffRoles.find((r) => r.id === id);
          const e = role.elements[index];
          e.scrollIntoView({
            block: "center",
            inline: "center",
            behavior: "instant",
          });
          const ancestors = [];
          for (let node = e; node; node = node.parentElement)
            ancestors.push(node);
          await Promise.all(
            ancestors
              .flatMap((node) => node.getAnimations())
              .filter((a) =>
                Number.isFinite(a.effect?.getComputedTiming().endTime),
              )
              .map((a) => a.finished.catch(() => {})),
          );
          const b = e.getBoundingClientRect();
          return {
            x: Math.max(0, Math.min(innerWidth - 1, b.x + b.width / 2)),
            y: Math.max(0, Math.min(innerHeight - 1, b.y + b.height / 2)),
          };
        },
        role.id,
        index,
      );
      await page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: position.x,
        y: position.y,
      });
      for (const measured of await evaluate(page, scan, role.id, index))
        rows.push({ ...config, state, role: role.id, ...measured });
    }
  }
  return rows;
}

export function assess(rows) {
  const failures = [];
  for (const row of rows) {
    if (row.classification) {
      failures.push(row);
      continue;
    }
    for (const p of row.props) {
      const expected = p.expected;
      if (
        !Array.isArray(expected) ||
        expected.length !== 4 ||
        !expected.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
      )
        failures.push({
          ...row,
          props: undefined,
          property: p.property,
          classification: "recipe-missing",
          reason: "expected RGBA missing or malformed",
        });
      else if (!colorsEqual(p.actual, expected))
        failures.push({
          ...row,
          props: undefined,
          property: p.property,
          expected,
          actual: p.actual,
          classification: "color",
        });
    }
    if (row.contrast !== null && row.contrast < 4.5)
      failures.push({
        ...row,
        props: undefined,
        property: "contrast",
        actual: row.contrast,
        expected: 4.5,
        classification: "contrast",
      });
  }
  return failures;
}
