import { configure, getConfig } from "@testing-library/react";
import { afterEach } from "vitest";

/**
 * Keeps a case that has already been reported from driving the next case's
 * page (T-844).
 *
 * vitest reports a timed-out case and moves on, but it cannot stop the case's
 * body: that resumes at its next await, and `screen` then finds whatever the
 * next case rendered. A timed-out insights case went on to type its own custom
 * dates into the next case's form, which then failed on a `to` it had never
 * set, so one slow case read as two failures and the second named the wrong
 * cause.
 *
 * Every findBy*, waitFor and user-event call runs through testing-library's
 * asyncWrapper, so one that began before a case ended and finishes after never
 * settles, whether it found what it waited for or not, and the leftover body
 * stops there. Rejecting would hand the error to whatever catch or finally the
 * leftover has, which could still touch the page.
 *
 * A leftover that resumes from some other await -- an `act()`, say -- and only
 * then starts a wait is not caught: by then that wait looks like the running
 * case's own.
 *
 * Counting ends assumes a file's cases run one at a time. Beside a
 * `.concurrent` case, a wait would take its neighbour's end for its own and
 * never settle.
 */
export function stopLeftoverCases(): void {
  let ended = 0;
  afterEach(() => {
    ended += 1;
  });
  const { asyncWrapper } = getConfig();
  configure({
    asyncWrapper: async (callback) => {
      const started = ended;
      try {
        return await asyncWrapper(callback);
      } finally {
        if (ended !== started) await new Promise<never>(() => {});
      }
    },
  });
}
