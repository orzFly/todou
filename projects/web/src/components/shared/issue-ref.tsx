import { useQueries } from "@tanstack/react-query";
import { formatRef } from "@todou/shared";
import { clsx } from "clsx";
import type { CSSProperties } from "react";
import { referenceConfigQuery, useRefPrefix } from "@/api/references.ts";

/**
 * A ref set as its own piece of a row. orz Typography sets what a user
 * copies or compares in `font-mono`, and a ref is copied into the CLI; a ref
 * inside text keeps the size around it and takes `font-mono` alone.
 */
export const ISSUE_REF_FACE = "font-mono text-ui-sm";

/**
 * What a ref leading a title on its line wears, so it is centred in that line
 * rather than sat on the title's baseline, where the smaller face rides low
 * (T-954). As tall as the line, and top-aligned, so the two line boxes
 * coincide. `1lh`, because in `line-height` it reads the parent's line height
 * as a length; `inherit` would carry the title's unitless 1.5 over to the
 * ref's own 12px.
 */
export const REF_IN_TITLE = "leading-[1lh] align-top";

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

/**
 * `refColumnWidth` for a list of rows from any number of projects, read from
 * the cache every row's `IssueRef` reads its prefix from, so no extra request
 * goes out. `undefined` until every prefix is in: a width measured with a
 * prefix missing would be too narrow, and no width just leaves the refs
 * unaligned for a moment (T-935).
 */
export function useRefColumnWidth(
  rows: readonly { slug: string; number: number }[],
): string | undefined {
  const slugs = [...new Set(rows.map((row) => row.slug))];
  const prefixes = useQueries({
    queries: slugs.map((slug) => referenceConfigQuery(slug)),
    combine: (results) =>
      results.some((result) => result.data === undefined)
        ? undefined
        : new Map(
            results.map((result, i) => [
              slugs[i],
              result.data?.format.prefix ?? null,
            ]),
          ),
  });
  if (prefixes === undefined) return undefined;
  return refColumnWidth(
    rows.map((row) => formatRef(prefixes.get(row.slug) ?? null, row.number)),
  );
}

/**
 * What a row's `IssueRef` wears to take the list's ref width, which the `<ul>`
 * sets as `--issue-ref-width`. A variable rather than a prop because the rows
 * are memoised: a width that changed would redraw every one of them. Unset,
 * `var()` is invalid and the ref is as wide as itself.
 */
export const ISSUE_REF_WIDTH = "min-w-(--issue-ref-width)";

/** The `<ul>`'s half of `ISSUE_REF_WIDTH`: its `style`, from `useRefColumnWidth`. */
export function refWidthStyle(
  width: string | undefined,
): CSSProperties | undefined {
  return width === undefined
    ? undefined
    : ({ "--issue-ref-width": width } as CSSProperties);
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
      className={clsx(
        ISSUE_REF_FACE,
        "text-muted-foreground whitespace-nowrap",
        className,
      )}
    >
      {formatRef(useRefPrefix(slug), number)}
    </span>
  );
}
