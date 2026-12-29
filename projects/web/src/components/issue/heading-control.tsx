import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { useHeaderHeight } from "@/lib/use-header-height.ts";

/**
 * A control of the card's heading: the arrow back before the title, the ✕
 * after it. It is on the title's first line, and where the title wraps it
 * stays below the header while the other lines go by, level with the copy of
 * it that the title mirror has, until the mirror is there (T-1142).
 *
 * The rule of `className` gives `--control`, the height of the control's box.
 */
export function HeadingControl({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const headerHeight = useHeaderHeight();
  return (
    <span className={clsx("flex shrink-0 flex-col self-stretch", className)}>
      <span
        data-header-follow=""
        data-makes-room=""
        // Its margin takes its height back, so that the foot of the heading
        // does not push it up under the header before the mirror comes. It is
        // over the card's text by then, a few pixels of it.
        className="sticky z-1 -mb-(--control) flex h-(--control) items-center"
        style={{
          top: `calc(${belowHeader(headerHeight)} + (var(--title-mirror) - var(--control)) / 2)`,
        }}
      >
        {children}
      </span>
    </span>
  );
}
