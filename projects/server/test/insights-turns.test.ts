import { describe, expect, it } from "vitest";
import { Turns } from "../src/services/insights-store/turns.ts";

const nextTurn = () => new Promise((done) => setImmediate(done));

/** Reads a test ends by hand, in the order they were begun. */
function reads() {
  const began: string[] = [];
  const ends = new Map<string, (fail?: Error) => void>();
  let under = 0;
  let most = 0;
  const read = (name: string) => () =>
    new Promise<string>((resolve, reject) => {
      began.push(name);
      most = Math.max(most, ++under);
      ends.set(name, (fail) => {
        under--;
        if (fail) reject(fail);
        else resolve(name);
      });
    });
  /** Once it has begun, which others being let in between two puts off. */
  const end = async (name: string, fail?: Error) => {
    for (let i = 0; !ends.has(name); i++) {
      if (i > 1000) throw new Error(`${name} was never begun`);
      await nextTurn();
    }
    ends.get(name)?.(fail);
  };
  return { began, read, end, most: () => most };
}

const ALICE = 1;
const BOB = 2;
const CAROL = 3;

describe("insights are read by turns (T-1226)", () => {
  it("serves another account second, however many the first asked for", async () => {
    const turns = new Turns();
    const { began, read, end, most } = reads();
    const all = [1, 2, 3, 4].map((n) => turns.take(ALICE, read(`alice ${n}`)));
    await nextTurn();
    expect(began).toEqual(["alice 1"]);
    all.push(turns.take(BOB, read("bob 1")), turns.take(BOB, read("bob 2")));
    all.push(turns.take(CAROL, read("carol 1")));
    const order = [
      "alice 1",
      "bob 1",
      "carol 1",
      "alice 2",
      "bob 2",
      "alice 3",
      "alice 4",
    ];
    for (const name of order) await end(name);
    expect(began).toEqual(order);
    expect(most()).toBe(1);
    expect(await Promise.all(all)).toHaveLength(7);
  });

  it("lets the thread go between two, long enough for a whole request", async () => {
    const turns = new Turns();
    const seen: string[] = [];
    // A request asks the database several things, one after the other.
    void (async () => {
      for (let step = 0; step < 8; step++) {
        await nextTurn();
      }
      seen.push("somebody's request");
    })();
    const quick = (name: string) => async () => {
      seen.push(name);
    };
    await Promise.all([
      turns.take(ALICE, quick("first")),
      turns.take(ALICE, quick("second")),
    ]);
    expect(seen).toEqual(["first", "somebody's request", "second"]);
  });

  it("answers those who ask for one thing with one read, unless it has begun", async () => {
    const turns = new Turns();
    const { began, read, end } = reads();
    const first = turns.take(ALICE, read("a"), "key");
    const waiting = [
      turns.take(ALICE, read("b"), "key"),
      turns.take(BOB, read("c"), "key"),
      turns.take(CAROL, read("d"), "key"),
    ];
    await end("a");
    expect(await first).toBe("a");
    await end("b");
    expect(await Promise.all(waiting)).toEqual(["b", "b", "b"]);
    expect(began).toEqual(["a", "b"]);
    // And nothing is left behind of it.
    const again = turns.take(BOB, read("e"), "key");
    await end("e");
    expect(await again).toBe("e");
  });

  it("does not leave whoever shares a read behind the queue of who asked first", async () => {
    const turns = new Turns();
    const { began, read, end } = reads();
    const all = [1, 2, 3].map((n) => turns.take(ALICE, read(`alice ${n}`)));
    const shared = turns.take(ALICE, read("shared"), "key");
    const bob = turns.take(BOB, read("never begun"), "key");
    await end("alice 1");
    await end("shared");
    expect(await bob).toBe("shared");
    expect(await shared).toBe("shared");
    await end("alice 2");
    await end("alice 3");
    await Promise.all(all);
    expect(began).toEqual(["alice 1", "shared", "alice 2", "alice 3"]);
  });

  it("goes on after a read that failed, and fails nobody else", async () => {
    const turns = new Turns();
    const { read, end } = reads();
    const first = turns.take(ALICE, read("first"));
    const second = turns.take(BOB, read("second"));
    const thrown = turns.take(ALICE, () => {
      throw new Error("at once");
    });
    const failed = expect(first).rejects.toThrow("no");
    const threw = expect(thrown).rejects.toThrow("at once");
    await end("first", new Error("no"));
    await end("second");
    expect(await second).toBe("second");
    await Promise.all([failed, threw]);
    const later = turns.take(ALICE, read("later"));
    await end("later");
    expect(await later).toBe("later");
  });
});
