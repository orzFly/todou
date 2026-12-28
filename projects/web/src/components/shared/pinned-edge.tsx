import { clsx } from "clsx";
import type { RefObject } from "react";

/**
 * The page fading out under a layer that is pinned over it (T-1198), where it
 * was cut through its letters. Put it last in the pinned box, which it hangs
 * from; whoever pins the box says how much of the fade is drawn, by its
 * opacity, as nothing is to fade before something has gone under.
 */
export function PinnedEdge({
  edgeRef,
  padded = false,
  className,
}: {
  edgeRef?: RefObject<HTMLDivElement | null>;
  /** The box ends where something is drawn: a little of its ground follows. */
  padded?: boolean;
  className?: string;
}) {
  return (
    <div
      ref={edgeRef}
      aria-hidden
      data-pinned-edge=""
      className={clsx(
        "todou-pinned-edge pointer-events-none absolute inset-x-0 top-full",
        padded && "todou-pinned-edge--padded",
        className,
      )}
    />
  );
}
