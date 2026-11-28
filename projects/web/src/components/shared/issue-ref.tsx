import { cn } from "@orz/ui";
import { formatRef } from "@todou/shared";
import { useRefPrefix } from "@/api/references.ts";

/**
 * A ref set as its own piece of a row. orz Typography sets what a user
 * copies or compares in `font-mono`, and a ref is copied into the CLI; a ref
 * inside text keeps the size around it and takes `font-mono` alone.
 */
export const ISSUE_REF_FACE = "font-mono text-ui-sm";

export function IssueRef({
  slug,
  number,
  className,
}: {
  slug: string;
  number: number;
  className?: string;
}) {
  return (
    <span
      className={cn(
        ISSUE_REF_FACE,
        "text-muted-foreground whitespace-nowrap",
        className,
      )}
    >
      {formatRef(useRefPrefix(slug), number)}
    </span>
  );
}
