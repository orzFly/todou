/**
 * How many a group holds, after its name: a list group, a board column, an
 * inbox project, a day on the user page (T-755). One drawing, so they all
 * read as the same count.
 * It never gives ground: a long name truncates beside it instead (T-303).
 */
export function GroupCount({ count }: { count: number }) {
  return (
    <span className="shrink-0 text-ui-sm text-muted-foreground tabular-nums">
      {count}
    </span>
  );
}
