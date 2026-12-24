import { Button } from "@orz/ui/components/button";
import { clsx } from "clsx";
import { CheckCheckIcon } from "lucide-react";
import { useMarkAllReadAction } from "@/api/reads.ts";

/**
 * "Mark all read" (T-100). One action for both scopes of `PUT /me/read`:
 * with a `slug` it sweeps that project, without one every project the
 * caller can read.
 *
 * Never disabled on an empty scope — the list page only knows about the rows
 * it has loaded, so "is there anything unread here?" is not a question the
 * client can answer, and a control that comes and goes is worse than one that
 * occasionally does nothing. Sweeping twice is harmless: positions only move
 * forward.
 *
 * Split from the button so a toolbar can draw it as one of its own commands
 * (T-797).
 */
export function useMarkAllRead(slug?: string, scopeName?: string) {
  const { mutate, isPending } = useMarkAllReadAction();
  const scope = scopeName ?? (slug === undefined ? "everything" : slug);
  return {
    /** The accessible name, which says what the sweep covers. */
    label: `Mark ${scope} as read`,
    pending: isPending,
    markAllRead: () => mutate({ slug, scope }),
  };
}

export function MarkAllReadButton({
  slug,
  scopeName,
  compact = false,
  className,
  onMark,
}: {
  /** Omitted = every project I can read (the inbox's own scope). */
  slug?: string;
  /** What the sweep covers, for the accessible name. */
  scopeName?: string;
  /** Icon only — for tight spots like the inbox group headers. */
  compact?: boolean;
  className?: string;
  /** Called on the click, before the sweep is sent. */
  onMark?: () => void;
}) {
  const { label, pending, markAllRead } = useMarkAllRead(slug, scopeName);

  return (
    <Button
      variant="ghost"
      size={compact ? "icon-sm" : "sm"}
      className={clsx(
        "text-muted-foreground hover:text-foreground aria-expanded:text-foreground",
        className,
      )}
      disabled={pending}
      title={label}
      aria-label={label}
      onClick={() => {
        onMark?.();
        markAllRead();
      }}
    >
      <CheckCheckIcon />
      {!compact && <span>Mark all read</span>}
    </Button>
  );
}
