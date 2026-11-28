import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
import { vi } from "vitest";

/**
 * Answers `(pointer: fine)` as a mouse or a finger would; every other query
 * still goes to happy-dom, which answers this one `true` on its own. Undo
 * with `vi.unstubAllGlobals()`.
 *
 * The list and the board offer a selection to a mouse only (T-797), so a
 * case about selecting says which it has rather than lean on that default.
 */
export function stubPointer(kind: "fine" | "coarse") {
  const real = window.matchMedia.bind(window);
  vi.stubGlobal("matchMedia", (query: string) =>
    query === POINTER_FINE
      ? {
          matches: kind === "fine",
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        }
      : real(query),
  );
}
