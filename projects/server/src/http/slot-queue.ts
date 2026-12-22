/** Gives the place back. Calling it again does nothing. */
export type Release = () => void;

/**
 * A fixed number of places and a line for them, first come first served.
 *
 * The line is bounded in length as well as in time: a waiter costs a socket
 * and a timer, and nothing says a caller is authenticated by the time it
 * stands in one.
 */
export class SlotQueue {
  private free: number;
  private readonly waiting = new Set<() => void>();
  private readonly maxWaiting: number;
  private readonly waitMs: number;

  constructor(options: { slots: number; maxWaiting: number; waitMs: number }) {
    this.free = options.slots;
    this.maxWaiting = options.maxWaiting;
    this.waitMs = options.waitMs;
  }

  /**
   * Null when no place came free in time, when the line is full, or when
   * `gone` aborted first — a caller that hung up must not be handed a place
   * nobody will give back.
   */
  acquire(gone?: AbortSignal): Promise<Release | null> {
    if (gone?.aborted) return Promise.resolve(null);
    if (this.free > 0) {
      this.free--;
      return Promise.resolve(this.place());
    }
    if (this.waiting.size >= this.maxWaiting) return Promise.resolve(null);
    return new Promise((resolve) => {
      const leave = (outcome: Release | null) => {
        clearTimeout(timer);
        gone?.removeEventListener("abort", giveUp);
        this.waiting.delete(enter);
        resolve(outcome);
      };
      const enter = () => leave(this.place());
      const giveUp = () => leave(null);
      const timer = setTimeout(giveUp, this.waitMs);
      gone?.addEventListener("abort", giveUp, { once: true });
      this.waiting.add(enter);
    });
  }

  private place(): Release {
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const [next] = this.waiting;
      if (next === undefined) this.free++;
      else next();
    };
  }
}
