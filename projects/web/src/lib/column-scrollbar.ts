import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { useOverlayScrollbars } from "@orz/ui/hooks/use-overlay-scrollbars";
import { useSkinShell } from "@/lib/skin-shell.ts";

/**
 * A column never scrolls sideways, and `overflow-y-auto` leaves the x axis
 * computing to `auto`. The second theme is where the bar stands (`styles.css`).
 */
const optionsOf = (theme: string) =>
  ({
    overflow: { x: "hidden", y: "scroll" },
    // orz's default shows a bar until it is first scrolled.
    scrollbars: { theme: `os-theme-orz ${theme}`, autoHideSuspend: false },
  }) as const;

// Module scope: the hook wants the same object on every render.
const IN_COLUMN = optionsOf("os-theme-column");
const AT_WINDOW = optionsOf("os-theme-window-edge");
// In orz's own place, over the padding beside the cards, and out until the
// column is first scrolled.
const ON_BOARD = { overflow: { x: "hidden", y: "scroll" } } as const;

/**
 * The scrollbar of one of the shell's columns, the sidebar's, the
 * collection's or a board's: nothing at rest, and a thin bar clear of the
 * column's edge while the pointer is on the column or it scrolls (T-1112).
 * `slot` goes on a positioned parent wrapped directly around the scroller,
 * `viewport` and `className` on the scroller itself. `atWindow` is a column
 * that runs to the window's edge, `onBoard` one of a board's.
 *
 * Under a finger the bar stays the system's, which shows only while the column
 * moves and takes no room; one drawn over the column would take the finger
 * that lands on it (T-1239). A look can keep the browser's own as well, but
 * for a board's columns: theirs it colours.
 */
export function useColumnScrollbar(
  ready: boolean,
  {
    atWindow = false,
    onBoard = false,
  }: { atWindow?: boolean; onBoard?: boolean } = {},
) {
  const mouse = useMediaQuery(POINTER_FINE);
  const { nativeScrollbars } = useSkinShell();
  const drawn = mouse && (onBoard || !nativeScrollbars);
  return {
    ...useOverlayScrollbars(
      ready && drawn,
      onBoard ? ON_BOARD : atWindow ? AT_WINDOW : IN_COLUMN,
    ),
    // From the start, not once the bar arrives, an idle callback later: where
    // the native one takes room, what is in the column would widen then.
    className: drawn ? "[scrollbar-width:none]" : undefined,
  };
}
