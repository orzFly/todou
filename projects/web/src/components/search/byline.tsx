import { Timestamp } from "@orz/ui/components/timestamp";
import type { AgentContext, UserRef } from "@todou/shared";
import { clsx } from "clsx";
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
      className="todou-byline-hidden shrink-0"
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
      className="todou-byline-time shrink-0 whitespace-nowrap"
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
      className={clsx(
        "todou-byline flex min-w-0 items-baseline justify-between",
        className,
      )}
    >
      <span className="todou-byline-who flex min-w-0 items-baseline">
        <UserChip user={byline.author} link={false} />
        {/* Sized from nothing up to its own width, out of what the name
            leaves. A shrink factor, however large, still takes a fraction of
            a pixel from the name, and that is enough to ellipsise it while
            the badge has text to spare.

            The model either keeps its first character and the `…` or goes
            altogether, leaving the harness icon (T-869). An ellipsis never
            replaces a line's first character — the browser clips it instead —
            so a model squeezed below that read as a different model: `✳ c`.
            Under 2em, room for the widest first letter and the `…`, the text
            wraps to a second line inside the badge, which its fixed height
            and `overflow-hidden` keep out of sight. The icon's margins make
            its line the chip's height (`--orz-spacing-chip` less the 1px border
            above and below), so it stays centred once it is alone. */}
        <AgentContextBadge
          context={byline.context}
          interactive={false}
          className="max-w-max grow basis-0 flex-wrap self-center [&>span]:grow [&>span]:basis-[2em] [&>svg]:my-[calc((var(--orz-spacing-chip)-0.75rem)/2-1px)]"
        />
      </span>
      <span className="todou-byline-when flex shrink-0 items-baseline">
        {hidden && <HiddenMark />}
        <BylineTime at={byline.at} />
      </span>
    </span>
  );
}
