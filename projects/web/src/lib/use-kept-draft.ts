import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { useEffect, useRef } from "react";
import { dropDraft, readDraft, writeDraft } from "@/lib/drafts.ts";

/** How long a change waits before it is written down. */
const PAUSE_MS = 500;

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Of each draft on the page, whether it has been changed since it opened. */
const onPage = new Set<() => boolean>();

/**
 * Whether the reader has written something here that the leave guard says
 * nothing of, as it is kept. A page that goes of itself, for want of a
 * session, still asks: it would go from under their hands.
 */
export function draftOnPage(): boolean {
  return [...onPage].some((changed) => changed());
}

/**
 * Keeps `value` under `key` as it changes (T-800): a moment after the last
 * change, at once when the page or the box goes away, and not at all once it is
 * null, which is an empty box.
 *
 * What is kept is waiting on the next visit, so leaving does not ask about it
 * (T-1176). It asks where this browser has not got it: no key to keep it
 * under, a storage that is full or refuses, or another tab that has written
 * over it since. That is read back as the leave guard asks, once what was
 * still to be written has been.
 *
 * `live` is the value as it stands, where the box can be ahead of the render.
 */
export function useKeptDraft<T>(
  key: string | null,
  value: T | null,
  live: () => T | null = () => value,
): {
  /** Forgets the draft: it has been sent. */
  drop: () => void;
} {
  const waiting = useRef<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** What it opened with, or was sent as: nothing of the reader's to lose. */
  const settled = useRef(value);
  /**
   * What is this box's under the key it has now: what it opened with, then what
   * it last wrote. Another tab on the card has the same key, and what it has
   * written there since is not this one's to forget.
   */
  const own = useRef<{ key: string | null; value: T | null }>(undefined);

  const write = (at: string, now: T) => {
    waiting.current = null;
    writeDraft(at, now);
    own.current = { key: at, value: now };
  };
  const forget = (at: string) => {
    if (own.current?.key === at && same(readDraft(at), own.current.value))
      dropDraft(at);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `write` and `forget` go by refs.
  useEffect(() => {
    if (own.current?.key !== key) {
      // Nothing the box could open with is no draft.
      if (own.current === undefined && key !== null && value === null)
        dropDraft(key);
      own.current = { key, value };
    }
    if (key === null) return;
    waiting.current = value;
    if (value === null) {
      settled.current = null;
      forget(key);
      return;
    }
    timer.current = setTimeout(() => write(key, value), PAUSE_MS);
    return () => clearTimeout(timer.current);
  }, [key, value]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `write` goes by refs.
  useEffect(() => {
    if (key === null) return;
    const flush = () => {
      if (waiting.current !== null) write(key, waiting.current);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [key]);

  const changed = (now: T | null): now is T =>
    now !== null && !same(now, settled.current);

  const kept = (now: T) => {
    if (key === null) return false;
    if (waiting.current !== null || !same(now, value)) write(key, now);
    return same(readDraft(key), now);
  };

  useDirtySource(() => {
    const now = live();
    return changed(now) && !kept(now);
  });

  const current = useRef<() => boolean>(() => false);
  current.current = () => changed(live());
  useEffect(() => {
    const ask = () => current.current();
    onPage.add(ask);
    return () => {
      onPage.delete(ask);
    };
  }, []);

  return {
    drop: () => {
      clearTimeout(timer.current);
      waiting.current = null;
      settled.current = live();
      if (key !== null) forget(key);
    },
  };
}
