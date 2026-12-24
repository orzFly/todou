import { CardHeader } from "@orz/ui/components/card";
import { clsx } from "clsx";
import type * as React from "react";

/**
 * The head of a group of issue rows: a list's status group, an inbox project,
 * a day on the user page (T-755). One drawing, as `GroupCount` is one count,
 * so the three read as the same kind of group. Each group is a card standing
 * on the page's ground and this is its `CardHeader` (orz's Surfaces, T-883);
 * the card stays with the caller. Its inset is the rows' own, so the name
 * stands over their refs.
 */
export function GroupHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <CardHeader
      data-slot="group-header"
      className={clsx("flex-nowrap gap-2 px-3.5 py-2 text-sm", className)}
      {...props}
    />
  );
}
