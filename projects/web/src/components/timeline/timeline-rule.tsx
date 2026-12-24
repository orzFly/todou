import { Button } from "@orz/ui/components/button";
import { Separator } from "@orz/ui/components/separator";
import { clsx } from "clsx";
import type { ReactNode } from "react";

/**
 * A thin rule with its content sitting in the middle of it.
 *
 * Shared by the hidden-run placeholder and the timeline's own section line
 * (T-281) so the two cannot drift apart: they say related things — "this gap
 * holds N", "this card holds N" — and a reader has to see them as one
 * vocabulary rather than two decorations.
 */
export function TimelineRule({
  children,
  className,
  ...rest
}: {
  children: ReactNode;
  className?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={clsx(
        "flex items-center gap-3 text-ui-sm text-muted-foreground",
        className,
      )}
      {...rest}
    >
      <Separator className="flex-1" />
      {children}
      <Separator className="flex-1" />
    </div>
  );
}

/**
 * The one visual weight both reveal entries take: a text link, because they
 * change what this page shows rather than writing anything.
 */
export function RevealLink({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <Button type="button" variant="link" size="xs" onClick={onClick}>
      {label}
    </Button>
  );
}
