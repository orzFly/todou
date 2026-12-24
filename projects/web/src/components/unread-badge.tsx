import { Badge } from "@orz/ui/components/badge";
import { clsx } from "clsx";
import type { ComponentProps } from "react";

/**
 * The unread count, wherever it is shown (T-202). Shared rather than copied
 * because the navbar badge and the project switcher's per-row badges count
 * the same thing — inbox rows — and a reader who sees them disagree in
 * shape or in the >99 cutoff would read that as two different metrics. An
 * issue row's count of new comments wears it for the same reason (T-935).
 * Placement is the caller's: only the count itself lives here.
 *
 * `muted` is a card told to wait (T-372): primary is for what asks for
 * attention now. The rest of the span's props pass through, so a caller that
 * names the count (`aria-label`) takes it back into the accessibility tree.
 */
export function UnreadBadge({
  count,
  className,
  muted = false,
  ...props
}: {
  count: number;
  className?: string;
  muted?: boolean;
} & Pick<ComponentProps<"span">, "title" | "role" | "aria-label">) {
  if (count <= 0) return null;
  return (
    <Badge
      {...(muted ? { variant: "secondary" as const } : {})}
      aria-hidden={props["aria-label"] === undefined ? true : undefined}
      data-muted={muted ? "" : undefined}
      className={clsx("todou-unread-badge min-w-4", className)}
      {...props}
    >
      {count > 99 ? "99+" : count}
    </Badge>
  );
}
