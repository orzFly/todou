import { setImmediate as nextTurn } from "node:timers/promises";
import type { AppContext } from "../../bootstrap.ts";

type Read = {
  /** Starts it, unless another account's place in the line already has. */
  serve(): Promise<void>;
  lines: Set<number>;
};

/**
 * One heavy read at a time, accounts by turns (T-664, T-1226).
 *
 * On PGlite a read keeps the thread from its first statement to its last, and
 * whoever asks for fifty would have everybody else wait for all of them. Here
 * the thread is let go after each, and the next is somebody else's if anybody
 * else is waiting: a request waits for the one under way, and for one of each
 * account that asked before it.
 *
 * Reads given the same key that has not begun yet are one read. Each account
 * that asked keeps its own place for it, and the first to come up starts it,
 * so nobody waits behind the other requests of the account that asked first. One
 * that has begun is not shared with whoever asks now: it may have read the
 * database before the change that made them ask.
 */
export class Turns {
  /** Each account's reads, the account to be served next first. */
  #lines = new Map<number, Read[]>();
  #unbegun = new Map<string, { read: Read; answer: Promise<unknown> }>();
  #serving = false;

  take<T>(account: number, start: () => Promise<T>, key?: string): Promise<T> {
    const same = key === undefined ? undefined : this.#unbegun.get(key);
    if (same !== undefined) {
      if (!same.read.lines.has(account)) this.#queue(account, same.read);
      return same.answer as Promise<T>;
    }
    let answer: (value: T) => void = () => {};
    let fail: (cause: unknown) => void = () => {};
    const promise = new Promise<T>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
    let begun = false;
    const read: Read = {
      lines: new Set(),
      serve: async () => {
        if (begun) return;
        begun = true;
        if (key !== undefined) this.#unbegun.delete(key);
        try {
          answer(await start());
        } catch (cause) {
          fail(cause);
        }
        await nextTurn();
      },
    };
    if (key !== undefined) this.#unbegun.set(key, { read, answer: promise });
    this.#queue(account, read);
    if (!this.#serving) void this.#serve();
    return promise;
  }

  #queue(account: number, read: Read): void {
    read.lines.add(account);
    const line = this.#lines.get(account);
    if (line === undefined) this.#lines.set(account, [read]);
    else line.push(read);
  }

  async #serve(): Promise<void> {
    this.#serving = true;
    for (;;) {
      const [first] = this.#lines;
      if (first === undefined) break;
      const [account, line] = first;
      await line.shift()?.serve();
      // To the end of the row only now, so that whoever came during the read
      // is ahead of this account's next one.
      this.#lines.delete(account);
      if (line.length > 0) this.#lines.set(account, line);
    }
    this.#serving = false;
  }
}

const all = new WeakMap<AppContext, Turns>();

/** The one line of a server, for the charts and the calendars alike. */
export function turnsOf(ctx: AppContext): Turns {
  let turns = all.get(ctx);
  if (turns === undefined) {
    turns = new Turns();
    all.set(ctx, turns);
  }
  return turns;
}
