/**
 * One run at a time for each key, for an answer that costs a good part of a
 * second on the thread every request shares (T-1173).
 *
 * Whoever asks while a run is under way is not given that run's answer: it may
 * have read the database before the change that made them ask. They wait for it
 * to end and share the next run, however many of them there are.
 */
export class OneAtATime<T> {
  #runs = new Map<string, { running: Promise<T>; next?: Promise<T> }>();

  run(key: string, start: () => Promise<T>): Promise<T> {
    const under = this.#runs.get(key);
    if (under === undefined) return this.#start(key, start);
    const begin = () => this.#start(key, start);
    under.next ??= under.running.then(begin, begin);
    return under.next;
  }

  #start(key: string, start: () => Promise<T>): Promise<T> {
    const running = start();
    const run: { running: Promise<T>; next?: Promise<T> } = { running };
    this.#runs.set(key, run);
    const end = () => {
      // With a next run waiting the key stays taken until that one starts, or
      // a caller coming in between would start one beside it.
      if (run.next === undefined) this.#runs.delete(key);
    };
    running.then(end, end);
    return running;
  }
}
