import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { clsx } from "clsx";
import type { ComponentProps } from "react";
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
 * `bare` is the same element without the paper, so that a page keeps its
 * place, and what it holds, as the sidebar comes and goes.
 */
export function PagePaper({
  bare = false,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { bare?: boolean }) {
  const headerHeight = useHeaderHeight();
  return (
    <div
      className={clsx(!bare && "todou-page-paper relative min-w-0", className)}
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
