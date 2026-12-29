import { usableViewport } from "@orz/ui/hooks/scroll-insets";
import type { LineRange } from "./spec-changes.ts";

/**
 * Commenting on a passage without a pointer (T-1164). The document is one
 * stop of Tab; from it the arrows move a place in it, a block at a time in
 * the rendered view and a line at a time in the source, and Enter comments
 * there. The two views, and each file of a stack, are surfaces that know
 * their own text; where the place is and what the keys do is here, once.
 */

/** Something the place can stand on. */
export type PassageStop = {
  el: HTMLElement;
  /** Its source lines, on the side it belongs to; null for a fold. */
  lines: LineRange | null;
  /** A deleted line of a diff counts the version before. */
  old?: boolean;
  /** Shows what is folded away here. Enter does this rather than comment. */
  open?: () => void;
};

/** Words of one stop, by their order in it, both included. */
export type WordSpan = { from: number; to: number };

/** What a comment made now would be on. */
export type PassageTarget = { label: string; stage: () => void };

export type PassageQuery =
  | { kind: "lines"; start: number; end: number }
  | { kind: "words"; text: string };

export type PassageMatch = PassageTarget & {
  /** Draws it and brings it into view; the answer takes the drawing off. */
  show: () => () => void;
  /** The stop it is in, once it has been shown. */
  stop: () => PassageStop | undefined;
};

export type PassageSurface = {
  /** In the page's own tree, which is what puts surfaces in order. */
  root: HTMLElement;
  /** The file, named where several are on the page. */
  path: string;
  stops: () => PassageStop[];
  target: (
    stops: PassageStop[],
    words: WordSpan | null,
  ) => PassageTarget | null;
  /** How many words a stop has to go among; none where it has no such thing. */
  wordCount: (stop: PassageStop) => number;
  /** The text to select, which is what draws the place and brings its button. */
  range: (
    stops: PassageStop[],
    words: WordSpan | null,
  ) => { start: [Node, number]; end: [Node, number] } | null;
  /** What it draws beside that; nothing for an empty list. */
  paint?: (stops: PassageStop[]) => void;
  /** Text of it selected another way, where no button is offered for that. */
  selected?: () => { target: PassageTarget; at: Node } | null;
  find: (query: PassageQuery) => PassageMatch[];
};

export type PassageSnapshot = {
  /** What the place is on, in the words of its button; "" for nowhere. */
  label: string;
  /** What a screen reader is told: focus alone does not say it. */
  said: string;
};

const NOWHERE: PassageSnapshot = { label: "", said: "" };

/** Room under a stop for the button that hangs from it. */
const BELOW = 48;
const ABOVE = 12;

/** How long a jump may still be gliding to where it put the place. */
const LANDING_MS = 1500;

/** The button over a selection is orz's, and a press on it is not a move. */
const ACTION = "[data-selection-action]";

function deepActive(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function inView(el: Element): boolean {
  const { top, height } = usableViewport();
  const rect = el.getBoundingClientRect();
  return rect.bottom > top && rect.top < top + height;
}

export type Passages = ReturnType<typeof createPassages>;

export function createPassages() {
  const surfaces = new Set<PassageSurface>();
  const listeners = new Set<() => void>();
  let snapshot = NOWHERE;
  /** Where the place is: `head` moves, `tail` is where Shift left the other end. */
  let head: PassageStop | null = null;
  let tail: PassageStop | null = null;
  let words: WordSpan | null = null;
  /** Whether the keys are the document's: the focus is on `head`, by the keyboard. */
  let active = false;
  let landedAt = Number.NEGATIVE_INFINITY;
  /** A comment was opened from here, and the focus comes back once it is done. */
  let owed = false;
  /** Whether the last thing pressed was a key. */
  let byKeys = false;
  /** The block that is a stop of Tab, beside the document's own controls. */
  let entry: HTMLElement | null = null;
  /** In front of the document; see `setGate`. */
  let gate: HTMLElement | null = null;
  /** What the button over a selection made another way would do. */
  let offered: { does: () => void; at: Node } | null = null;
  let selected: { start: [Node, number]; end: [Node, number] } | null = null;

  const publish = (next: PassageSnapshot) => {
    if (next.label === snapshot.label && next.said === snapshot.said) return;
    snapshot = next;
    for (const notify of listeners) notify();
  };

  const ordered = () =>
    [...surfaces].sort((a, b) =>
      a.root.compareDocumentPosition(b.root) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
    );
  type Placed = { surface: PassageSurface; stop: PassageStop };
  const everything = (): Placed[] =>
    ordered().flatMap((surface) =>
      surface.stops().map((stop) => ({ surface, stop })),
    );
  /**
   * Where a stop is among those on the page now. One whose element was drawn
   * again is found by its lines.
   */
  const indexOf = (all: Placed[], stop: PassageStop | null): number => {
    if (stop === null) return -1;
    const same = all.findIndex((one) => one.stop.el === stop.el);
    if (same >= 0 || stop.lines === null) return same;
    const { start } = stop.lines;
    return all.findIndex(
      (one) =>
        one.stop.lines?.start === start &&
        (one.stop.old ?? false) === (stop.old ?? false),
    );
  };

  const setEntry = (stop: PassageStop) => {
    if (entry === stop.el) return;
    // A button is a stop of Tab by itself, and stays one.
    if (entry !== null && entry.tagName !== "BUTTON") {
      entry.removeAttribute("tabindex");
    }
    entry = stop.el;
    if (entry.tagName !== "BUTTON") entry.tabIndex = 0;
  };

  const unpaint = () => {
    for (const surface of surfaces) surface.paint?.([]);
  };

  /** The run from `tail` to `head`, in one surface. */
  const run = (
    all: Placed[],
  ): { surface: PassageSurface; stops: PassageStop[] } | null => {
    const to = indexOf(all, head);
    const at = all[to];
    if (at === undefined) return null;
    const own = indexOf(all, tail);
    const from = all[own]?.surface === at.surface ? own : to;
    return {
      surface: at.surface,
      stops: all
        .slice(Math.min(from, to), Math.max(from, to) + 1)
        .map((one) => one.stop),
    };
  };

  const select = (range: typeof selected) => {
    selected = range;
    const selection = window.getSelection();
    if (selection === null) return;
    if (range === null) selection.removeAllRanges();
    else {
      selection.setBaseAndExtent(
        range.start[0],
        range.start[1],
        range.end[0],
        range.end[1],
      );
    }
  };

  const draw = (all: Placed[]) => {
    const now = run(all);
    if (now === null) return;
    const target = now.surface.target(now.stops, words);
    unpaint();
    now.surface.paint?.(now.stops);
    select(target === null ? null : now.surface.range(now.stops, words));
    const picked =
      words === null ? "" : (window.getSelection()?.toString() ?? "");
    publish(
      target === null
        ? NOWHERE
        : {
            label: target.label,
            said: `Comment ${target.label}${picked === "" ? "" : `, ${picked}`}`,
          },
    );
  };

  /** Brings a stop in clear of the page's bars, moving no more than it takes. */
  const reveal = (el: HTMLElement) => {
    const { top, height } = usableViewport();
    const rect = el.getBoundingClientRect();
    const over = rect.top - (top + ABOVE);
    const under = rect.bottom - (top + height - BELOW);
    // One taller than the window is read from its top.
    const by = over < 0 ? over : under > 0 ? Math.min(under, over) : 0;
    if (by !== 0) window.scrollBy({ top: by, behavior: "instant" });
  };

  const focus = (stop: PassageStop) => {
    setEntry(stop);
    active = true;
    stop.el.focus({ preventScroll: true });
  };

  /** Puts the place on `all[index]`; with `extend`, its other end stays. */
  const go = (all: Placed[], index: number, extend = false) => {
    const next = all[index];
    if (next === undefined) return;
    words = null;
    head = next.stop;
    if (!extend || tail === null) tail = next.stop;
    focus(next.stop);
    reveal(next.stop.el);
    draw(all);
  };

  const leave = () => {
    active = false;
    unpaint();
    if (selected !== null) select(null);
    publish(NOWHERE);
  };

  /** Where Tab and `c` come in: where the place is, or the first in view. */
  const landing = (all: Placed[]): number => {
    const own = indexOf(all, head);
    const at = all[own];
    if (
      at !== undefined &&
      (performance.now() - landedAt < LANDING_MS || inView(at.stop.el))
    ) {
      return own;
    }
    const { top } = usableViewport();
    // Something to comment on, rather than a fold over it.
    const first = all.findIndex(
      ({ stop }) =>
        stop.open === undefined &&
        stop.el.getBoundingClientRect().bottom > top + ABOVE,
    );
    return first >= 0 ? first : all.length - 1;
  };

  /** How many stops a page is, from `from`; one at the least. */
  const pageFrom = (all: Placed[], from: number, direction: 1 | -1): number => {
    const start = all[from]?.stop.el.getBoundingClientRect().top ?? 0;
    const room = usableViewport().height - BELOW - ABOVE;
    let at = from;
    for (let next = all[at + direction]; next !== undefined; ) {
      const away = next.stop.el.getBoundingClientRect().top - start;
      if (Math.abs(away) > room) break;
      at += direction;
      next = all[at + direction];
    }
    return at === from ? from + direction : at;
  };

  /**
   * A stop taller than the window is scrolled through before it is left, or
   * its end would go by unread.
   */
  const scrollsWithin = (direction: 1 | -1): boolean => {
    if (head === null) return false;
    const { top, height } = usableViewport();
    const rect = head.el.getBoundingClientRect();
    if (rect.height <= height - ABOVE - BELOW) return false;
    const left =
      direction === 1 ? rect.bottom - (top + height) : top - rect.top;
    if (left <= 1) return false;
    window.scrollBy({
      top: direction * Math.min(left + BELOW, height * 0.8),
      behavior: "instant",
    });
    return true;
  };

  const goWord = (
    all: Placed[],
    direction: 1 | -1 | "first" | "last",
    extend: boolean,
  ) => {
    const at = all[indexOf(all, head)];
    if (at === undefined) return;
    const count = at.surface.wordCount(at.stop);
    if (count === 0) return;
    tail = head;
    const to =
      direction === "first"
        ? 0
        : direction === "last"
          ? count - 1
          : words === null
            ? direction === 1
              ? 0
              : count - 1
            : Math.max(0, Math.min(count - 1, words.to + direction));
    words = { from: extend && words !== null ? words.from : to, to };
    draw(all);
  };

  /**
   * Opens the fold the place is on and goes to the first of what it held. It
   * is drawn a frame later at the soonest, and the fold itself is gone.
   */
  const openFold = (all: Placed[], at: number, open: () => void) => {
    const before = all[at - 1];
    const surface = all[at]?.surface;
    open();
    requestAnimationFrame(() => {
      const now = everything();
      const kept =
        before?.surface === surface ? indexOf(now, before?.stop ?? null) : -1;
      const first = now.findIndex((one) => one.surface === surface);
      go(now, kept >= 0 ? kept + 1 : first);
    });
  };

  /** Leaves the place on a stop a comment is being made on from elsewhere. */
  const place = (stop: PassageStop) => {
    head = stop;
    tail = stop;
    words = null;
    landedAt = performance.now();
    owed = true;
  };

  const takeSelected = (): typeof offered => {
    if (offered !== null) return offered;
    for (const surface of surfaces) {
      const own = surface.selected?.() ?? null;
      if (own !== null) return { does: own.target.stage, at: own.at };
    }
    return null;
  };

  const act = () => {
    const now = run(everything());
    const target = now?.surface.target(now.stops, words) ?? null;
    if (target === null) return;
    owed = true;
    leave();
    target.stage();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    byKeys = true;
    if (event.key === "Tab") {
      // Before the browser looks for the next stop: which one the document
      // offers depends on what is in view, and nothing else asks.
      const from = document.activeElement;
      if (gate !== null) {
        const ahead =
          !event.shiftKey &&
          from !== null &&
          (from.compareDocumentPosition(gate) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0;
        gate.tabIndex = ahead ? 0 : -1;
      }
      if (active) return;
      const all = everything();
      const at = all[landing(all)];
      if (at !== undefined) setEntry(at.stop);
      return;
    }
    if (!active || head === null || event.defaultPrevented) return;
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    // Drawn again under the reader, the stop took the focus with it.
    if (head.el.isConnected && deepActive() !== head.el) return;
    const all = everything();
    const at = indexOf(all, head);
    if (at < 0) return;
    const extend = event.shiftKey;
    const last = all.length - 1;
    const step = (to: number) => {
      const next = Math.max(0, Math.min(last, to));
      // A comment is on one file: Shift stops at its edge.
      if (extend && all[next]?.surface !== all[at]?.surface) return;
      go(all, next, extend);
    };
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const direction = event.key === "ArrowDown" ? 1 : -1;
        if (words === null && !extend) {
          if (scrollsWithin(direction)) break;
          // Past the last stop the page may still have something to show.
          if (all[at + direction] === undefined) return;
        }
        step(at + direction);
        break;
      }
      case "PageDown":
        step(pageFrom(all, at, 1));
        break;
      case "PageUp":
        step(pageFrom(all, at, -1));
        break;
      case "Home":
      case "End":
        if (words !== null) {
          goWord(all, event.key === "Home" ? "first" : "last", extend);
        } else if (!extend) go(all, event.key === "Home" ? 0 : last);
        break;
      case "ArrowRight":
        goWord(all, 1, extend);
        break;
      case "ArrowLeft":
        goWord(all, -1, extend);
        break;
      case "Escape":
        if (words !== null || tail?.el !== head.el) go(all, at);
        else {
          leave();
          head.el.blur();
        }
        break;
      case "Enter": {
        const open = all[at]?.stop.open;
        if (open !== undefined) openFold(all, at, open);
        else act();
        break;
      }
      default:
        return;
    }
    event.preventDefault();
  };

  const onFocusIn = (event: FocusEvent) => {
    const [el] = event.composedPath();
    if (!(el instanceof HTMLElement) || (active && el === head?.el)) return;
    // A press on the document focuses its stop of Tab as well, and is no move.
    if (!el.matches(":focus-visible")) return;
    const host = event.target as Node;
    if (![...surfaces].some(({ root }) => root.contains(host))) return;
    const all = everything();
    const index = all.findIndex((one) => one.stop.el === el);
    if (index >= 0) go(all, index);
  };

  const onFocusOut = (event: FocusEvent) => {
    if (!active || event.composedPath()[0] !== head?.el) return;
    const to = event.relatedTarget;
    if (to instanceof Element && to.closest(ACTION) !== null) return;
    // Moving within the document, the place is drawn again where it went.
    queueMicrotask(() => {
      if (active && deepActive() !== head?.el) leave();
    });
  };

  const onPointerDown = (event: PointerEvent) => {
    byKeys = false;
    if (!active) return;
    const target = event.target;
    if (target instanceof Element && target.closest(ACTION) !== null) return;
    // The press makes a selection of its own, or clears this one.
    active = false;
    selected = null;
    unpaint();
    publish(NOWHERE);
  };

  return {
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    getSnapshot: () => snapshot,

    register: (surface: PassageSurface) => {
      surfaces.add(surface);
      return () => {
        surfaces.delete(surface);
      };
    },

    /**
     * What the button over this selection does: the place's own target while
     * the selection is the one drawn for it, null for any other.
     */
    ownTarget: (ends: { start: { node: Node; offset: number } }) => {
      if (!active || words !== null || selected === null) return null;
      const [node, offset] = selected.start;
      if (ends.start.node !== node || ends.start.offset !== offset) return null;
      // As it was drawn: a long source is not gone over again for each frame
      // the button is placed in.
      return snapshot.label === ""
        ? null
        : { label: snapshot.label, stage: act };
    },

    /**
     * The button over a selection says what it would do and where the
     * selection starts, and takes it back.
     */
    offer: (does: () => void, at: Node) => {
      const own = { does, at };
      offered = own;
      return () => {
        if (offered === own) offered = null;
      };
    },

    /** `c`: comments on what is selected, or goes into the document. */
    enter: (): boolean => {
      const all = everything();
      const taken = active ? null : takeSelected();
      if (taken !== null) {
        // The innermost, which an outer one comes before.
        const own = all.findLast(({ stop }) => stop.el.contains(taken.at));
        if (own !== undefined) place(own.stop);
        taken.does();
        return true;
      }
      if (all.length === 0) return false;
      go(all, landing(all));
      return true;
    },

    /**
     * What Tab meets first on its way into the document. The links and the
     * buttons above the reader come before the block they are at, and Tab
     * would go to one of those and take the page along; from here it is sent
     * to that block. Open to Tab only from ahead of the document: on the way
     * back it would send the reader in again, and there would be no way out.
     */
    setGate: (el: HTMLElement | null) => {
      gate = el;
    },
    throughGate: () => {
      if (gate !== null) gate.tabIndex = -1;
      const all = everything();
      if (all.length > 0) go(all, landing(all));
    },

    /** A jump went to `target`; the place goes with it, and the focus if it is here. */
    landOn: (target: Element) => {
      const all = everything();
      const index = all.findIndex(
        ({ stop, surface }) =>
          stop.open === undefined &&
          (stop.el === target ||
            target.contains(stop.el) ||
            stop.el.contains(target) ||
            target.contains(surface.root)),
      );
      const at = all[index];
      if (at === undefined) return;
      landedAt = performance.now();
      words = null;
      head = at.stop;
      tail = at.stop;
      if (!active) return;
      focus(at.stop);
      draw(all);
    },

    find: (query: PassageQuery): Array<PassageMatch & { path: string }> => {
      const on = ordered();
      return on.flatMap((surface) =>
        surface.find(query).map((match) => ({
          ...match,
          path: on.length > 1 ? surface.path : "",
        })),
      );
    },

    /**
     * Where the lines a comment is on are drawn, each time it is asked: of
     * `words`, where those are among them.
     */
    whereabouts: (
      {
        path,
        start,
        end,
        old,
      }: {
        path: string;
        /** Null for a comment on all of the file, which is nowhere in it. */
        start: number | null;
        end: number | null;
        old: boolean;
      },
      words: Range | null = null,
    ) => {
      if (start === null || end === null) return () => null;
      const drawn = () =>
        [...surfaces]
          .filter((surface) => surface.path === "" || surface.path === path)
          .flatMap((surface) => surface.stops())
          .filter(
            (stop) =>
              stop.lines !== null &&
              (stop.old ?? false) === old &&
              stop.lines.start <= end &&
              stop.lines.end >= start,
          )
          .map(({ el }) => el);
      let els = drawn();
      return () => {
        if (!els.every((el) => el.isConnected)) els = drawn();
        if (els.length === 0) return null;
        const boxes = els.map((el) => el.getBoundingClientRect());
        const top = Math.min(...boxes.map((box) => box.top));
        const bottom = Math.max(...boxes.map((box) => box.bottom));
        const said = words?.getBoundingClientRect();
        // Of words in a shadow root the range has all that hosts them.
        return said && said.height > 0 && said.top < bottom && said.bottom > top
          ? {
              top: Math.max(top, said.top),
              bottom: Math.min(bottom, said.bottom),
            }
          : { top, bottom };
      };
    },

    /** Comments on a match, and leaves the place there. */
    choose: (match: PassageMatch) => {
      const stop = match.stop();
      if (stop !== undefined) place(stop);
      match.stage();
    },

    /**
     * The comment opened from here is staged or given up. The focus went with
     * its box, and is put back where the reader was.
     */
    resume: () => {
      if (!owed) return;
      owed = false;
      // Whoever finished with a press goes on with one.
      if (!byKeys || document.activeElement !== document.body) return;
      const all = everything();
      const at = indexOf(all, head);
      if (at >= 0) go(all, at);
    },

    connect: () => {
      document.addEventListener("keydown", onKeyDown);
      document.addEventListener("focusin", onFocusIn);
      document.addEventListener("focusout", onFocusOut);
      document.addEventListener("pointerdown", onPointerDown, true);
      return () => {
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("focusin", onFocusIn);
        document.removeEventListener("focusout", onFocusOut);
        document.removeEventListener("pointerdown", onPointerDown, true);
      };
    },
  };
}

/**
 * What was typed to say where: a line, a range of them, or words of the text.
 * A range half typed, or typed backwards, is the line it opens with.
 */
export function passageQuery(typed: string): PassageQuery | null {
  const text = typed.trim();
  const lines = /^L?(\d+)(?:\s*[-–—]\s*(?:L?(\d+))?)?$/i.exec(text);
  if (lines !== null) {
    const start = Number(lines[1]);
    return {
      kind: "lines",
      start,
      end: Math.max(start, Number(lines[2] ?? start)),
    };
  }
  return text === "" ? null : { kind: "words", text };
}
