import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@orz/ui/components/popover";
import { Timestamp } from "@orz/ui/components/timestamp";
import type { Watcher } from "@todou/shared";
import { clsx } from "clsx";
import { Slot } from "radix-ui";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import {
  CLOSE_DELAY_MS,
  OPEN_DELAY_MS,
} from "@/components/shared/hover-preview.ts";
import { UserChip } from "@/components/shared/user-chip.tsx";

/** What one session holds open, in the words of the command that opened it. */
export function watchingWhat(watcher: Watcher): string {
  if (watcher.kind === "spec_wait") return "spec wait";
  if (watcher.kind === "question_wait") return "question wait";
  if (watcher.kind === "marked") return "marked";
  if (watcher.scope === "all_projects") return "all projects";
  if (watcher.scope === "project") return "whole project";
  return "this card";
}

/** How long a mark has left; a mark past its expiry is about to drop, not overdue. */
export function compactRemaining(
  iso: string,
  now: number = Date.now(),
): string {
  const seconds = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

/** One row per session, oldest first. */
export function WatcherDetail({
  heading,
  watchers,
}: {
  heading: ReactNode;
  watchers: readonly Watcher[];
}) {
  const rows = [...watchers].sort(
    (a, b) => Date.parse(a.since) - Date.parse(b.since),
  );
  return (
    <div className="todou-watcher-detail">
      <p className="todou-watcher-detail-heading">{heading}</p>
      <ul className="todou-watcher-detail-list">
        {rows.map((watcher) => (
          <li
            key={`${watcher.user.id}/${watcher.agent_context.session_id ?? watcher.since}/${watcher.kind}/${watcher.scope}`}
            className="todou-watcher-detail-row flex min-w-0 items-center"
          >
            <UserChip user={watcher.user} />
            <AgentContextBadge context={watcher.agent_context} />
            <span className="todou-watcher-detail-scope ms-auto shrink-0 whitespace-nowrap">
              {watchingWhat(watcher)} ·{" "}
              {watcher.expires_at === undefined ? (
                <Timestamp value={watcher.since} format="relative" />
              ) : (
                `${compactRemaining(watcher.expires_at)} left`
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A real button that opens the session list: on hover with the preview
 * delay where a pointer can hover, on a tap everywhere. The toggle is done
 * here rather than by Radix because the projects home puts this inside a
 * card that is a link, where the click has to be kept from navigating, and
 * a prevented click is one Radix ignores.
 */
export function WatcherPopover({
  heading,
  watchers,
  label,
  container,
  asChild = false,
  className,
  children,
  ...props
}: {
  heading: ReactNode;
  watchers: readonly Watcher[];
  /** Absent when the content already reads as the label. */
  label?: string;
  /** Where the list is portalled; `<body>` when absent. */
  container?: HTMLElement | null;
  /** The child is the trigger, such as a toolbar's own button. */
  asChild?: boolean;
  children: ReactNode;
} & Omit<ComponentProps<"button">, "children">) {
  const [open, setOpen] = useState(false);
  // A list the pointer merely passed over must leave focus where it was: the
  // comment box's line sits under the cursor of someone typing (T-580).
  const hovered = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const later = (next: boolean, ms: number) => {
    clear();
    timer.current = setTimeout(() => setOpen(next), ms);
  };
  const hoverOnly =
    (handler: () => void) => (event: { pointerType: string }) => {
      if (event.pointerType === "mouse") handler();
    };
  if (watchers.length === 0) return null;
  const Trigger = asChild ? Slot.Root : "button";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Trigger
          type="button"
          aria-label={label}
          className={clsx(
            // A child of its own brings its own look; these would fight it.
            !asChild && "todou-watcher-detail-trigger inline-flex items-center",
            className,
          )}
          onPointerEnter={hoverOnly(() => {
            if (!open) hovered.current = true;
            later(true, OPEN_DELAY_MS);
          })}
          onPointerLeave={hoverOnly(() => later(false, CLOSE_DELAY_MS))}
          onClick={(event: MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            clear();
            hovered.current = false;
            setOpen((was) => !was);
          }}
          {...props}
        >
          {children}
        </Trigger>
      </PopoverTrigger>
      <PopoverContent
        container={container}
        onOpenAutoFocus={(event) => {
          if (hovered.current) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (hovered.current) event.preventDefault();
        }}
        className="w-auto max-w-[min(26rem,calc(100vw-1rem))] min-w-64"
        onPointerEnter={hoverOnly(clear)}
        onPointerLeave={hoverOnly(() => later(false, CLOSE_DELAY_MS))}
        // Board cards are draggable, and portal events still bubble through
        // the React tree.
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <WatcherDetail heading={heading} watchers={watchers} />
      </PopoverContent>
    </Popover>
  );
}
