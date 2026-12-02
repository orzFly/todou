import { configure, getConfig } from "@testing-library/react";
import { beforeEach } from "vitest";

/** The stylesheet sonner adds to `<head>` as its module loads. */
export const isSonnerStylesheet = (style: HTMLStyleElement): boolean =>
  style.textContent?.startsWith("[data-sonner-toaster]") ?? false;

/**
 * happy-dom matches all ~110 of sonner's rules each time it computes an
 * element's style, and a role query computes one per candidate to rule out
 * hidden ones: on the user page's 364-day calendar one `getByRole` took
 * 250–300 ms with the sheet, 25 ms without (T-849). The sheet sets neither
 * `display` nor `visibility`, the only properties those checks read.
 *
 * Before each case rather than once: sonner loads with the test file, after
 * this setup has run.
 */
export function dropSonnerStylesheet(): void {
  beforeEach(() => {
    for (const style of document.head.querySelectorAll("style"))
      if (isSonnerStylesheet(style)) style.remove();
  });
}

/**
 * A query that fails builds its error with the whole page pretty-printed, and
 * a findBy* or waitFor fails its check on every DOM change until the page is
 * ready, throwing each of those errors away. A wait that gives up prints the
 * page into its final error itself (`onTimeout`), so its checks can skip it.
 *
 * testing-library marks those checks with an internal flag, for its own
 * costly role listing. Should the flag go, every error prints the page again,
 * and `query-cost.test.tsx` fails.
 */
export function skipPageInFailedChecks(): void {
  const { getElementError } = getConfig();
  const insideCheck = () =>
    (getConfig() as { _disableExpensiveErrorDiagnostics?: boolean })
      ._disableExpensiveErrorDiagnostics === true;
  configure({
    getElementError(message, container) {
      if (!insideCheck()) return getElementError(message, container);
      const error = new Error(message ?? "");
      // waitFor gives an error of this name the caller's stack on timeout.
      error.name = "TestingLibraryElementError";
      return error;
    },
  });
}
