import { describe, expect, it } from "vitest";
import { SlotQueue } from "../src/http/slot-queue.ts";

const LONG = 60_000;

describe("SlotQueue", () => {
  it("lets the line in one by one, first come first served", async () => {
    const queue = new SlotQueue({ slots: 1, maxWaiting: 5, waitMs: LONG });
    const first = await queue.acquire();
    const order: string[] = [];
    const second = queue.acquire().then((release) => {
      order.push("second");
      return release;
    });
    const third = queue.acquire().then((release) => {
      order.push("third");
      return release;
    });
    first?.();
    const releaseSecond = await second;
    expect(order).toEqual(["second"]);
    releaseSecond?.();
    expect(await third).not.toBeNull();
    expect(order).toEqual(["second", "third"]);
  });

  it("gives up on a wait that runs out, and keeps the place countable", async () => {
    const queue = new SlotQueue({ slots: 1, maxWaiting: 5, waitMs: 10 });
    const first = await queue.acquire();
    expect(await queue.acquire()).toBeNull();
    first?.();
    expect(await queue.acquire()).not.toBeNull();
    expect(await queue.acquire()).toBeNull();
  });

  it("turns away at once whoever finds the line full", async () => {
    const queue = new SlotQueue({ slots: 1, maxWaiting: 1, waitMs: LONG });
    const first = await queue.acquire();
    const waiting = queue.acquire();
    expect(await queue.acquire()).toBeNull();
    first?.();
    expect(await waiting).not.toBeNull();
  });

  it("skips a waiter that has gone", async () => {
    const queue = new SlotQueue({ slots: 1, maxWaiting: 5, waitMs: LONG });
    const first = await queue.acquire();
    const caller = new AbortController();
    const gone = queue.acquire(caller.signal);
    const next = queue.acquire();
    caller.abort();
    expect(await gone).toBeNull();
    first?.();
    expect(await next).not.toBeNull();
    expect(await queue.acquire(AbortSignal.abort())).toBeNull();
  });

  it("takes a place back once however often it is returned", async () => {
    const queue = new SlotQueue({ slots: 1, maxWaiting: 0, waitMs: LONG });
    const first = await queue.acquire();
    first?.();
    first?.();
    expect(await queue.acquire()).not.toBeNull();
    expect(await queue.acquire()).toBeNull();
  });
});
