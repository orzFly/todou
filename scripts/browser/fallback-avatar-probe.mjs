/**
 * In-page probe for scripts/fallback-avatar-smoke.mjs. Serialised through
 * `evaluate`, so it must not close over anything outside its own body.
 *
 * Every avatar of `shape` on the page whose fallback is showing is graded
 * where it stands, and then again with its box forced to each `sizes` entry:
 * the requirement is that the letters scale with the icon, so a glyph that
 * only fits at the size its surface happens to draw it has not met it. Each
 * fallback is then graded as the `generator` the account is set to.
 *
 * The fallback is `AvatarFallback` itself, carrying the generator, and the
 * letters are its glyph, which @orz/ui fits and centres (UI-276); a colorful
 * fallback's gradient is the element's own background.
 *
 * An avatar under `frameSelector` stands on the masthead, the header, and
 * every other one on the page (its `surface`): @orz/ui draws both alike, and
 * the caller counts them apart. A monochrome fallback's expected pair is
 * worked out from the theme's tokens, read in the avatar's parent: a token
 * todou overrode on the avatar itself still fails.
 */
export async function probeFallbacks({
  shape,
  generator,
  sizes,
  minContrast,
  frameSelector,
  faults = {},
}) {
  const failures = [];
  const coverageErrors = [];
  const icons = [];
  const nextFrame = () =>
    new Promise((resolve) => requestAnimationFrame(() => resolve()));

  await document.fonts.ready;
  if (!document.fonts.check('600 16px "Atkinson Hyperlegible Next UI"')) {
    coverageErrors.push("ui-font-not-loaded");
  }

  const avatars = [
    ...document.querySelectorAll(`.orz-avatar--shape-${shape}`),
  ].filter((avatar) =>
    avatar.querySelector(':scope > [data-slot="avatar-fallback"]'),
  );
  const GLYPH = '[data-slot="avatar-fallback-glyph"]';
  const fallbackOf = (avatar) =>
    avatar.querySelector(':scope > [data-slot="avatar-fallback"]');
  const glyphs = () =>
    avatars.flatMap((avatar) => [...avatar.querySelectorAll(GLYPH)]);
  const paint = (avatar, colour) => {
    const fallback = fallbackOf(avatar);
    if (fallback?.style.backgroundImage) {
      fallback.style.backgroundImage = `linear-gradient(to bottom right, ${colour}, ${colour})`;
    }
  };
  const surfaceOf = (avatar) =>
    avatar.closest(frameSelector) ? "frame" : "page";
  /** A CSS value as the browser resolves it right now, inside `host`. */
  const resolve = (value, property, host = document.body) => {
    const probe = document.createElement("span");
    probe.style.setProperty(property, value);
    host.append(probe);
    const resolved = getComputedStyle(probe).getPropertyValue(property);
    probe.remove();
    return resolved;
  };
  /**
   * What @orz/ui draws a fallback in, by the avatar's shape: a person's words
   * cut out of the primary colour, a project's in the page's ink on a card
   * with a little of that ink in it.
   */
  const PAIR = {
    circle: {
      fill: "var(--orz-primary-foreground)",
      background: "var(--orz-primary)",
    },
    square: {
      fill: "var(--orz-foreground)",
      background:
        "color-mix(in oklab, var(--orz-card), var(--orz-foreground) 12%)",
    },
  }[shape];

  if (faults.unfit) {
    // A stylesheet rather than the element's own style: the glyph refits
    // whenever its box resizes, which the forced sizes below make it do.
    const style = document.createElement("style");
    style.textContent = `${GLYPH} { scale: none !important; }`;
    document.head.append(style);
  }
  if (faults.lightTint) {
    for (const avatar of avatars) paint(avatar, "#8ec9ff");
  }
  if (faults.driftOne && avatars[0]) paint(avatars[0], "#2f3a4f");
  if (faults.inheritCentre) {
    // A pixel off the centre: still inside the box, which is the case the
    // centring check exists for, and still wrong.
    const style = document.createElement("style");
    style.textContent = `${GLYPH} { translate: calc(-50% + 1px) -50% !important; }`;
    document.head.append(style);
  }
  if (faults.relabel) {
    for (const avatar of avatars) {
      fallbackOf(avatar)?.setAttribute("data-generator", "relabelled");
    }
  }
  // One half of the pair at a time, so that each is seen to be compared. No
  // fixed colour: white is what a light theme's primary carries.
  if (faults.mutedText) {
    for (const text of glyphs())
      text.style.color = "var(--orz-muted-foreground)";
  }
  if (faults.mutedGroundOnFrame) {
    for (const avatar of avatars) {
      if (surfaceOf(avatar) !== "frame") continue;
      fallbackOf(avatar).style.backgroundColor = "var(--orz-muted)";
    }
  }
  if (faults.leftoverGradient) {
    for (const avatar of avatars) {
      fallbackOf(avatar).style.backgroundImage =
        "linear-gradient(to bottom right, #00828d, #00729f)";
    }
  }
  await nextFrame();
  await nextFrame();

  const parseRgb = (value) => {
    const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
    return match ? match.slice(1, 4).map(Number) : null;
  };
  const luminance = ([r, g, b]) => {
    const decode = (channel) => {
      const v = channel / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * decode(r) + 0.7152 * decode(g) + 0.0722 * decode(b);
  };
  const contrast = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  /**
   * The glyph's box: the text run itself, never its element, whose line is as
   * tall as the avatar by design and so would always touch both edges.
   */
  const glyphRect = (fallback) => {
    const range = document.createRange();
    range.selectNodeContents(fallback.querySelector(GLYPH) ?? fallback);
    return range.getBoundingClientRect();
  };

  for (const avatar of avatars) {
    const fallback = fallbackOf(avatar);
    // A breadcrumb links to its project around the icon, a card from its
    // title beside it; the settings editor sits on that project's own page.
    // People are keyed by what they draw.
    const link =
      avatar.closest("a[href^='/projects/']") ??
      avatar
        .closest('[data-slot="card"]')
        ?.querySelector("a[href^='/projects/']");
    const href = link?.getAttribute("href") ?? location.pathname;
    const slug =
      shape === "square"
        ? (/^\/projects\/([^/?#]+)/.exec(href)?.[1] ?? null)
        : null;
    if (shape === "square" && !slug) {
      coverageErrors.push("icon-without-slug");
      continue;
    }
    const key = slug ?? fallback.textContent;
    const entry = {
      slug,
      key,
      surface: surfaceOf(avatar),
      glyph: fallback.textContent,
      generator: fallback.getAttribute("data-generator"),
      drawnAt: avatar.getBoundingClientRect().width,
      sizes: [],
      tint: null,
      contrast: null,
    };

    const original = avatar.getAttribute("style");
    for (const size of [null, ...sizes]) {
      if (size !== null) {
        avatar.style.setProperty("width", `${size}px`, "important");
        avatar.style.setProperty("height", `${size}px`, "important");
        await nextFrame();
      }
      const box = avatar.getBoundingClientRect();
      if (size !== null && Math.abs(box.width - size) > 0.01) {
        coverageErrors.push("size-not-applied");
      }
      const glyph = glyphRect(fallback);
      if (glyph.width === 0) coverageErrors.push("glyph-not-drawn");
      const over = Math.max(
        box.left - glyph.left,
        glyph.right - box.right,
        box.top - glyph.top,
        glyph.bottom - box.bottom,
      );
      entry.sizes.push({
        size: size ?? box.width,
        glyph: [glyph.width, glyph.height].map((v) => +v.toFixed(2)),
        // Left, right, top, bottom: how far inside the box each edge sits.
        margins: [
          glyph.left - box.left,
          box.right - glyph.right,
          glyph.top - box.top,
          box.bottom - glyph.bottom,
        ].map((v) => +v.toFixed(2)),
        over: +over.toFixed(2),
      });
      if (over > 0.5) {
        failures.push({
          name: "glyph-outside-box",
          key,
          size: size ?? box.width,
          over: +over.toFixed(2),
          glyphRect: [
            glyph.left - box.left,
            glyph.top - box.top,
            glyph.width,
            glyph.height,
          ].map((v) => +v.toFixed(2)),
          fit: fallback.querySelector(GLYPH)?.style.scale ?? null,
        });
      }
      // Inside the box is not enough: a glyph pushed against one side by the
      // alignment it inherits still fits, and still looks wrong.
      const skew = Math.abs(glyph.left - box.left - (box.right - glyph.right));
      if (skew > 0.5) {
        failures.push({
          name: "glyph-off-centre",
          key,
          size: size ?? box.width,
          skew: +skew.toFixed(2),
        });
      }
    }
    if (original === null) avatar.removeAttribute("style");
    else avatar.setAttribute("style", original);

    if (entry.generator !== generator) {
      failures.push({
        name: "wrong-generator",
        key,
        expected: generator,
        seen: entry.generator,
      });
    }
    // The gradient's two ends, as the browser resolves the background.
    const stops = [
      ...getComputedStyle(fallback).backgroundImage.matchAll(/rgba?\([^)]*\)/g),
    ].map(([colour]) => parseRgb(colour));
    const text = fallback.querySelector(GLYPH);
    const fill = text ? getComputedStyle(text).color : null;
    if (generator === "colorful_text") {
      const rgb = fill ? parseRgb(fill) : null;
      if (stops.length !== 2 || stops.includes(null) || !rgb) {
        failures.push({ name: "no-tint", key });
      } else {
        entry.tint = stops.map((c) => c.join(","));
        entry.contrast = Math.min(...stops.map((c) => contrast(c, rgb)));
        if (entry.contrast < minContrast) {
          failures.push({
            name: "text-contrast-below-threshold",
            key,
            contrast: +entry.contrast.toFixed(2),
          });
        }
      }
    } else {
      // The theme's own pair, and nothing of the gradient left over.
      const host = avatar.parentElement;
      const expected = {
        fill: resolve(PAIR.fill, "color", host),
        background: resolve(PAIR.background, "background-color", host),
      };
      // A name that orz gave up resolves to what is inherited, and proves
      // nothing where the fallback comes to the same.
      const tokens = getComputedStyle(host);
      for (const [name] of Object.values(PAIR)
        .join()
        .matchAll(/--[\w-]+/g)) {
        if (!tokens.getPropertyValue(name)) {
          coverageErrors.push(`no-token${name}`);
        }
      }
      const background = getComputedStyle(fallback).backgroundColor;
      if (
        stops.length > 0 ||
        fill !== expected.fill ||
        background !== expected.background
      ) {
        failures.push({
          name: "not-monochrome",
          key,
          surface: entry.surface,
          stops: stops.length,
          fill,
          background,
          expected,
        });
      }
    }
    icons.push(entry);
  }
  if (icons.length === 0) coverageErrors.push(`no-${shape}-fallbacks`);
  return {
    theme: document.documentElement.dataset.theme ?? null,
    dark: document.documentElement.classList.contains("dark"),
    icons,
    failures,
    coverageErrors: [...new Set(coverageErrors)],
  };
}
