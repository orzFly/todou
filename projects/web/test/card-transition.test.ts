import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  afterCapture,
  awaitingSettle,
  expectSettle,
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
