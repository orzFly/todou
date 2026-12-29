import { sel } from "@orz/ui/names";
import { type RefObject, useEffect } from "react";

/**
 * Where the focus goes once the control that had it is gone (T-1163). The
 * browser drops it on `<body>`, and the next Tab starts from the page's head:
 * after every Cancel, every Restore, every row marked as read.
 *
 * orz's Accessibility page, "Returned", in this order: to what opened it; to
 * the row now in its place, else the one before it; else to the empty state
 * that stands in for the list. A control that was only disabled for as long as
 * its write took has it back.
 *
 * One watch over the page rather than a call at each place, so a control that
 * is added next year is kept too. It acts only where the focused element left
 * the page, or was disabled, and nobody has taken the focus since: a reader who
 * clicked on nothing meant to let go of it.
 */

/** What an editor says it was opened by: the name on `focusHome`. */
export const focusBack = (name: string) => ({ "data-focus-back": name });
/** On what opens it. Of several that are drawn, the first. */
export const focusHome = (name: string) => ({ "data-focus-home": name });
/** On what says which row it is, where a box or a badge comes before that. */
export const FOCUS_FIRST = { "data-focus-first": "" } as const;

// No field: under a finger it would bring the keyboard up.
const CONTROL = 'a[href], button, summary, [tabindex]:not([tabindex="-1"])';
const EMPTY = sel("orz-empty-state");
// What is landed on is to say which row it is; ↑ and ↓ would move it.
const MOVERS = sel("orz-reorder-buttons");
const BAR = sel("orz-toolbar");
const MORE = sel("orz-toolbar-overflow-trigger");

const enabled = (el: Element) =>
  !el.matches(":disabled, [aria-disabled=true]") &&
  el.closest("[inert], [aria-hidden=true]") === null &&
  (el.checkVisibility?.({ visibilityProperty: true }) ?? true);

const controlsOf = (el: Element) => [
  ...(el.matches(CONTROL) ? [el] : []),
  ...el.querySelectorAll(CONTROL),
];

const firstIn = (el: Element): HTMLElement | null =>
  ([...el.querySelectorAll("[data-focus-first]"), ...controlsOf(el)].find(
    (control) => enabled(control) && control.closest(MOVERS) === null,
  ) as HTMLElement | undefined) ?? null;

/** Its first control, or it, where it is an empty state and holds none. */
function landing(el: Element): HTMLElement | null {
  const control = firstIn(el);
  if (control) return control;
  const empty = el.matches(EMPTY) ? el : el.querySelector(EMPTY);
  empty?.setAttribute("tabindex", "-1");
  return empty as HTMLElement | null;
}

/** The ⋯ that a command its bar has no room for is in (T-1297). */
const moreOver = (command: Element): HTMLElement | null =>
  command.closest("[inert]") &&
  (command.closest(BAR)?.querySelector<HTMLElement>(MORE) ?? null);

/** Where something was taken out: between these two of `parent`'s. */
type Gap = { parent: Node; before: Node | null; after: Node | null };

function* siblings(from: Node | null, step: "nextSibling" | "previousSibling") {
  for (let node = from; node !== null; node = node[step]) {
    if (node instanceof Element) yield node;
  }
}

function successor(back: string | null, gap: Gap, root: HTMLElement) {
  if (back) {
    const homes = [
      ...root.querySelectorAll<HTMLElement>(
        `[data-focus-home="${CSS.escape(back)}"]`,
      ),
    ];
    const home =
      homes.find(enabled) ?? homes.map(moreOver).find((more) => more !== null);
    if (home) return home;
  }

  let { parent, before, after } = gap;
  if (!(parent instanceof Element)) return null;
  // What stands there now, then what follows, then what is before it; and the
  // same around whatever holds the place, until something can be pressed.
  for (let place: Element = parent; ; ) {
    const start =
      before?.parentNode === place ? before.nextSibling : place.firstChild;
    const end = after?.parentNode === place ? after : null;
    if (parent === place) {
      for (const el of siblings(start, "nextSibling")) {
        if (el === end) break;
        const to = landing(el);
        if (to) return to;
      }
    }
    for (const el of siblings(end, "nextSibling")) {
      const to = landing(el);
      if (to) return to;
    }
    if (before?.parentNode === place) {
      for (const el of siblings(before, "previousSibling")) {
        const to = landing(el);
        if (to) return to;
      }
    }
    if (place === root || place.parentElement === null) return null;
    before = place.previousSibling;
    after = place.nextSibling;
    parent = place;
    place = place.parentElement;
  }
}

/** Watches `root`, the page without what is drawn over it, until it is stopped. */
export function keepFocus(root: HTMLElement): () => void {
  const page = root.ownerDocument;
  const view = page.defaultView ?? window;
  /** What has the focus or had it last; and that in the page itself. */
  let last: HTMLElement | null = null;
  let held: HTMLElement | null = null;
  let gap: Gap | null = null;
  /** It was disabled with the focus on it, which nobody took off it. */
  let parked = false;
  /** The editor it is in, read while it is: React draws another in its `<div>`. */
  let back: string | null = null;
  let at = "";
  let keys = true;
  let frame = 0;

  const lost = () =>
    page.activeElement === null || page.activeElement === page.body;
  const forget = () => {
    last = null;
    held = null;
    gap = null;
    view.cancelAnimationFrame(frame);
  };

  const hand = () => {
    if (held === null || last === null || !lost()) return;
    // Another page: it starts from its head, as any page does.
    if (view.location.pathname !== at) return forget();
    // Still there: a script let go of it, or it waits for its own write and
    // has the focus back once that is over.
    if (last.isConnected) {
      if (parked && enabled(last)) give(last);
      return;
    }
    if (held.isConnected) {
      if (enabled(held)) give(held);
      return;
    }
    if (gap !== null) give(successor(back, gap, root));
  };
  const give = (to: HTMLElement | null) => {
    if (to === null) return;
    // Nothing moves on the page, and no ring for who pressed with a pointer.
    to.focus({ preventScroll: true, focusVisible: keys } as FocusOptions);
  };
  // After the overlay that is closing has handed the focus back itself: it
  // does so in a timeout, and its owner a frame later.
  const soon = () => {
    view.cancelAnimationFrame(frame);
    frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(hand);
    });
  };

  const observer = new MutationObserver((records) => {
    if (last === null) return;
    if (last.isConnected && last.matches(":disabled")) parked = true;
    if (held !== null && !held.isConnected) {
      // Taken out with it inside, or with the place it was in; and not always
      // in that order: CodeMirror empties its box once React has taken that out.
      const taken = new Set(records);
      const outOf = (from: Node) =>
        from.isConnected
          ? undefined
          : [...taken].find(({ removedNodes }) =>
              [...removedNodes].some((node) => node.contains(from)),
            );
      let record = outOf(gap?.parent ?? held);
      while (record) {
        taken.delete(record);
        gap = {
          parent: record.target,
          before: record.previousSibling,
          after: record.nextSibling,
        };
        record = outOf(gap.parent);
      }
    }
    if (held?.isConnected) gap = null;
    if (lost()) soon();
  });

  /** The page's own control that the reader is on, whatever is drawn over it. */
  const hold = (control: HTMLElement) => {
    held = control;
    gap = null;
    back =
      control.closest("[data-focus-back]")?.getAttribute("data-focus-back") ??
      null;
    at = view.location.pathname;
  };

  const watching = new AbortController();
  const { signal } = watching;
  page.addEventListener(
    "focusin",
    ({ target }) => {
      if (!(target instanceof HTMLElement)) return;
      last = target;
      parked = false;
      if (root.contains(target)) hold(target);
    },
    { signal },
  );
  page.addEventListener(
    "keydown",
    () => {
      keys = true;
      // Who goes on has seen where the focus went.
      if (lost()) forget();
    },
    { capture: true, signal },
  );
  page.addEventListener(
    "pointerdown",
    ({ target }) => {
      keys = false;
      // What is pressed is what opened the rest, focused or not: a menu takes
      // the focus before its button has it, and Safari gives a button none. A
      // press on nothing lets go.
      const control =
        target instanceof Element ? target.closest(CONTROL) : null;
      if (!(control instanceof HTMLElement)) return forget();
      last = control;
      parked = false;
      if (root.contains(control)) hold(control);
    },
    { capture: true, signal },
  );
  observer.observe(page.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled"],
  });
  return () => {
    watching.abort();
    observer.disconnect();
    view.cancelAnimationFrame(frame);
  };
}

/**
 * Keeps the focus in the page that `inside` is an element of. `drawn`: anew
 * whenever it is another element.
 */
export function useKeptFocus(
  inside: RefObject<HTMLElement | null>,
  drawn: unknown,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies(drawn): the trigger, not an input.
  useEffect(() => {
    let root = inside.current;
    while (root?.parentElement && root.parentElement !== document.body) {
      root = root.parentElement;
    }
    return root === null ? undefined : keepFocus(root);
  }, [inside, drawn]);
}
