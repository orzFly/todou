import type { BlockRef } from "@todou/shared";

/**
 * Whether an edge still holds (T-377, T-886): its blocker has not crossed
 * the clear line, and the card it blocks is not closed. The one test every
 * block surface applies — both badges, both hover cards, both sidebar
 * sections — so none of them can disagree about which edges are still in
 * the way.
 */
export function holds(ref: BlockRef): boolean {
  return ref.cleared_at === null && !ref.blocked_closed;
}
