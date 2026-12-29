import { usableViewport } from "@orz/ui/hooks/scroll-insets";
import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";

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

/** Longer than an iPhone's keyboard takes: 485ms were seen. */
const COMING_MS = 1000;

/**
 * For an editor that a tap has opened, with the focus in it and the caret at its
 * start. As the keyboard comes, Safari scrolls the page until the middle of the
 * editor is halfway up what is left. The start of a long one is then out of
 * sight, or under what is pinned over the page, which Safari knows nothing of:
 * it is brought back once that has happened, unless the reader has moved on.
 */
export function keepStartInSight(): void {
  const editor = document.activeElement;
  if (editor === null || !typesOnScreen()) return;
  const coming = new AbortController();
  const { signal } = coming;
  const look = () => {
    const margin = Number.parseFloat(getComputedStyle(editor).scrollMarginTop);
    const { top } = editor.getBoundingClientRect();
    if (top < usableViewport().top + (margin || 0) - 1)
      editor.scrollIntoView({ block: "start", behavior: "instant" });
  };
  const stop = () => coming.abort();
  window.addEventListener(VIEWPORT_CHROME_EVENT, look, { signal });
  for (const type of ["pointerdown", "keydown", "beforeinput", "focusout"])
    document.addEventListener(type, stop, { capture: true, signal });
  setTimeout(stop, COMING_MS);
}
