import {
  type ScrollInsetOverlay,
  useScrollInsets,
} from "@orz/ui/hooks/scroll-insets";
import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";
import { type RefObject, useEffect } from "react";

/**
 * An iPhone held sideways has 115 to 126px over its keyboard, and the shell's
 * header with a card's title under it takes 92 of them: both lay over the very
 * line being typed (T-1232). While somebody types in so low a window, what is
 * pinned over the page lets go of the window's edge and goes by with the page,
 * except for the bar or the box that is typed in.
 *
 * What is pinned says so by `data-makes-room`, and with `"gone"` that it is a
 * copy of something on the page, or a button for later, and is not drawn at
 * all meanwhile. A box says with `"upright"` that the bars are to let go of a
 * phone held upright too, for what it is about to be seen over it (T-1236).
 * The rules are in `styles.css`, on `[data-bars-away]`. A sheet asks
 * `[data-low-window]`, which is of a phone held sideways alone, and reads what
 * is left of the window from `--low-window`. Its value is `"line"` where a box
 * has its buttons beside its one line, there being no room under it.
 */

/** The bars and a box with a line or two in it do not fit into less. */
const LOW = 200;
/** Nor do a line and the buttons under it into less than this: Safari's own bars, while they are out, leave 50 to 62px (T-1279). */
const LINE = 100;
/**
 * The two bars of a spec, 188px, the box for a comment, 205 to 241, and four
 * lines of what it is on do not fit into less: a keyboard leaves 376 to 460 of
 * a phone held upright, which has 600 and more without one.
 */
const UPRIGHT = 500;
/** It is as wide as this at the most, and one held sideways wider. */
const NARROW = 500;
/** Of a screen's shorter side: more than a phone's, less than a tablet's. */
const PHONE = 600;
/** Safari says that the keyboard is gone 420ms after the field has lost the focus. */
const LINGER_MS = 500;

const CARET =
  "textarea, [contenteditable]:not([contenteditable=false]), input:not([type=button], [type=checkbox], [type=color], [type=file], [type=hidden], [type=image], [type=radio], [type=range], [type=reset], [type=submit])";

/** What is typed in, while the bars are away for it. */
let typedIn: Element | null = null;

/**
 * Follows the keyboard over the page in `shell`, once, at the app's root.
 * `chromeless`: there is no shell for now.
 */
export function useLowWindow(
  shell: RefObject<HTMLElement | null>,
  chromeless: boolean,
): void {
  useEffect(() => {
    const page = shell.current;
    const vv = window.visualViewport;
    if (chromeless || page === null || vv == null) return;
    let bar: Element | null = null;
    let lingering = 0;

    const set = (field: Element | null, height: number) => {
      page.toggleAttribute("data-bars-away", field !== null);
      if (field === null || height >= LOW) {
        page.style.removeProperty("--low-window");
        page.removeAttribute("data-low-window");
      } else {
        page.style.setProperty("--low-window", `${height}px`);
        page.setAttribute("data-low-window", height < LINE ? "line" : "");
      }
      if (field === typedIn) return;
      typedIn = field;
      bar?.removeAttribute("data-typed-in");
      bar = field?.closest("[data-makes-room]") ?? null;
      bar?.setAttribute("data-typed-in", "");
      window.dispatchEvent(new Event(VIEWPORT_CHROME_EVENT));
    };

    const look = () => {
      window.clearTimeout(lingering);
      const height = Math.round(vv.height * vv.scale);
      const { width, height: tall } = window.screen;
      const isUpright = vv.width * vv.scale < NARROW;
      if (
        height >= (isUpright ? UPRIGHT : LOW) ||
        Math.min(width, tall) >= PHONE
      ) {
        set(null, height);
        return;
      }
      // An iPhone that is folded with its keyboard up says less than nothing is
      // left, until the page or the keyboard moves again (T-1235).
      if (height <= 0) return;
      const isAwayFor = (el: Element) =>
        height < LOW || el.closest('[data-makes-room="upright"]') !== null;
      const at = document.activeElement;
      // One in a menu or a dialog lies over the bars already.
      const field = at?.matches(CARET) && page.contains(at) ? at : null;
      if (field !== null) set(isAwayFor(field) ? field : null, height);
      else if (typedIn === null || !isAwayFor(typedIn)) set(null, height);
      // Back at once, the bars would come in over a keyboard on its way down.
      else lingering = window.setTimeout(() => set(null, height), LINGER_MS);
    };

    look();
    vv.addEventListener("resize", look);
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", look);
    return () => {
      vv.removeEventListener("resize", look);
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", look);
      window.clearTimeout(lingering);
      set(null, 0);
    };
  }, [shell, chromeless]);
}

/** `overlay`, or nothing while it has let go: it covers nothing then. */
function whilePinned(overlay: ScrollInsetOverlay): ScrollInsetOverlay {
  const ref = "ref" in overlay ? overlay.ref : overlay;
  // Read by orz each time it measures, as it does upon the event above, so
  // that a page need not be drawn again for a keyboard.
  const pinned = {
    get current() {
      const el = ref.current;
      return typedIn === null || el?.contains(typedIn) ? el : null;
    },
  };
  return "ref" in overlay ? { ...overlay, ref: pinned } : pinned;
}

/** `useScrollInsets`, for overlays that are marked `data-makes-room`. */
export function usePageInsets({
  top = [],
  bottom = [],
}: Parameters<typeof useScrollInsets>[0]): void {
  useScrollInsets({
    top: top.map(whilePinned),
    bottom: bottom.map(whilePinned),
  });
}
