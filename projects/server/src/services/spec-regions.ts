import { setImmediate } from "node:timers/promises";
import {
  type UnchangedRegion,
  unchangedRegions,
} from "@todou/shared/spec-remap";

let turns: Promise<void> = Promise.resolve();

/** Waits for a turn of the event loop that nothing else here computes in. */
function turn(): Promise<void> {
  turns = turns.then(() => setImmediate());
  return turns;
}

let long: Promise<unknown> = Promise.resolve();

/**
 * `unchangedRegions` without holding the server up (T-617): it works for a
 * few milliseconds per turn of the event loop, whoever asked and however
 * many did, so every other request goes on being answered in between.
 *
 * Nearly every pair is done in its first turn. The ones that are not take
 * the rest of theirs one pair after another: a `/api/batch` can ask for
 * fifty at once, and each keeps megabytes while it is being worked on.
 */
export async function regionsInTurns(
  oldBody: string,
  newBody: string,
): Promise<UnchangedRegion[] | null> {
  const work = unchangedRegions(oldBody, newBody);
  await turn();
  const first = work.next();
  if (first.done) return first.value;
  const rest = long.then(async () => {
    for (;;) {
      await turn();
      const step = work.next();
      if (step.done) return step.value;
    }
  });
  long = rest.catch(() => {});
  return rest;
}
