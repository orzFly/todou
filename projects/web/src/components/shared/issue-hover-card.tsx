import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@orz/ui/components/hover-card";
import {
  DelayedSkeleton,
  DelayedSkeletonProvider,
  Skeleton,
} from "@orz/ui/components/skeleton";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useQuery } from "@tanstack/react-query";
import type { IssueListItem } from "@todou/shared";
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { issueQuery } from "@/api/issues.ts";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import { STATUS_ASIDE, StatusPill } from "@/components/issue/status-pill.tsx";
import {
  CLOSE_DELAY_MS,
  HoverDepth,
  OPEN_DELAY_MS,
} from "@/components/shared/hover-preview.ts";
import { IssueTitle, untitledLine } from "@/components/shared/issue-title.tsx";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { WholeParagraphsBlock } from "@/components/shared/whole-paragraphs.tsx";
import { useIssueImages } from "@/lib/external-content.ts";

/**
 * What a card is, for a reader who has not opened it: everything
 * `issueRefQuery` already holds, plus the body.
 *
 * Only the body costs anything. The metadata arrived with the reference that
 * drew the link — `IssueListItem` is the whole card minus its body — so the
 * card is complete the moment it opens and only the body block waits.
 */
export function IssueHoverCard({
  slug,
  number,
  spelled,
  item,
  children,
}: {
  /** Where the card is now, which is where its body is read from. */
  slug: string;
  number: number;
  /** The ref as the link spells it, qualified across projects. */
  spelled: string;
  /**
   * Undefined while the batched lookup is still out. There is then no card to
   * draw, so none is mounted — but the trigger is, which is what keeps the
   * anchor a stable DOM node (see IssueLink). A pointer resting through the
   * wait gets the card when it lands.
   */
  item: IssueListItem | undefined;
  /** The link the reader hovers. */
  children: ReactNode;
}) {
  return (
    <HoverCard openDelay={OPEN_DELAY_MS} closeDelay={CLOSE_DELAY_MS}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      {item !== undefined && (
        <HoverCardContent>
          <HoverDepth.Provider value={1}>
            {/* On one baseline, not centred: the author's chip is taller than
              the text around it, and centring put the ref and the status a
              pixel above the rest of the line. */}
            <div className="todou-hover-card-head todou-hover-card-head--kind-issue mb-2 flex items-baseline">
              <span className={STATUS_ASIDE}>
                <StatusPill status={item.status} />
              </span>
              <span className="todou-hover-card-ref shrink-0">{spelled}</span>
              {/* Flex, not one truncating line of text: in a line the chip's
                `max-w-full` is the whole line's width, so a long name pushed
                the chip and the date out past the clip, and the clip also cut
                the agent badge that hangs below the avatar. Here the chip is
                the part that narrows, ellipsising the name itself. `gap`
                draws the spaces; the ones in the text are for whatever reads
                it without the layout. */}
              <span className="todou-hover-card-byline flex min-w-0 items-baseline whitespace-nowrap">
                opened by{" "}
                <UserChip
                  user={item.author}
                  nameClassName="todou-hover-card-name"
                />{" "}
                · <Timestamp value={item.created_at} />
              </span>
            </div>
            {/* In full: the link's own title may have been cut to the chip's
              width cap, or dropped as a repeat. */}
            <p
              className={clsx(
                "todou-hover-card-title mb-2",
                untitledLine(item),
              )}
            >
              <IssueTitle item={item} />
            </p>
            {item.labels.length > 0 && (
              <div className="todou-hover-card-labels mb-2 flex flex-wrap items-center">
                <LabelChips labels={item.labels} />
              </div>
            )}
            {item.assignees.length > 0 && (
              <div className="todou-hover-card-assignees mb-2 flex flex-wrap items-center">
                {item.assignees.map((user) => (
                  <UserChip key={user.id} user={user} />
                ))}
              </div>
            )}
            {/* Not the page's wait: see the shell's provider (T-877). */}
            <DelayedSkeletonProvider>
              <IssueBody slug={slug} number={number} />
            </DelayedSkeletonProvider>
          </HoverDepth.Provider>
        </HoverCardContent>
      )}
    </HoverCard>
  );
}

/**
 * Its own component so that the query mounts with the card rather than with
 * the link. `HoverCardContent` renders nothing until the card opens (no
 * `forceMount`), so a hook called out here would put this request behind
 * every reference on the page instead of behind the few a reader stops on.
 */
function IssueBody({ slug, number }: { slug: string; number: number }) {
  // Share the detail cache so saved bodies reach previews and hovering warms
  // the detail page. This observer's freshness window avoids repeat reads
  // on quick rehovers without changing the detail page's own freshness.
  const issue = useQuery({ ...issueQuery(slug, number), staleTime: 60_000 });
  const images = useIssueImages(slug, issue.data);
  if (issue.isPending) {
    return (
      <DelayedSkeleton className="todou-hover-card-loading">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-4/5" />
      </DelayedSkeleton>
    );
  }
  // A body that would not load leaves the block empty: the metadata above is
  // already worth the card, and an error is not worth reading past in a
  // surface the reader opened by holding still.
  if (issue.data === undefined) return null;
  if (issue.data.body.trim() === "") {
    return (
      <p className="todou-hover-card-note todou-hover-card-note--kind-empty">
        No description.
      </p>
    );
  }
  return (
    // No `issueNumber`: rich attachment references would fetch the issue's
    // attachment list, a second request behind the one the reader asked for.
    // Images keep rendering — a download URL serves the bytes either way.
    <WholeParagraphsBlock className="max-h-56 overflow-y-auto overscroll-contain">
      <MarkdownView source={images} slug={slug}>
        {issue.data.body}
      </MarkdownView>
    </WholeParagraphsBlock>
  );
}
