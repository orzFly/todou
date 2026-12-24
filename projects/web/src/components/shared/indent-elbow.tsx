import { clsx } from "clsx";

/**
 * The bent line that hangs a row under the one above it: an agent under its
 * owner, on Members and in Administration → Users.
 */
export function IndentElbow({ className }: { className?: string }) {
  return (
    <span
      className={clsx(
        "todou-indent-elbow w-3 shrink-0 -translate-y-1",
        className,
      )}
      aria-hidden
    />
  );
}
