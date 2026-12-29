import type { Status } from "./schemas/project.ts";

/**
 * How far along its project's work a status stands (T-1222): its rank among
 * the open ones, over how many there are. The first is 0, and no open status
 * reaches 1, which is what being closed is; a closed one has none.
 *
 * `statuses` is all of one project's, in any order.
 */
export function withProgress<
  S extends Pick<Status, "id" | "category" | "position">,
>(statuses: readonly S[]): Array<S & { progress: number | null }> {
  const open = statuses
    .filter((s) => s.category === "open")
    .sort((a, b) => a.position - b.position || a.id - b.id);
  const rank = new Map(open.map((s, i) => [s.id, i]));
  return statuses.map((s) => {
    const at = rank.get(s.id);
    return {
      ...s,
      // Three digits: finer than any drawing of it.
      progress:
        at === undefined ? null : Math.round((at / open.length) * 1000) / 1000,
    };
  });
}
