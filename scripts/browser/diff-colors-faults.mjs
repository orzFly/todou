import { evaluate } from "../lib/browser-cdp.mjs";

const mix = (color, percentage, other = "transparent") =>
  `color-mix(in oklab, ${color} ${percentage}%, ${other})`;
// Locked legacy Tailwind theme.css colors: removed utilities may leave their
// custom properties absent from the generated product stylesheet.
const oldPalette = Object.freeze({
  red500: "oklch(63.7% 0.237 25.331)",
  red600: "oklch(57.7% 0.245 27.325)",
  red700: "oklch(50.5% 0.213 27.518)",
  green600: "oklch(62.7% 0.194 149.214)",
  green700: "oklch(52.7% 0.154 150.069)",
  emerald500: "oklch(69.6% 0.17 162.48)",
});
const oldRed = oldPalette.red500;
const catalogue = [];

// Each entry names one required production role/property. The runner must use
// independent clean, injected and fresh contexts, and only count a matching
// color failure. An injector error is never a successful fault proof.
function fault(id, role, property, value, options = {}) {
  catalogue.push(
    Object.freeze({
      id,
      theme: "solarized",
      kind: "light",
      width: 1280,
      surface: "rendered",
      expectedToDiffer: true,
      role,
      property,
      ...(value === undefined ? {} : { value }),
      ...options,
    }),
  );
}

fault(
  "ins-background-transparent",
  "word-ins",
  "background-color",
  "transparent",
  { planRow: 97 },
);
fault(
  "del-background-transparent",
  "word-del",
  "background-color",
  "transparent",
  { planRow: 97 },
);

for (const role of [
  "table-th",
  "table-td",
  "table-row",
  "frontmatter-key",
  "frontmatter-td",
]) {
  fault(
    `${role}-old-red-background`,
    role,
    "background-color",
    mix(
      oldRed,
      role === "table-th" ? 14 : 10,
      role === "table-th" ? "var(--muted)" : "transparent",
    ),
    { planRow: 98 },
  );
}
fault(
  "table-th-old-red-foreground",
  "table-th",
  "color",
  mix("var(--foreground)", 55, oldRed),
  { planRow: 98 },
);
fault(
  "structural-removal-old-red-strikethrough",
  "structure",
  "text-decoration-color",
  oldRed,
  { planRow: 98 },
);

// Every shared DiffstatBar mounting surface. Mobile Files is an independent
// surface at its real width.
const fileSurfaces = [
  { name: "timeline", prefix: "timeline", surface: "issue", width: 1280 },
  { name: "sidebar", prefix: "sidebar", surface: "issue", width: 1280 },
  { name: "desktop-files", prefix: "rail", surface: "rendered", width: 1280 },
  { name: "mobile-files", prefix: "rail", surface: "files", width: 390 },
];
for (const { name, prefix, surface, width } of fileSurfaces) {
  for (const side of ["plus", "minus"]) {
    const addition = side === "plus";
    fault(
      `${name}-bar-${side}-old-utility`,
      `${prefix}-cell-${side}`,
      "background-color",
      addition ? oldPalette.green600 : oldPalette.red600,
      { surface, width, planRow: 99 },
    );
  }
}
for (const glyph of ["A", "D"]) {
  const oldBase = glyph === "A" ? oldPalette.green600 : oldPalette.red600;
  fault(
    `timeline-badge-${glyph}-old-foreground`,
    `timeline-badge-${glyph}`,
    "color",
    glyph === "A" ? oldPalette.green700 : oldPalette.red700,
    { surface: "issue", planRow: 99 },
  );
  fault(
    `timeline-badge-${glyph}-old-background`,
    `timeline-badge-${glyph}`,
    "background-color",
    mix(oldBase, 15),
    { surface: "issue", planRow: 99 },
  );
}

// The default theme's palettes in @orz/themes.
const defaultLight = Object.freeze({
  "--diff-addition": "#18a46c",
  "--diff-deletion": "#d52c36",
});
const defaultDark = Object.freeze({
  "--diff-addition": "#07c480",
  "--diff-deletion": "#ff2e3f",
});
const themedRoles = [
  {
    name: "body-addition",
    role: "word-ins",
    property: "background-color",
    surface: "rendered",
  },
  {
    name: "body-deletion",
    role: "word-del",
    property: "background-color",
    surface: "rendered",
  },
];
for (const kind of ["light", "dark"]) {
  for (const { name, role, property, surface } of themedRoles) {
    fault(
      `solarized-${kind}-locked-default-${name}`,
      role,
      property,
      undefined,
      {
        theme: "solarized",
        kind,
        surface,
        planRow: 100,
        tokenOverride: kind === "light" ? defaultLight : defaultDark,
      },
    );
  }
}
for (const { name, role, property, surface } of themedRoles) {
  fault(`dark-locked-light-${name}`, role, property, undefined, {
    theme: "default",
    kind: "dark",
    surface,
    planRow: 101,
    tokenOverride: defaultLight,
    // The host must also run this same mutation in an independent LIGHT page
    // and require a full pass: a no-op here is evidence, not an injection error.
    lightControl: Object.freeze({
      theme: "default",
      kind: "light",
      width: 1280,
      surface,
      role,
      property,
      tokenOverride: defaultLight,
      expectedToDiffer: false,
    }),
  });
}
for (const kind of ["light", "dark"]) {
  for (const { name, role, property, surface } of themedRoles.filter((r) =>
    r.name.endsWith("addition"),
  )) {
    fault(`gruvbox-${kind}-addition-green-${name}`, role, property, undefined, {
      theme: "gruvbox",
      kind,
      surface,
      planRow: 102,
      tokenOverride: Object.freeze({
        "--diff-addition": oldPalette.emerald500,
      }),
    });
  }
}

fault(
  "plain-fence-addition-wash",
  "fence-plain",
  "background-color",
  mix("var(--diff-addition)", 6),
  { planRow: 107 },
);
fault(
  "annotated-fence-cleared-transparent",
  "fence-annotated",
  "border-left-color",
  "transparent",
  {
    planRow: 107,
    additionalProperties: Object.freeze({ "background-color": "transparent" }),
  },
);

export const FAULTS = Object.freeze(catalogue);

/** Mutate existing production targets; never remove or replace a component. */
export async function injectFault(page, fault) {
  return evaluate(
    page,
    async (spec) => {
      const fail = (message) => {
        throw new Error(`fault-injection ${spec.id}: ${message}`);
      };
      const tools = window.__diffColors;
      const roles = window.__diffRoles;
      if (!tools || !Array.isArray(roles))
        fail("measurement roles/color tools are not installed");
      const matches = roles.filter((r) => r.id === spec.role);
      if (matches.length !== 1)
        fail(`expected one role ${spec.role}, found ${matches.length}`);
      const role = matches[0];
      if (!Object.hasOwn(role.properties, spec.property))
        fail(`unmeasured property ${spec.property}`);
      const elements = [...role.elements];
      const count = elements.length;
      if (!count || new Set(elements).size !== count)
        fail("target count must be nonzero and unique");
      const checkTargets = () => {
        const current = window.__diffRoles.filter((r) => r.id === spec.role);
        if (current.length !== 1 || current[0].elements.length !== count)
          fail("target role/count changed");
        for (let index = 0; index < count; index++) {
          const element = elements[index];
          if (current[0].elements[index] !== element || !element.isConnected)
            fail(`target ${index} detached/replaced`);
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          if (
            !element.getClientRects().length ||
            !rect.width ||
            !rect.height ||
            style.display === "none" ||
            style.visibility !== "visible" ||
            Number(style.opacity) === 0
          )
            fail(`target ${index} is not visible`);
        }
      };
      const equal = (a, b) =>
        a.length === 4 &&
        b.length === 4 &&
        a[3] === b[3] &&
        a
          .slice(0, 3)
          .every(
            (channel, index) =>
              Math.abs(channel - b[index]) <= 1 / 255 + Number.EPSILON,
          );
      const sample = (element) => {
        const css = getComputedStyle(element)
          .getPropertyValue(spec.property)
          .trim();
        return { css, rgba: tools.normalize(css) };
      };
      checkTargets();
      const before = elements.map(sample);
      // Capture independent recipe expectations BEFORE overriding tokens.
      const recipe = role.properties[spec.property];
      const expected = elements.map((element) =>
        tools.resolve(element, recipe),
      );
      if (before.some((sample, index) => !equal(sample.rgba, expected[index])))
        fail("clean target already differs from its independent recipe");
      const expectedToDiffer = spec.expectedToDiffer !== false;
      const intended =
        spec.value === undefined
          ? null
          : elements.map((element) => tools.resolve(element, spec.value));
      if (
        expectedToDiffer &&
        intended?.some((color, index) => equal(color, expected[index]))
      )
        fail("injected color equals expected; choose a distinguishing theme");

      if (spec.tokenOverride) {
        if (!Object.keys(spec.tokenOverride).length)
          fail("empty token mutation");
        for (const [token, value] of Object.entries(spec.tokenOverride)) {
          if (!["--diff-addition", "--diff-deletion"].includes(token))
            fail(`unsupported semantic token ${token}`);
          document.documentElement.style.setProperty(token, value, "important");
        }
      } else {
        if (spec.value === undefined) fail("missing mutation value");
        for (const element of elements)
          element.style.setProperty(spec.property, spec.value, "important");
      }
      for (const [property, value] of Object.entries(
        spec.additionalProperties ?? {},
      )) {
        if (!Object.hasOwn(role.properties, property))
          fail(`unmeasured additional property ${property}`);
        for (const element of elements)
          element.style.setProperty(property, value, "important");
      }
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      // Measure the completed mutation, not an intermediate transition frame;
      // do not disable product CSS.
      const transitions = elements
        .flatMap((element) => element.getAnimations())
        .filter(
          (animation) =>
            typeof CSSTransition !== "undefined" &&
            animation instanceof CSSTransition,
        );
      await Promise.all(
        transitions.map((animation) => animation.finished.catch(() => {})),
      );
      checkTargets();
      const after = elements.map(sample);
      for (let index = 0; index < count; index++) {
        const changed = !equal(before[index].rgba, after[index].rgba);
        const differs = !equal(expected[index], after[index].rgba);
        if (expectedToDiffer && (!changed || !differs))
          fail(`target ${index} has no effective distinguishing color fault`);
        if (!expectedToDiffer && (changed || differs))
          fail(`light control unexpectedly changed target ${index}`);
        if (intended && !equal(after[index].rgba, intended[index]))
          fail(`target ${index} does not compute to the injected color`);
        for (const [property, value] of Object.entries(
          spec.additionalProperties ?? {},
        )) {
          const actual = tools.normalize(
            getComputedStyle(elements[index]).getPropertyValue(property),
          );
          if (!equal(actual, tools.resolve(elements[index], value)))
            fail(`additional ${property} override did not take effect`);
        }
      }
      return {
        id: spec.id,
        role: spec.role,
        property: spec.property,
        before,
        after,
        expected,
        count,
        connected: elements.every((element) => element.isConnected),
        expectedToDiffer,
        mutation: spec.tokenOverride ? "token-override" : "priority-override",
      };
    },
    fault,
  );
}
