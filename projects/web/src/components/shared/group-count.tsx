/**
 * How many a group holds, after its name: a list group, a board column, an
 * inbox project (T-755). One drawing, so the three read as the same count.
 */
export function GroupCount({ count }: { count: number }) {
  return (
    <span className="text-ui-sm text-muted-foreground tabular-nums">
      {count}
    </span>
  );
}
