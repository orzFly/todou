import { useSyncExternalStore } from "react";

/**
 * Values that storage refused (private mode, a full quota): kept for as long
 * as the page stays open, so what the reader just chose stays chosen.
 */
const unsaved = new Map<string, string>();

/** `storage` reaches the other tabs only; this tab's writes ring these. */
const ownWrites = new Set<() => void>();

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  ownWrites.add(callback);
  return () => {
    window.removeEventListener("storage", callback);
    ownWrites.delete(callback);
  };
}

function read(key: string | null): string | null {
  if (key === null) return null;
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The string stored under `key` in this browser, following writes from this
 * tab and from the others. The raw string, so the snapshot is stable: a
 * caller that parses it does so in its own `useMemo`.
 */
export function useStoredString(key: string | null): string | null {
  return useSyncExternalStore(subscribe, () => read(key));
}

export function writeStoredString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
  }
  for (const callback of ownWrites) callback();
}
