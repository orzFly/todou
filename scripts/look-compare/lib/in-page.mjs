/**
 * What runs inside the compared page. `install` is written out as source text
 * and evaluated ahead of the page's own scripts, so it may use nothing from
 * this module.
 *
 * It reads each element's computed style whole and sends back one number for
 * it. The runner asks for the values themselves only where two numbers differ:
 * sent for every element, they are a hundred megabytes for one page.
 */
export function install(config) {
  if (window !== window.top) return;

  // One moment for every page of the run, so that "3 hours ago" says the same
  // on both sides; it goes on from there, since a clock that stands still
  // stops every debounce.
  const RealDate = Date;
  const ahead = config.now - RealDate.now();
  function PageDate(...parts) {
    if (!new.target) return new PageDate().toString();
    if (parts.length) return new RealDate(...parts);
    // To the minute: what a page writes down, as the time of a comment on its
    // way, is a second apart on the two sides as often as not.
    const at = RealDate.now() + ahead;
    return new RealDate(at - (at % 60_000));
  }
  PageDate.prototype = RealDate.prototype;
  PageDate.now = () => RealDate.now() + ahead;
  PageDate.parse = RealDate.parse;
  PageDate.UTC = RealDate.UTC;
  window.Date = PageDate;

  // What the page before this one left in the browser would make a look depend
  // on the order the pages were visited in.
  try {
    localStorage.clear();
    sessionStorage.clear();
    for (const [key, value] of Object.entries(config.storage ?? {})) {
      localStorage.setItem(key, value);
    }
  } catch {}

  const SKIPPED = new Set([
    "HEAD",
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "LINK",
    "META",
  ]);
  // A diagram or a chart draws from the theme's colours, not from a class.
  const DRAWING = 60;
  // What OverlayScrollbars measures with: drawn by nobody, and scrolled to
  // wherever its last measurement left it.
  const GAUGE = ".os-size-observer,.os-trinsic-observer";
  /**
   * What an element is given inline by a clock or by a measurement in
   * passing, on which no two loads agree: the offsets of the box pierre rides
   * a code block in, and how long ago a placeholder's wait began.
   */
  const passing = (el) => {
    if (
      el.style.position === "sticky" &&
      el.firstElementChild?.tagName === "DIFFS-CONTAINER"
    ) {
      return ["top", "bottom"];
    }
    return el.style.animationDelay ? ["animation-delay"] : [];
  };
  // Another name for a side that is read already, the page being written from
  // left to right and top to bottom (`direction` and `writing-mode` are read).
  const ALIAS =
    /-(block|inline)-(start|end|size)\b|^(block|inline)-size|^(border|corner)-(start|end)-(start|end)-|^(overflow|overscroll-behavior)-(block|inline)$/;

  let props = null;
  const properties = () => {
    props ??= [
      ...[...getComputedStyle(document.documentElement)].filter(
        // A path's `d` is what it draws, not how, and a chart rounds its own.
        (name) => !name.startsWith("--") && !ALIAS.test(name) && name !== "d",
      ),
      ...config.variables,
    ];
    return props;
  };

  const inside = (root, out = []) => {
    out.push(root);
    if (root.tagName === "IFRAME" || root.matches(GAUGE)) return out;
    if (
      root.tagName === "svg" &&
      root.getElementsByTagName("*").length > DRAWING
    ) {
      return out;
    }
    for (const child of root.children) {
      if (!SKIPPED.has(child.tagName)) inside(child, out);
    }
    return out;
  };

  /** What is drawn around an element without being one. */
  const pseudosOf = (el) => {
    const out = [];
    for (const name of ["::before", "::after"]) {
      const { content } = getComputedStyle(el, name);
      if (content !== "none" && content !== "normal") out.push(name);
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      out.push("::placeholder");
    }
    if (el.tagName === "LI") out.push("::marker");
    for (const { selector, name } of config.pseudos) {
      if (el.matches(selector)) out.push(name);
    }
    return out;
  };

  const origin = location.origin;
  const same = (value) =>
    value.includes(origin) ? value.replaceAll(origin, "") : value;

  /**
   * How to read the values of `style`. A margin comes from `el`'s style map
   * where it can: `getComputedStyle` answers for `auto` with what the last
   * layout made of it, and now and then with 0 for a box that is centred.
   */
  const valuesOf = (style, el) => {
    const map = el?.computedStyleMap();
    return (name) =>
      map !== undefined && name.startsWith("margin-") && name !== "margin-trim"
        ? String(map.get(name))
        : same(style.getPropertyValue(name));
  };

  const wordsOf = (el) => {
    let words = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) words += node.data;
    }
    for (const name of ["title", "aria-label", "alt", "placeholder"]) {
      const value = el.getAttribute?.(name);
      if (value) words += `|${name}=${value}`;
    }
    return words;
  };

  // To the 64th of a pixel, which is what Chromium lays out in.
  const boxOf = (el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height].map((v) => Math.round(v * 64) / 64);
  };

  /** cyrb53, over strings handed to it one after another. */
  const hasher = () => {
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    return {
      add(text) {
        for (let i = 0; i < text.length; i++) {
          const c = text.charCodeAt(i);
          a = Math.imul(a ^ c, 2654435761);
          b = Math.imul(b ^ c, 1597334677);
        }
        a = Math.imul(a ^ 31, 2654435761);
      },
      end() {
        a = Math.imul(a ^ (a >>> 16), 2246822507);
        a ^= Math.imul(b ^ (b >>> 13), 3266489909);
        b = Math.imul(b ^ (b >>> 16), 2246822507);
        b ^= Math.imul(a ^ (a >>> 13), 3266489909);
        return 4294967296 * (2097151 & b) + (a >>> 0);
      },
    };
  };

  const namesFor = (el) => {
    const left = passing(el);
    return left.length === 0
      ? properties()
      : properties().filter((name) => !left.includes(name));
  };

  const numberOf = (el, worded) => {
    const hash = hasher();
    const names = namesFor(el);
    const add = (style, own) => {
      const value = valuesOf(style, own);
      for (const name of names) hash.add(value(name));
    };
    add(getComputedStyle(el), el);
    for (const name of pseudosOf(el)) {
      hash.add(name);
      add(getComputedStyle(el, name));
    }
    if (worded) hash.add(wordsOf(el));
    return hash.end();
  };

  /** The classes of an element, each by its long name where it has one. */
  const longNames = (el) =>
    [...el.classList].map((name) => config.parts[name] ?? name);

  const labelOf = (el) => {
    const classes = longNames(el);
    const part =
      classes.find((name) => name.startsWith("todou-")) ??
      classes.find((name) => name.startsWith("orz-"));
    return `${el.tagName.toLowerCase()}${part ? `.${part}` : ""}`;
  };

  /** What to call an element that is no part: the head of its classes. */
  const classesOf = (el) =>
    (el.getAttribute("class") ?? "").split(/\s+/).slice(0, 6).join(" ");

  /** The theme's colours once `tellColoursApart` has moved them. */
  const colours = [];
  let colourNames = null;
  /** Each such colour in a value by its name, which no other has now. */
  const named = (value) => {
    if (!value.includes("color(srgb ")) return value;
    if (colourNames === null) {
      const probe = document.createElement("i");
      document.head.append(probe);
      colourNames = new Map(
        colours.map((name) => {
          probe.style.color = `var(${name})`;
          return [getComputedStyle(probe).color, name];
        }),
      );
      probe.remove();
    }
    return value.replace(
      /color\(srgb [^()]*\)/g,
      (colour) => colourNames.get(colour) ?? colour,
    );
  };

  const detailOf = (el) => {
    const values = (style, own) => {
      const value = valuesOf(style, own);
      return Object.fromEntries(
        namesFor(el).map((name) => [name, named(value(name))]),
      );
    };
    return {
      label: labelOf(el),
      words: wordsOf(el),
      classes: classesOf(el),
      box: boxOf(el),
      styles: {
        "": values(getComputedStyle(el), el),
        ...Object.fromEntries(
          pseudosOf(el).map((name) => [
            name,
            values(getComputedStyle(el, name)),
          ]),
        ),
      },
    };
  };

  /**
   * Puts every animation where time no longer matters. A transition is ended.
   * An animation stands on the frame asked for; `rest` is the end of one that
   * ends, and the start of one that never does.
   */
  const hold = (frame) => {
    for (const animation of document.getAnimations()) {
      const timing = animation.effect?.getComputedTiming();
      if (!timing) continue;
      try {
        if (animation instanceof CSSTransition) animation.finish();
        else if (frame === "rest" && timing.endTime !== Infinity) {
          animation.finish();
        } else {
          animation.pause();
          animation.currentTime =
            timing.delay +
            (frame === "last" ? Number(timing.duration) * 0.999 : 0);
        }
      } catch {}
    }
  };

  let read = [];
  let placed = new Set();
  let pending = [];
  const watched = new Set(config.watched);
  const isPart = (el) => longNames(el).some((name) => watched.has(name));
  /** The elements whose class list differs from the other build's. */
  let changed = new Set();
  const digest = (text) => {
    const hash = hasher();
    hash.add(text);
    return hash.end();
  };

  /** A class list whatever its order. */
  const listOf = (el) => longNames(el).sort().join(" ");
  /** What a rule can ask of a control besides its attributes. */
  const CONTROL = [":disabled", ":checked", ":read-only", ":placeholder-shown"];
  /** All that a rule of either build can tell an element by, its place aside. */
  const nameOf = (el) => {
    let name = `${el.tagName}.${listOf(el)}`;
    for (const attribute of el.attributes) {
      for (const test of config.asked[attribute.name] ?? []) {
        if (el.matches(test)) name += test;
      }
    }
    if (el.matches("button,input,select,textarea")) {
      for (const test of CONTROL) if (el.matches(test)) name += test;
    }
    return name;
  };

  /** `hover`, `focus` or `active` asked of something inside the element. */
  const INWARD =
    /(?:has-|\*:|\[&).*(?:hover|focus|active)|(?:hover|focus|active).*(?:\*:|\[&)/;

  /** What a state on `el` can redraw: around it, on it and in it. */
  const reach = (el) => {
    const inner = inside(el);
    return [
      ...new Set([
        ...(inner.length > config.most
          ? inner.filter(
              (e) =>
                e === el ||
                e.parentElement === el ||
                isPart(e) ||
                changed.has(e),
            )
          : inner),
        ...above(el),
        ...[...(el.parentElement?.children ?? [])].slice(0, 20),
      ]),
    ].filter((e) => !SKIPPED.has(e.tagName) && placed.has(e));
  };
  /** Every element a pointer on `el` is also on, as far as anything asks. */
  const above = (el) => {
    const out = [];
    for (let e = el.parentElement; e; e = e.parentElement) {
      if (
        isPart(e) ||
        changed.has(e) ||
        longNames(e).some((name) => /^(orz-|group|peer)/.test(name))
      ) {
        out.push(e);
      }
    }
    return out;
  };

  let released = 0;
  let moved = 0;
  /** What the last look for something to press found, and what was pressed. */
  let aimed = null;
  let astray = null;
  addEventListener(
    "pointerdown",
    ({ target }) => {
      if (aimed !== null && !aimed.contains(target)) astray = labelOf(target);
    },
    true,
  );
  // Not `mouseup`, which a page that prevents `pointerdown` never sees.
  addEventListener("pointerup", () => released++, true);
  addEventListener("pointermove", () => moved++, true);

  /** What an act can mean, in the order it stands. */
  const fitting = ({ selector, name, flags }) => {
    const wanted = name === undefined ? null : new RegExp(name, flags);
    return [...document.querySelectorAll(selector)].filter((el) => {
      const { width, height } = el.getBoundingClientRect();
      if (width === 0 || height === 0) return false;
      const called =
        el.getAttribute("aria-label") ??
        el.getAttribute("placeholder") ??
        el.textContent ??
        "";
      return wanted === null || wanted.test(called.trim());
    });
  };
  /** Its middle, scrolled to, and what is on top there. */
  const middle = (el) => {
    el.scrollIntoView({ block: "center" });
    const { x, y, width, height } = el.getBoundingClientRect();
    const at = { x: x + width / 2, y: y + height / 2 };
    return { at, hit: document.elementFromPoint(at.x, at.y) };
  };

  window.__look = {
    hold,
    /** How often the pointer has moved and let go, and what it pressed amiss. */
    felt: () => ({ moved, released, astray }),
    /** What has the focus, and whether it takes words. */
    focused() {
      const el = document.activeElement ?? document.body;
      return {
        name: labelOf(el),
        takes: el.isContentEditable || el.matches("input,textarea"),
      };
    },
    /** Whether the page holds still, and a number for where everything is. */
    still(waits) {
      if (document.readyState !== "complete") return "loading";
      if (document.fonts.status !== "loaded") return "waiting for fonts";
      // One outside the window may stand for a block that waits to be near it,
      // and one that is not drawn for a picture that never will be.
      if (
        waits &&
        [...document.querySelectorAll(config.placeholders)].some((el) => {
          const { top, bottom, width } = el.getBoundingClientRect();
          return width > 0 && bottom > 0 && top < innerHeight;
        })
      ) {
        return "still showing placeholders";
      }
      const all = document.body.getElementsByTagName("*");
      if (all.length < 5) return "empty";
      let sum = all.length;
      for (const el of all) {
        const { x, y, width, height } = el.getBoundingClientRect();
        sum =
          (Math.imul(sum, 31) +
            x * 64 +
            y * 448 +
            width * 832 +
            height * 1088) |
          0;
      }
      return sum;
    },
    /** For each element, in the order they stand, a number and its box. */
    read(frame) {
      hold(frame);
      read = inside(document.documentElement);
      placed = new Set(read);
      const place = new Map(read.map((el, i) => [el, i]));
      return {
        shape: read.map((el) => el.tagName).join(),
        parents: read.map((el) => place.get(el.parentElement) ?? -1),
        numbers: read.map((el) => numberOf(el, true)),
        boxes: read.map(boxOf),
        classes: [...new Set(read.flatMap(longNames))].filter((name) =>
          watched.has(name),
        ),
      };
    },
    detail: (places) => places.map((i) => detailOf(read[i])),
    /** For each element that was read, a number for its class list. */
    lists: () => read.map((el) => digest(listOf(el))),
    /**
     * For each element that was read, a number for its kind: two of a kind
     * have the same names on them, in them and on all they are in, so that no
     * state can draw one unlike the other. And the places of what a state may
     * be hung on from around it.
     */
    kinds() {
      const at = new Map(read.map((el, i) => [el, i]));
      const names = read.map(nameOf);
      const outward = [];
      const parents = read.map((el) => at.get(el.parentElement) ?? -1);
      names.forEach((name, i) => {
        outward.push(digest(`${outward[parents[i]] ?? ""} ${name}`));
      });
      const inward = names.map(() => "");
      for (let i = names.length - 1; i >= 0; i--) {
        inward[i] = digest(`${names[i]} ${inward[i]}`);
        if (parents[i] >= 0) inward[parents[i]] += ` ${inward[i]}`;
      }
      return {
        kinds: names.map((_, i) => digest(`${outward[i]} ${inward[i]}`)),
        inner: read.flatMap((el) =>
          [...el.classList].some((name) => INWARD.test(name))
            ? inside(el)
                .filter((e) => e !== el && e.matches(config.focusable))
                .map((e) => at.get(e))
            : [],
        ),
      };
    },
    /** The places of all that `src/css` has a class or a state for. */
    candidates() {
      return read.flatMap((el, i) =>
        isPart(el) || config.stateful.some((s) => el.matches(s)) ? [i] : [],
      );
    },
    /**
     * What forcing a state on the elements at `places` takes: what the
     * pointer is on as well when it is on one, and all that a state of it can
     * redraw. `differing` are the places whose class list has changed.
     */
    parts(places, differing) {
      const at = new Map(read.map((el, i) => [el, i]));
      changed = new Set(differing.map((i) => read[i]));
      return places.map((place) => {
        const el = read[place];
        return {
          place,
          label: labelOf(el),
          above: above(el).map((e) => at.get(e)),
          reach: reach(el).map((e) => at.get(e)),
        };
      });
    },
    /** Marks the elements at `places`, so that the protocol can find them. */
    mark(places) {
      for (const i of places) read[i].setAttribute("data-look-compare", "");
    },
    /** Hides the carets, which blink out of step with everything here. */
    noCaret() {
      this.insert(
        "*{caret-color:transparent!important}.cm-cursorLayer{visibility:hidden!important}",
      );
    },
    height: () => document.documentElement.scrollHeight,
    insert(css) {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
      return style;
    },
    /**
     * Gives every colour of the theme a value no other has. In the default
     * theme five of them are the text's, and the ring is the primary, so a
     * rule that took the wrong one would look right here and wrong in half
     * the themes there are. Each moves by a step of 255 at most, and by what
     * follows from its name alone: a colour that one build lacks moves none
     * of the others.
     */
    tellColoursApart() {
      const root = document.documentElement;
      const own = [];
      for (const [name, [value]] of root.computedStyleMap()) {
        if (!name.startsWith("--") || !CSS.supports("color", value)) continue;
        let left = digest(name);
        const [r, g, b] = ["r", "g", "b"].map((channel) => {
          const step = (left % 101) - 50;
          left = Math.floor(left / 101);
          return `calc(${channel} + ${step / 12_750})`;
        });
        colours.push(name);
        own.push(`${name}:color(from ${value} srgb ${r} ${g} ${b})!important`);
      }
      // With transitions on, half the page would now be on its way.
      const still = this.insert(
        "*,::before,::after{transition:none!important}",
      );
      this.insert(`:root{${own.join(";")}}`);
      root.getBoundingClientRect();
      still.remove();
    },
    unmark() {
      for (const el of document.querySelectorAll("[data-look-compare]")) {
        el.removeAttribute("data-look-compare");
      }
    },
    /** The numbers of the elements at `places`, as they are now. */
    again(places) {
      hold("rest");
      return places.map((i) => numberOf(read[i], false));
    },
    /**
     * Writes rules into the page that draw nothing, to see which of them hit:
     * the ones of `probes` that a class on this page could fulfil.
     */
    probe(probes) {
      pending = probes.filter(({ where }) => document.querySelector(where));
      const style = document.createElement("style");
      style.textContent = pending.map(({ css }) => css).join("\n");
      document.head.append(style);
    },
    /** The rules that hit something just now, each told once. */
    hits(forced) {
      const found = [];
      pending = pending.filter(({ id, where, element, state }) => {
        if (state && !forced) return true;
        const name = `--look-compare-${id}`;
        for (const el of document.querySelectorAll(where)) {
          if (getComputedStyle(el, element || null).getPropertyValue(name)) {
            found.push(id);
            return false;
          }
        }
        return true;
      });
      return found;
    },
    /** Where to point for an act: the middle of the first thing that fits. */
    find({ press, ...what }) {
      aimed = null;
      astray = null;
      for (const el of fitting(what)) {
        const { at, hit } = middle(el);
        // A press on what is round it, as round a disabled button, which takes
        // none, is not one on it. A pointer over it is there all the same.
        if (hit === null || !(el.contains(hit) || (!press && hit.contains(el))))
          continue;
        if (press) aimed = el;
        return at;
      }
      return null;
    },
    /** Why `find` found nothing, for as much as there is to say. */
    missed(what) {
      const [el] = fitting(what);
      if (el === undefined) return "";
      const { hit } = middle(el);
      if (el.contains(hit)) return `: ${labelOf(el)} keeps moving`;
      return `: a press on ${labelOf(el)}${el.matches(":disabled") ? ", disabled," : ""} would land on ${hit === null ? "nothing" : labelOf(hit)}`;
    },
  };
}
