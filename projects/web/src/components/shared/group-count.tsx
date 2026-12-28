/**
 * How many a group holds, after its name: a list group, a board column, an
 * inbox project, a day on the user page (T-755). One drawing, so they all
 * read as the same count.
 * It never gives ground: a long name truncates beside it instead (T-303).
 *
 * `of` is how many there are without the filters, after how many they leave
 * (T-1190).
 */
export function GroupCount({ count, of }: { count: number; of?: number }) {
  return (
    <span className="todou-group-count shrink-0 whitespace-nowrap">
      {of === undefined ? count : `${count} / ${of}`}
    </span>
  );
}
