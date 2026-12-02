import { cn } from "@orz/ui";
import { formatRef } from "@todou/shared";
import { useRefPrefix } from "@/api/references.ts";

/**
 * A ref set as its own piece of a row. orz Typography sets what a user
 * copies or compares in `font-mono`, and a ref is copied into the CLI; a ref
 * inside text keeps the size around it and takes `font-mono` alone.
 */
export const ISSUE_REF_FACE = "font-mono text-ui-sm";

/**
 * A `min-width` for each ref in a list of cards: the longest ref's, so every
 * title starts on one line rather than a character further along for every
 * extra digit (T-879). The face is monospaced, so the longest ref is the one
 * with the most characters and `ch` measures it without reading layout.
 */
export function refColumnWidth(refs: Iterable<string>): string | undefined {
  let widest = 0;
  for (const ref of refs) widest = Math.max(widest, Array.from(ref).length);
  return widest === 0 ? undefined : `${widest}ch`;
}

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
