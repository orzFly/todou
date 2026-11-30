import { cn } from "@orz/ui";
import { Timestamp } from "@orz/ui/components/timestamp";
import type { AgentContext, UserRef } from "@todou/shared";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";

/** Who wrote a hit and when, the way `harness:` reads it (T-815). */
export type Byline = {
  author: UserRef;
  context: AgentContext | null;
  at: string;
};

/**
 * Search sees across hidden comments while the timeline collapses them, so
 * the row says which kind of place the reader is about to land in (T-281).
 */
export function HiddenMark() {
  return (
    <span
      className="shrink-0 text-xs text-muted-foreground"
      data-testid="hit-hidden-badge"
    >
      hidden
    </span>
  );
}

export function BylineTime({ at }: { at: string }) {
  return (
    <Timestamp
      value={at}
      className="shrink-0 text-ui-sm whitespace-nowrap text-muted-foreground"
    />
  );
}

/**
 * A byline on a line of its own: who on the left, `hidden` and when on the
 * right. Short of room the badge gives way first and the name second, as in
 * a comment header (T-696); `hidden` and the time never do.
 */
export function StackedByline({
  byline,
  hidden = false,
  className,
  ...rest
}: {
  byline: Byline;
  hidden?: boolean;
} & React.ComponentProps<"span">) {
  return (
    <span
      {...rest}
      className={cn(
        "flex min-w-0 items-baseline justify-between gap-2",
        className,
      )}
    >
      <span className="flex min-w-0 items-baseline gap-2">
        <UserChip user={byline.author} link={false} />
        {/* Sized from nothing up to its own width, out of what the name
            leaves. A shrink factor, however large, still takes a fraction of
            a pixel from the name, and that is enough to ellipsise it while
            the badge has text to spare. */}
        <AgentContextBadge
          context={byline.context}
          interactive={false}
          className="max-w-max grow basis-0 self-center"
        />
      </span>
      <span className="flex shrink-0 items-baseline gap-2">
        {hidden && <HiddenMark />}
        <BylineTime at={byline.at} />
      </span>
    </span>
  );
}
