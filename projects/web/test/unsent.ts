import {
  dropUnsent,
  type UnsentCard,
  unsentOn,
} from "../src/lib/unsent-comments.ts";

/** Clears what a case's comments left behind, which the next one would open on. */
export function forgetUnsent(card: UnsentCard): void {
  const { sending, waiting } = unsentOn(card);
  for (const { id } of [...sending, ...waiting]) dropUnsent(card, id);
}
