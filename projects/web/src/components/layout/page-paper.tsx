import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { clsx } from "clsx";
import type { ComponentProps } from "react";
import { windowArea } from "@/components/layout/window-scrollbar.tsx";
import { BORDER_OVERLAP, useHeaderHeight } from "@/lib/use-header-height.ts";

/**
 * The sheet of paper a page lies on beside a sidebar (T-1085), as orz's
 * `PaneGroup` draws the panes of an app. The window scrolls the page, so the
 * paper's own corner goes up under the header with its top; the one drawn here
 * stays under the header's foot.
 *
 * `relative` puts it over the sidebar, whose last pixel its seam stands on: the
 * sidebar is sticky, and would be painted over a paper that is not positioned.
 *
 * `joined` is the paper of a card beside its collection: the two are one sheet
 * (T-1112), so there is no seam and no corner between them, only the seam that
 * runs on along the top.
 *
 * `bare` is the same element without the paper, so that a page keeps its
 * place, and what it holds, as the sidebar comes and goes.
 */
export function PagePaper({
  bare = false,
  joined = false,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { bare?: boolean; joined?: boolean }) {
  const headerHeight = useHeaderHeight();
  return (
    <div
      ref={bare ? undefined : windowArea}
      className={clsx(
        !bare && "todou-page-paper relative min-w-0",
        // A pixel over the collection's. Where the two meet between device
        // pixels, as at 150%, both edges are blurred, and the shell showed
        // through them as the line this is here not to have.
        !bare && joined && "todou-page-paper--joined -ml-px",
        className,
      )}
      {...props}
    >
      {bare ? null : (
        <div
          aria-hidden
          data-header-follow=""
          className="todou-page-corner pointer-events-none sticky z-35 h-0"
          // Not tucked under the header, as other layers are: the seam is a
          // single pixel, and would be the one that is hidden.
          style={{ top: belowHeader(headerHeight + BORDER_OVERLAP) }}
        />
      )}
      {children}
    </div>
  );
}
