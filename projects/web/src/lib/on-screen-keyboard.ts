import { usableViewport } from "@orz/ui/hooks/scroll-insets";
import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
import {
  headerHidden,
  VIEWPORT_CHROME_EVENT,
  viewportStrips,
} from "@orz/ui/hooks/viewport-chrome";

/** By then the page is not coming, or not soon: the keyboard goes again. */
const WAIT_MS = 5000;

/** Whether what is typed here is typed on the screen, as far as can be told. */
export const typesOnScreen = () => !window.matchMedia(POINTER_FINE).matches;

/**
 * For a tap that opens a page with a field to be typed in at once; called from
 * inside the tap. iOS raises the keyboard only for a focus that the tap itself
 * gives, and keeps it up for one that goes on from there to another field, but
 * the page's own field is a request away. Until it is there and takes the
 * focus, one that nobody sees has it, under the same `name` (T-1286).
 */
export function raiseKeyboard(name: string): void {
  if (!typesOnScreen()) return;
  const field = document.createElement("input");
  field.setAttribute("aria-label", name);
  // Under 16px Safari zooms the page in, and what is fixed at an edge of the
  // window it takes the colour of its bars from.
  field.style.cssText =
    "position:fixed;top:50%;left:50%;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px";
  document.body.append(field);
  const waited = setTimeout(() => field.blur(), WAIT_MS);
  field.addEventListener("focusout", () => {
    clearTimeout(waited);
    // Not in the middle of handing the focus on.
    setTimeout(() => field.remove());
  });
  field.focus({ preventScroll: true });
}

/** The first line of a field, with the padding over it. */
const FIRST_LINE = 40;
/** How much of the window a phone's keyboard leaves at the least. */
const LEAST_LEFT = 0.45;

/**
 * For a tap that opens a field in the page to be typed in at once; called from
 * inside the tap. `open` draws the field and gives it the focus. Its first line
 * is where the keyboard does not reach, clear of what is pinned over the page.
 *
 * Safari is not left to scroll for it. It puts the middle of the field in the
 * middle of what is left, which can be under what is pinned. And it does not
 * scroll at all for an editor low down in the window: from Safari 26 on,
 * CodeMirror lets a focus scroll the page and then puts the page back, which
 * undoes what Safari does for the keyboard as well (T-1286).
 */
export function openInSight(open: () => void): void {
  if (!typesOnScreen()) {
    open();
    return;
  }
  // Told so at the first focus and at the last: Safari 26 goes by the one, 27
  // by the other, and an editor sets its selection in between, which gives the
  // focus again without.
  const stay = (field: EventTarget | null) =>
    field instanceof HTMLElement && field.focus({ preventScroll: true });
  const first = ({ target }: FocusEvent) => stay(target);
  document.addEventListener("focus", first, true);
  open();
  document.removeEventListener("focus", first, true);
  const field = document.activeElement;
  if (field === null || field === document.body) return;
  queueMicrotask(() => {
    if (document.activeElement === field) stay(field);
  });
  keepStartInSight(field);
}

/** Now, as the keyboard comes, and until the reader does something. */
function keepStartInSight(field: Element): void {
  const untouched = new AbortController();
  const { signal } = untouched;
  const stop = () => untouched.abort();

  const look = () => {
    if (!field.isConnected) {
      stop();
      return;
    }
    const { layout, shown } = viewportStrips();
    const whole = layout.foot - layout.top;
    const isUp = shown.foot - shown.top < whole - 1;
    // Nothing is pinned over the page then (`useLowWindow`).
    const areAway = document.querySelector("[data-bars-away]") !== null;
    const { scrollMarginTop } = getComputedStyle(field);
    const { top, height } = usableViewport();
    const covered = isUp ? 0 : whole * (1 - LEAST_LEFT);
    const last = top + height - covered - FIRST_LINE;
    const start = top + (areAway ? 0 : Number.parseFloat(scrollMarginTop) || 0);
    const at = field.getBoundingClientRect().top;
    if (at >= start - 1 && at <= last) return;
    // The site's header comes back over the page as that goes up. With no room
    // left for it at once, it would take a second step.
    const header = at < start && !areAway ? headerHidden() : 0;
    const to = start + header <= last ? start + header : start;
    // Not by `scrollBy`: an iPhone adds that on to wherever Safari has taken the
    // page by the time it gets there.
    if (Math.abs(at - to) >= 1)
      window.scrollTo({ top: window.scrollY + at - to, behavior: "instant" });
  };

  look();
  window.addEventListener(VIEWPORT_CHROME_EVENT, look, { signal });
  for (const type of [
    "pointerdown",
    "wheel",
    "keydown",
    "beforeinput",
    "focusout",
  ])
    document.addEventListener(type, stop, {
      capture: true,
      passive: true,
      signal,
    });
}
