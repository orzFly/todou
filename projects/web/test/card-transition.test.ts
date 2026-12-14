import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  afterCapture,
  awaitingSettle,
  type CommitHost,
  expectSettle,
  holdCommits,
  markCaptured,
  reportSettled,
  SETTLE_LIMIT_MS,
  settled,
  useReportSettled,
} from "@/lib/card-transition.ts";

/** Whether `promise` has ended once the microtasks queued so far have run. */
async function ended(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  return done;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  // Ends whatever a case left registered, so the next starts with none.
  expectSettle("card");
  await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS);
  vi.useRealTimers();
});

describe("waiting for the page a card transition switches to (T-962)", () => {
  it("ends at once when nothing is registered", async () => {
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS);
    expect(await ended(settled())).toBe(true);
    expect(await ended(afterCapture())).toBe(true);
  });

  it("ends when the registered kind reports", async () => {
    expectSettle("card");
    const wait = settled();
    expect(await ended(wait)).toBe(false);
    reportSettled("card");
    expect(await ended(wait)).toBe(true);
  });

  it("does not end on a report of the other kind", async () => {
    expectSettle("collection");
    const wait = settled();
    reportSettled("card");
    expect(await ended(wait)).toBe(false);
    reportSettled("collection");
    expect(await ended(wait)).toBe(true);
  });

  it("ends at the limit when nothing reports", async () => {
    expectSettle("card");
    const wait = settled();
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1);
    expect(await ended(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await ended(wait)).toBe(true);
  });

  it("ends the earlier wait when a new one is registered", async () => {
    expectSettle("card");
    const first = settled();
    expectSettle("collection");
    expect(await ended(first)).toBe(true);
    const second = settled();
    expect(await ended(second)).toBe(false);
    reportSettled("collection");
    expect(await ended(second)).toBe(true);
  });

  it("forgets the registration once it has ended", async () => {
    expectSettle("card");
    reportSettled("card");
    await vi.advanceTimersByTimeAsync(0);
    // Nothing is registered any more: a later wait does not stand.
    expect(await ended(settled())).toBe(true);
    // And a late report finds nothing to end.
    reportSettled("card");
    expect(await ended(settled())).toBe(true);
  });
});

describe("holding other commits until the old screen is captured (T-962)", () => {
  it("ends when the update is called", async () => {
    expectSettle("collection");
    const wait = afterCapture();
    expect(await ended(wait)).toBe(false);
    markCaptured();
    expect(await ended(wait)).toBe(true);
    expect(await ended(afterCapture())).toBe(true);
  });

  it("ends at the limit when the update is never called", async () => {
    expectSettle("collection");
    const wait = afterCapture();
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1);
    expect(await ended(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await ended(wait)).toBe(true);
  });

  it("is separate from the settle wait", async () => {
    expectSettle("card");
    markCaptured();
    expect(await ended(afterCapture())).toBe(true);
    expect(await ended(settled())).toBe(false);
  });
});

describe("awaitingSettle (T-962)", () => {
  it("holds from the registration until it ends", async () => {
    expect(awaitingSettle()).toBe(false);
    expectSettle("collection");
    expect(awaitingSettle()).toBe(true);
    reportSettled("collection");
    expect(awaitingSettle()).toBe(false);
    expectSettle("card");
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS);
    expect(awaitingSettle()).toBe(false);
  });
});

describe("useReportSettled (T-962)", () => {
  it("reports the first call of a mount, and none after it", async () => {
    const { result, unmount } = renderHook(() => useReportSettled("card"));
    result.current();
    expectSettle("card");
    const wait = settled();
    // A second report from the same mount is not this move's page.
    result.current();
    expect(await ended(wait)).toBe(false);
    unmount();
    const again = renderHook(() => useReportSettled("card"));
    again.result.current();
    expect(await ended(wait)).toBe(true);
  });
});

/**
 * A router whose `startViewTransition` plays a transition the way the real one
 * does: its types function registers `kind` (`expectSettle`) with the reads
 * the move sent (`ready`), and the browser calls the update later, once the
 * old screen is captured — here, when the case calls `capture()`. With no
 * `kind` no transition plays, and the update is called at once.
 */
function fakeRouter(kind?: "card" | "collection", ready?: Promise<unknown>) {
  let captured: (() => void) | null = null;
  const host: CommitHost = {
    _scroll: { next: true },
    startViewTransition: (update) => {
      if (kind === undefined) return update();
      expectSettle(kind, ready);
      return new Promise<void>((resolve) => {
        captured = () => void update().then(resolve);
      });
    },
  };
  holdCommits(host);
  return {
    host,
    capture: () => {
      captured?.();
      captured = null;
    },
  };
}

describe("holdCommits (T-962)", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  it("holds a card's new screen until the card reports", async () => {
    const { host, capture } = fakeRouter("card");
    const update = vi.fn(async () => {});
    const done = host.startViewTransition(update) as Promise<void>;
    await vi.advanceTimersByTimeAsync(0);
    capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
    expect(await ended(done)).toBe(false);
    reportSettled("card");
    expect(await ended(done)).toBe(true);
  });

  it("renders an opened card only once the reads its move sent are in (T-971)", async () => {
    let read!: () => void;
    const ready = new Promise<void>((resolve) => {
      read = resolve;
    });
    const { host, capture } = fakeRouter("card", ready);
    const update = vi.fn(async () => {});
    void host.startViewTransition(update);
    await vi.advanceTimersByTimeAsync(0);
    capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(update).not.toHaveBeenCalled();
    read();
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("renders the card at the limit when its reads never come back (T-971)", async () => {
    const { host, capture } = fakeRouter("card", new Promise(() => {}));
    const update = vi.fn(async () => {});
    void host.startViewTransition(update);
    await vi.advanceTimersByTimeAsync(0);
    capture();
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1);
    expect(update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("renders the card at once when a read fails, and the transition does not throw (T-971)", async () => {
    const { host, capture } = fakeRouter(
      "card",
      Promise.reject(new Error("read failed")),
    );
    const update = vi.fn(async () => {});
    const done = host.startViewTransition(update) as Promise<void>;
    let failed: unknown = null;
    done.catch((error: unknown) => {
      failed = error;
    });
    await vi.advanceTimersByTimeAsync(0);
    capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
    reportSettled("card");
    expect(await ended(done)).toBe(true);
    expect(failed).toBeNull();
  });

  it("renders the card at once when the next move starts before its reads are in (T-971)", async () => {
    const { host, capture } = fakeRouter("card", new Promise(() => {}));
    const update = vi.fn(async () => {});
    void host.startViewTransition(update);
    await vi.advanceTimersByTimeAsync(0);
    capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(update).not.toHaveBeenCalled();
    expectSettle("collection");
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("commits another navigation only once the old screen is captured", async () => {
    const { host, capture } = fakeRouter("collection");
    void host.startViewTransition(async () => {});
    await vi.advanceTimersByTimeAsync(0);
    const other = vi.fn(async () => {});
    void fakeRouter().host.startViewTransition(other);
    await vi.advanceTimersByTimeAsync(0);
    expect(other).not.toHaveBeenCalled();
    capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it("puts the window at the top before a card renders, in place of the router", async () => {
    const order: string[] = [];
    vi.spyOn(window, "scrollTo").mockImplementation(() => {
      order.push("top");
    });
    const { host, capture } = fakeRouter("card");
    void host.startViewTransition(async () => {
      order.push("render");
    });
    await vi.advanceTimersByTimeAsync(0);
    capture();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["top", "render"]);
    // The router's own top, after the render, would undo the card's landing.
    expect(host._scroll.next).toBe(false);
  });

  it("leaves the window to the router where the address has a hash, and on closing", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    for (const [kind, hash] of [
      ["card", "#unanswered-questions"],
      ["collection", ""],
    ] as const) {
      window.history.replaceState(null, "", `/${hash}`);
      const { host, capture } = fakeRouter(kind);
      void host.startViewTransition(async () => {});
      await vi.advanceTimersByTimeAsync(0);
      capture();
      await vi.advanceTimersByTimeAsync(0);
      expect(scrollTo).not.toHaveBeenCalled();
      expect(host._scroll.next).toBe(true);
    }
  });

  it("does nothing of its own where no transition plays", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const { host } = fakeRouter();
    const update = vi.fn(async () => {});
    expect(await ended(host.startViewTransition(update) as Promise<void>)).toBe(
      true,
    );
    expect(update).toHaveBeenCalledTimes(1);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(host._scroll.next).toBe(true);
  });
});
