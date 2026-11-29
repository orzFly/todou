import { cn } from "@orz/ui";
import type * as React from "react";

/**
 * The band over a group of issue rows: a list's status group, an inbox
 * project, a day on the user page (T-755). One drawing, as `GroupCount` is one
 * count, so the three read as the same kind of group; its fill is the one an
 * @orz/ui table's head row takes. The frame stays with the caller: a pinned
 * list header carries its own border, the others sit inside their section's.
 */
export function GroupHeader({
  as: Element = "div",
  className,
  ...props
}: React.HTMLAttributes<HTMLElement> & { as?: "div" | "header" }) {
  return (
    <Element
      data-slot="group-header"
      className={cn(
        "flex items-center gap-2 bg-muted px-3.5 py-2 text-sm",
        className,
      )}
      {...props}
    />
  );
}
