import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from "react";

/**
 * How wide the box a page is laid out in is, where that is not the window:
 * beside the home page's dock, `<main>` is what is left of the window once
 * the dock has taken its columns (T-904). `null` means no such box, so a
 * question about width is the window's.
 *
 * Exported for tests, which hand a page a width without laying anything out.
 */
export const ContentWidthContext = createContext<number | null>(null);

/**
 * Whether the page is drawn beside the dock (T-904): its back control has
 * nowhere to go that the inbox row beside it does not already lead to.
 */
export const DockContext = createContext(false);

export function useDockContext(): boolean {
  return useContext(DockContext);
}

/** The inside of `element`, less its padding, as the page inside it is laid out. */
function contentWidthOf(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (
    element.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  );
}

/**
 * Measures `target` while `enabled`, and answers `useWidthQuery` from that
 * measurement instead of from the window. Always mounted around the page,
 * enabled or not: a provider that came and went with the dock would change
 * the tree above the page, and React would mount the page again from scratch
 * every time the window crossed the dock's breakpoint.
 */
export function ContentWidthProvider({
  target,
  enabled,
  children,
}: {
  /**
   * The element itself rather than a ref to it: the box is this provider's
   * parent, whose ref is attached only after this provider's own effects
   * have run, so a ref read here on mount would still be empty.
   */
  target: HTMLElement | null;
  enabled: boolean;
  children: ReactNode;
}) {
  const [width, setWidth] = useState<number | null>(null);
  // Measured before the browser paints, so the page's first frame beside
  // the dock is already laid out for the box it is in.
  useLayoutEffect(() => {
    const element = target;
    if (!enabled || element === null) {
      setWidth(null);
      return;
    }
    setWidth(contentWidthOf(element));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setWidth(contentWidthOf(element)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [target, enabled]);
  return (
    <ContentWidthContext.Provider value={enabled ? width : null}>
      {children}
    </ContentWidthContext.Provider>
  );
}

/** The width a `(min-width: Npx)` query asks for. */
function minWidthOf(query: string): number {
  const found = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(query);
  if (found === null) {
    throw new Error(`useWidthQuery takes a (min-width: Npx) query: ${query}`);
  }
  return Number(found[1]);
}

/**
 * `useMediaQuery` for a question about room: one of the `(min-width: Npx)`
 * constants in `breakpoints.ts`, answered by the box the page is laid out in
 * where there is one, and by the window everywhere else.
 */
export function useWidthQuery(query: string): boolean {
  // Called either way, so the hooks run in the same order whether or not the
  // page is beside the dock.
  const viewport = useMediaQuery(query);
  const width = useContext(ContentWidthContext);
  if (width === null) return viewport;
  return width >= minWidthOf(query);
}
