import { hashKey } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";

/**
 * What the answer to a save does to the box the save was made from (T-1126).
 * The box takes typing until the answer is here, so the answer closes or
 * empties it only while it still holds what was sent; otherwise the box stays,
 * and what is in it is an edit not saved yet.
 *
 * `read` is what a save would send now, null while the box is closed. The
 * returned function takes what was sent and says whether the box was closed.
 * It reads today's box from a ref: of two saves under way, only the last one's
 * callbacks follow the component's renders (T-1123).
 */
export function useAnsweredSave<T>(
  read: () => T | null,
  close: () => void,
): (sent: T) => boolean {
  const box = useRef({ read, close });
  box.current = { read, close };
  // An answer outlives the box it is for, and what `close` would then close is
  // whatever has been opened in its place.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  return useCallback((sent: T) => {
    const held = gone.current ? null : box.current.read();
    if (held === null || hashKey([held]) !== hashKey([sent])) return false;
    box.current.close();
    return true;
  }, []);
}
