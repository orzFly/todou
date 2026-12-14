import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";
import { renderWithProviders } from "./render.tsx";

/**
 * Warming a card's editor and markdown while a collection is idle (T-982).
 */

const editor = vi.hoisted(() => ({ mounted: 0, unmounted: 0 }));
vi.mock(
  "../src/components/shared/markdown-editor.tsx",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/components/shared/markdown-editor.tsx")
      >();
    const { useEffect } = await import("react");
    return {
      ...actual,
      MarkdownEditor: (props: Parameters<typeof actual.MarkdownEditor>[0]) => {
        useEffect(() => {
          editor.mounted++;
          return () => {
            editor.unmounted++;
          };
        }, []);
        return <actual.MarkdownEditor {...props} />;
      },
    };
  },
);

// What the list draws in its place: the rows on screen as it is mounted, once
// per mount. The warm-up itself is tested through `vi.importActual` below.
const warmUps = vi.hoisted(() => ({ rowsAtMount: [] as number[] }));
vi.mock("../src/components/card-warm-up.tsx", async () => {
  const { useEffect } = await import("react");
  return {
    CardWarmUp: () => {
      useEffect(() => {
        warmUps.rowsAtMount.push(
          document.querySelectorAll("[data-return-id]").length,
        );
      }, []);
      return null;
    },
  };
});

const idle: IdleRequestCallback[] = [];
beforeEach(() => {
  idle.length = 0;
  editor.mounted = 0;
  editor.unmounted = 0;
  warmUps.rowsAtMount = [];
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  vi.stubGlobal("cancelIdleCallback", () => {});
});
afterEach(() => {
  // Unmounted while the idle callbacks are still stubbed: happy-dom has none
  // of its own to cancel with.
  cleanup();
  vi.unstubAllGlobals();
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 1024 });
});

/** Every idle callback asked for so far. */
const runIdle = () =>
  act(() => {
    for (const run of idle.splice(0)) {
      run({ didTimeout: false, timeRemaining: () => 0 });
    }
  });

/** A fresh module each time, so its once-per-tab flag starts unset. */
async function freshWarmUp() {
  vi.resetModules();
  const actual = await vi.importActual<
    typeof import("../src/components/card-warm-up.tsx")
  >("../src/components/card-warm-up.tsx");
  return actual.CardWarmUp;
}

describe("warming a card's editor and markdown while a collection is idle (T-982)", () => {
  it("builds the editor off the document at the first idle moment, and takes it down at the next", async () => {
    const CardWarmUp = await freshWarmUp();
    renderWithProviders(<CardWarmUp />);
    await waitFor(() => expect(idle).toHaveLength(1));
    expect(editor.mounted).toBe(0);

    await runIdle();
    await waitFor(() => expect(editor.mounted).toBe(1));
    expect(document.querySelector(".cm-editor")).toBeNull();
    expect(screen.queryByText(/a quote/)).toBeNull();
    expect(editor.unmounted).toBe(0);

    // orz's editor asks for one of its own beside the warm-up's.
    await runIdle();
    await waitFor(() => expect(editor.unmounted).toBe(1));
    expect(editor.mounted).toBe(1);
  });

  it("does it once per tab, however many collections draw it", async () => {
    const CardWarmUp = await freshWarmUp();
    const first = renderWithProviders(<CardWarmUp />);
    await waitFor(() => expect(idle).toHaveLength(1));
    await runIdle();
    await waitFor(() => expect(editor.mounted).toBe(1));
    await runIdle();
    await waitFor(() => expect(editor.unmounted).toBe(1));
    first.unmount();

    renderWithProviders(<CardWarmUp />);
    // Long enough for the effect that would ask for an idle moment.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(idle).toHaveLength(0);
    expect(editor.mounted).toBe(1);
  });

  it("is drawn by the list once its rows are up, and not before", async () => {
    mountPane(["/projects/alpha"], 1800);
    // The rows' read held back, so the list stands past its counts with its
    // body still a skeleton.
    const served = globalThis.fetch;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://test");
      if (pathname.endsWith("/issues")) await held;
      return served(input);
    });

    await screen.findByRole("toolbar", { name: "Issues" });
    expect(document.querySelectorAll("[data-return-id]")).toHaveLength(0);
    expect(warmUps.rowsAtMount).toEqual([]);

    release();
    await screen.findByRole("link", { name: /water the potatoes/ });
    await waitFor(() => expect(warmUps.rowsAtMount).toEqual([3]));
  });
});
