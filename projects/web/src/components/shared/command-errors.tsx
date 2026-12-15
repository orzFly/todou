import { FieldError } from "@orz/ui/components/field";
import { useEffect, useRef, useState } from "react";

/**
 * `reason` is the whole sentence the author is shown. It opens with the
 * command, the only place the command is named, as `@orz/query` words its own
 * reasons: `/label: nothing named "nope"` (T-1013). `line` only tells entries
 * apart and is never shown: the reason already names the value at fault, so
 * the line ahead of it said both twice.
 */
export type BrokenCommand = { line: string; reason: string };

/**
 * The block a composer shows above its editor when a recognized command line
 * names something that does not exist. Shared by the comment composer and the
 * new-issue page (T-307), which offer overlapping command sets and must
 * explain a broken one the same way.
 */
export function CommandErrors({ broken }: { broken: BrokenCommand[] }) {
  return (
    <>
      {broken.map((entry) => (
        <FieldError key={entry.line} role="alert">
          {entry.reason}
        </FieldError>
      ))}
    </>
  );
}

/**
 * How long a draft with a broken command line has to be still before the
 * page says so: the editor's own wait (`commandDecoration`'s `brokenAfter`),
 * so the error block and the line's marks come and go together.
 */
export const VERDICT_DELAY_MS = 1000;

const keyOf = (broken: readonly BrokenCommand[]) =>
  JSON.stringify(broken.map(({ line, reason }) => [line, reason]));

/**
 * What a composer reports about its broken command lines, as of when the
 * draft was last still. `/label b` on its way to `/label bug` is not a
 * mistake yet: while the author types, the verdict stays what it was, and it
 * catches up once the draft has not changed for `VERDICT_DELAY_MS`. A draft
 * with nothing broken is reported at once, so a fix never waits, and so is a
 * change that comes without an edit (a `/hide-all` preview landing).
 *
 * `judgeNow` is for the send: it reports the draft as it stands, and says
 * whether anything in it is broken.
 */
export function useCommandVerdict(
  draft: string,
  broken: BrokenCommand[],
): { shown: BrokenCommand[]; judgeNow: () => boolean } {
  // A draft as it was loaded is judged at once, as the editor marks it.
  const [held, setHeld] = useState(broken);
  const latest = useRef(broken);
  latest.current = broken;
  const lastDraft = useRef(draft);
  const editedAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const key = keyOf(broken);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `broken`, a new array every render.
  useEffect(() => {
    const edited = draft !== lastDraft.current;
    lastDraft.current = draft;
    if (edited) editedAt.current = Date.now();
    clearTimeout(timer.current);
    if (latest.current.length === 0) {
      setHeld([]);
      return;
    }
    const since =
      editedAt.current === null ? Infinity : Date.now() - editedAt.current;
    if (since >= VERDICT_DELAY_MS) {
      setHeld(latest.current);
      return;
    }
    timer.current = setTimeout(
      () => setHeld(latest.current),
      VERDICT_DELAY_MS - since,
    );
  }, [draft, key]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return {
    // A fix shows in the same frame it is made, not one effect later.
    shown: broken.length === 0 ? [] : held,
    judgeNow: () => {
      clearTimeout(timer.current);
      setHeld(latest.current);
      return latest.current.length > 0;
    },
  };
}
