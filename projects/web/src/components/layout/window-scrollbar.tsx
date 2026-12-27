import { PageScrollbar } from "@orz/ui/components/page-scrollbar";
import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import type { RefObject } from "react";
import { useSkinShell } from "@/lib/skin-shell.ts";
import { BORDER_OVERLAP, useHeaderHeight } from "@/lib/use-header-height.ts";

/**
 * How far the bar keeps from the header and from the window's foot, so that it
 * begins and ends level with a column's (`os-theme-column` in `styles.css`).
 */
const CLEAR = 7;

/**
 * The paper the window scrolls where a sidebar stands beside it, which puts
 * itself here (`PagePaper`): over it the window's bar shows, and over the
 * columns beside it their own (T-1112). Module scope, as there is one window:
 * the paper is the shell's on one page and the settings' own on another.
 */
export const windowArea: RefObject<HTMLDivElement | null> = { current: null };

/**
 * The window's own scrollbar, as thin and as quiet as the columns' (T-1112):
 * nothing at rest, and out while the page scrolls or the pointer is on it.
 * Once on every page that scrolls, for a page without it would have the
 * browser's, and lie its width narrower.
 *
 * In a look that draws the browser's bars, the window has that one.
 */
export function WindowScrollbar({
  besideColumns = false,
  headless = false,
}: {
  /** The page has columns with bars of their own, and this one's is the paper. */
  besideColumns?: boolean;
  /** The page has no header for the bar to begin under. */
  headless?: boolean;
}) {
  const headerHeight = useHeaderHeight();
  const { nativeScrollbars } = useSkinShell();
  if (nativeScrollbars) return null;
  return (
    <PageScrollbar
      data-header-follow=""
      area={besideColumns ? windowArea : undefined}
      gap={5}
      style={{
        top: headless
          ? CLEAR
          : belowHeader(headerHeight + BORDER_OVERLAP + CLEAR),
        bottom: CLEAR,
      }}
    />
  );
}
