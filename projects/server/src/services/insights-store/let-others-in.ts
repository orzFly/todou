import { setImmediate as nextTurn } from "node:timers/promises";

const TURNS = 20;

/**
 * Between two pieces of heavy work: let the requests that came meanwhile be
 * answered, and not just begun. On PGlite a transaction has the database to
 * itself, and a request asks it several things in a row; given one turn of the
 * event loop, it would wait out the next piece of work before each of them, and
 * requests pile up: for a second, behind fifty calendars, in place of 50 ms.
 * Turns that nobody uses take no time.
 */
export async function letOthersIn(): Promise<void> {
  for (let turn = 0; turn < TURNS; turn++) await nextTurn();
}
