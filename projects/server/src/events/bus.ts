import type { ChangeEvent, MeEvent } from "@todou/shared";

/**
 * A change as services publish it. `written_on` is the card a write was made
 * on, where the change is about another one: a reference lands on the card it
 * names, and a reader who cannot read the card it was written on has no such
 * line on their timeline, so the stream does not announce it to them either
 * (T-1058). For delivery only: it never goes out on the wire.
 */
export type PublishedChange = ChangeEvent & {
  written_on?: { project_id: number; number: number };
};

export type Subscriber = (projectId: number, event: PublishedChange) => void;

export type MeSubscriber = (event: MeEvent) => void;

/**
 * In-process fan-out. Services publish AFTER their transaction commits so
 * subscribers always refetch committed data. Subscribers receive every
 * project's events and filter for themselves: a user-level stream's visible
 * set changes with membership, and the events that change it (member,
 * project) are published on the very project the subscriber may not be
 * following yet — a per-project fan-out could never deliver those (T-122).
 * Single-process by design for this slice; a pg NOTIFY implementation on a
 * single channel carrying the projectId can replace it behind the same
 * interface for multi-instance deployments.
 */
export class EventBus {
  #subscribers = new Set<Subscriber>();

  subscribe(fn: Subscriber): () => void {
    this.#subscribers.add(fn);
    return () => {
      this.#subscribers.delete(fn);
    };
  }

  publish(projectId: number, event: PublishedChange): void {
    for (const fn of this.#subscribers) {
      try {
        fn(projectId, event);
      } catch {
        // One broken subscriber must never break the others.
      }
    }
  }

  subscriberCount(): number {
    return this.#subscribers.size;
  }

  /**
   * Events addressed to one user (T-275). Routed by user id rather than
   * fanned out to everyone the way `publish` is: a read position and a
   * preference are the user's private state, and routing that has to hold
   * only because every subscriber remembers to check the id itself would
   * leak the first time one of them forgets.
   */
  #meSubscribers = new Map<number, Set<MeSubscriber>>();

  subscribeMe(userId: number, fn: MeSubscriber): () => void {
    let set = this.#meSubscribers.get(userId);
    if (set === undefined) {
      set = new Set();
      this.#meSubscribers.set(userId, set);
    }
    set.add(fn);
    return () => {
      const current = this.#meSubscribers.get(userId);
      if (current === undefined) return;
      current.delete(fn);
      if (current.size === 0) this.#meSubscribers.delete(userId);
    };
  }

  publishMe(userId: number, event: MeEvent): void {
    const set = this.#meSubscribers.get(userId);
    if (set === undefined) return;
    for (const fn of set) {
      try {
        fn(event);
      } catch {
        // One broken subscriber must never break the others.
      }
    }
  }

  /**
   * Whether anyone is listening for this user. Write paths ask first so the
   * fingerprint behind an `issue_read` event is only computed when some
   * connection will actually read it — the same rule `?inbox=1` follows.
   */
  hasMeSubscriber(userId: number): boolean {
    return this.#meSubscribers.has(userId);
  }

  /**
   * "Some credential of this user stopped working" (T-624): a token revoked,
   * a session destroyed, the account disabled. Carries nothing because the
   * receiver re-checks its own credential rather than trusting the signal —
   * revoking one token must not close streams opened with another. It only
   * cuts the wait to zero; streams re-check on every heartbeat anyway, which
   * is what covers expiry and writes made outside this process.
   */
  #credentialSubscribers = new Map<number, Set<() => void>>();

  subscribeCredentials(userId: number, fn: () => void): () => void {
    let set = this.#credentialSubscribers.get(userId);
    if (set === undefined) {
      set = new Set();
      this.#credentialSubscribers.set(userId, set);
    }
    set.add(fn);
    return () => {
      const current = this.#credentialSubscribers.get(userId);
      if (current === undefined) return;
      current.delete(fn);
      if (current.size === 0) this.#credentialSubscribers.delete(userId);
    };
  }

  publishCredentials(userId: number): void {
    for (const fn of this.#credentialSubscribers.get(userId) ?? []) {
      try {
        fn();
      } catch {
        // One broken subscriber must never break the others.
      }
    }
  }
}
