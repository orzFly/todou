import { viewportStrips } from "@orz/ui/hooks/viewport-chrome";
import { isOverlaid } from "@orz/ui/lib/under-overlays";
import { sel } from "@orz/ui/names";
import { useEffect } from "react";
import { hasWordsSelected } from "@/lib/quote-selection.ts";

/**
 * On what the reader goes on with whether or not the focus is in it: an editor
 * that stands in the place of what it edits, questions with an answer begun.
 */
export const IN_HAND = { "data-in-hand": "" } as const;

/** What has a menu or a popover open, which is drawn elsewhere and goes with it. */
const OPENER = "[aria-haspopup][aria-expanded=true]";
/** What is at work for as long as it has the focus, however that came to it. */
const FIELD = "input, textarea, select, [contenteditable=true], iframe";
/** A bar stays where it is as the page goes by, and so does all that is in it. */
const BAR = "[data-makes-room]";

/** Or behind a phone's keyboard, which its own field may be until it scrolls. */
function isInSight(el: Element): boolean {
  const { top, bottom } = el.getBoundingClientRect();
  const { layout } = viewportStrips();
  return bottom > layout.top && top < layout.foot;
}

const isOf = (page: Element, el: Element) =>
  page.contains(el) && el.closest(BAR) === null;

/**
 * What the reader has gone to with the keyboard. The focus is on a button that
 * was pressed as well, and on what it was handed back to once an editor or a
 * menu had closed, and there nobody is at it any more.
 */
let wentTo: EventTarget | null = null;

/** Notes where the keyboard goes, while a card is there to ask. */
export function useKeyboardPlace(): void {
  useEffect(() => {
    let isGoing = false;
    const mounted = new AbortController();
    const options = { capture: true, signal: mounted.signal };
    document.addEventListener(
      "keydown",
      ({ key }) => {
        isGoing = /^(Tab|Arrow)/.test(key);
        // The browser moves the focus before it does anything else.
        setTimeout(() => {
          isGoing = false;
        });
      },
      options,
    );
    document.addEventListener(
      "focusin",
      ({ target }) => {
        wentTo = isGoing ? target : null;
      },
      options,
    );
    return () => {
      mounted.abort();
      wentTo = null;
    };
  }, []);
}

/** What of `page` the reader writes in or has the keyboard on, and can see. */
export function inHandOf(page: Element): Element[] {
  const at = document.activeElement;
  // Who writes a comment is at the page's end, whatever they left open above.
  if (at?.closest(".todou-issue-dock")) return [];
  const held = [...page.querySelectorAll("[data-in-hand]")];
  if (at !== null && isOf(page, at) && (at === wentTo || at.matches(FIELD)))
    held.push(at);
  return held.filter(isInSight);
}

/** The menus and popovers that `page` has open, by what opened them. */
const openersOf = (page: Element) =>
  [...document.querySelectorAll(OPENER)].filter(
    (el) => isOf(page, el) && isInSight(el),
  );

/**
 * All of `page` that the reader has in hand and that stands somewhere in it,
 * what has the focus first.
 */
export function heldOf(page: Element): Element[] {
  const held = [...inHandOf(page).reverse(), ...openersOf(page)];
  const from = hasWordsSelected() ? window.getSelection()?.anchorNode : null;
  const words = from instanceof Element ? from : from?.parentElement;
  if (words && isOf(page, words) && isInSight(words)) held.push(words);
  return held;
}

/**
 * Whether the reader has something of `page` in hand, which would go from
 * under them if the page went by itself to what is new at its end: words they
 * selected (T-1309), what they write in or have the keyboard on, what they
 * have opened (T-1311).
 */
export function hasInHand(page: Element): boolean {
  if (hasWordsSelected()) return true;
  return (
    openersOf(page).length > 0 ||
    // A dialog has all of the page under it, and gives the focus back to it.
    (document.querySelector(OPENER) === null && isOverlaid(document)) ||
    document.querySelector(sel("orz-hover-card-content")) !== null ||
    inHandOf(page).length > 0
  );
}
