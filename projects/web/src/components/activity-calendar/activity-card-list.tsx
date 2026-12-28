import { Card, CardContent, CardHeader } from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { LoadMoreFooter } from "@orz/ui/components/load-more";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { TimestampProvider } from "@orz/ui/components/timestamp";
import type { ActivitySelection } from "@todou/shared";
import { ListTodoIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import {
  IssueRow,
  IssueRowProjectTrailing,
  IssueRowStatus,
  IssueRows,
} from "@/components/issue/issue-row.tsx";
import { IssueListRowSkeleton } from "@/components/page-skeleton.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import {
  refWidthStyle,
  useRefColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import { activityDateLabel } from "@/lib/activity-calendar-search.ts";
import { useResortedRows } from "@/lib/use-resorted-rows.ts";

/**
 * Placeholder rows for a day whose cards are still on the wire. Heights, not
 * guesses at a row's content: the header is the real one's band around a bar
 * of its line height, and each row is a real row's two bands, so the group
 * the reader is about to read does not move once it arrives. Widths vary
 * because a column of identical bars reads as a rendered table rather than as
 * something still loading.
 */
const SKELETON_ROWS: { id: string; width: string }[] = [
  { id: "s1", width: "w-3/5" },
  { id: "s2", width: "w-4/5" },
  { id: "s3", width: "w-2/5" },
  { id: "s4", width: "w-3/4" },
  { id: "s5", width: "w-1/2" },
];

/** State and actions supplied by the calendar owner; this list never queries data. */
export interface ActivityCardListProps {
  /** Selected day, server total and accumulated pages in server order; null means no selection. */
  selection: ActivitySelection | null;
  /** Valid IANA timezone from the calendar response, used for every last-active timestamp. */
  timezone: string;
  /** The calendar's YYYY-MM-DD today, against which a date leaves its year out. */
  today: string;
  /** Initial fetch or refresh. Existing cards stay mounted and actions are disabled. */
  loading?: boolean;
  /** Next-page request. Existing cards stay mounted and actions are disabled. */
  loadingMore?: boolean;
  /** Safe error text for the active request. Hides Load more; existing cards remain visible. */
  error?: string | null;
  /** Ask the parent to fetch the next cursor when selection.has_more is true. */
  onLoadMore: () => void;
  /** Retry the failed request; the parent chooses initial/refresh or next-page retry. */
  onRetry: () => void;
}

/** A selected day's minimal cards. Annual counts and history quality are intentionally omitted. */
export function ActivityCardList({
  selection,
  timezone,
  today,
  loading = false,
  loadingMore = false,
  error = null,
  onLoadMore,
  onRetry,
}: ActivityCardListProps) {
  const refWidth = useRefColumnWidth(
    (selection?.items ?? []).map((card) => ({
      slug: card.project.slug,
      number: card.number,
      refPrefix: card.project.issue_prefix,
    })),
  );
  const rows = useRef<HTMLUListElement>(null);
  useResortedRows(
    rows,
    useMemo(
      () => (selection?.items ?? []).map((card) => ({ id: card.issue_id })),
      [selection?.items],
    ),
  );
  // This list reports its own request failures above the group, so the shared
  // footer is only ever asked for the button half.
  const focusRequested = useRef(false);
  const busy = loading || loadingMore;
  const hasError = error !== null;

  return (
    <section
      aria-label="Selected day activity"
      aria-busy={busy}
      className="min-w-0 max-w-full space-y-3"
    >
      {/* A refresh keeps the rows it already has: announcing progress is the
          screen reader's business, and taking a line for it moves the list the
          reader is pointing at. */}
      {busy && (
        <p role="status" className="sr-only">
          {loading ? "Loading activity…" : "Loading more activity…"}
        </p>
      )}
      {hasError && (
        <LoadFailure
          message="Couldn't load activity."
          detail={error}
          onRetry={() => onRetry()}
          retrying={busy}
          className="break-words"
        />
      )}
      {!busy && !hasError && !selection && (
        <p className="todou-activity-card-list-hint todou-note todou-note--size-sm">
          Select a day.
        </p>
      )}
      {/* Only with nothing to keep: a refresh over cards already on screen
          leaves them there, and swapping them for bars would take the list
          out from under a reader who is pointing at it. `aria-hidden` because
          the status line above already says what is happening. */}
      {busy && !selection && (
        <DelayedSkeleton>
          <Card aria-hidden="true" className="max-w-full">
            <CardHeader>
              <Skeleton className="h-5 w-20" />
              <Skeleton className="h-4 w-6" />
            </CardHeader>
            <CardContent>
              <IssueRows framed={false}>
                <ul>
                  {SKELETON_ROWS.map((row) => (
                    <IssueListRowSkeleton
                      key={row.id}
                      width={row.width}
                      dense
                    />
                  ))}
                </ul>
              </IssueRows>
            </CardContent>
          </Card>
        </DelayedSkeleton>
      )}
      {/* The group survives a failed refresh: its cards and total are the last
          good answer, and dropping them would punish the reader for the retry. */}
      {selection && (
        <Card className="max-w-full">
          <CardHeader>
            <h3 className="todou-activity-card-list-day min-w-0">
              {activityDateLabel(selection.date, today)}
            </h3>
            <GroupCount count={selection.total} />
          </CardHeader>
          <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-2">
            {selection.items.length === 0 ? (
              !busy && (
                <EmptyState
                  orientation="horizontal"
                  icon={ListTodoIcon}
                  title={`No active cards on ${activityDateLabel(selection.date, today)}`}
                  className="todou-activity-card-list-empty"
                />
              )
            ) : (
              <TimestampProvider timeZone={timezone}>
                <IssueRows framed={false}>
                  <ul ref={rows} style={refWidthStyle(refWidth)}>
                    {selection.items.map((card) => (
                      // The shared row, with every affordance it cannot back switched
                      // off: this list reports what happened on a day, and has no
                      // questions, spec review or blocks to offer.
                      <IssueRow
                        key={`${card.project.id}:${card.issue_id}`}
                        slug={card.project.slug}
                        refPrefix={card.project.issue_prefix}
                        issue={{
                          id: card.issue_id,
                          number: card.number,
                          title: card.title,
                          body_preview: card.body_preview,
                        }}
                        badges={false}
                        blocked={false}
                        returnAnchor={false}
                        status={
                          <IssueRowStatus
                            status={card.status}
                            className="todou-issue-row-status--tone-muted"
                          />
                        }
                        trailing={
                          <IssueRowProjectTrailing
                            project={{
                              slug: card.project.slug,
                              name: card.project.name,
                              prefix: card.project.issue_prefix,
                            }}
                            activeAt={card.last_active_at}
                          />
                        }
                      />
                    ))}
                  </ul>
                </IssueRows>
              </TimestampProvider>
            )}
          </CardContent>
        </Card>
      )}
      {selection?.has_more && !hasError && (
        <LoadMoreFooter
          pending={busy}
          error={null}
          // The shared footer reports progress by its label rather than by
          // disabling itself, so the guard against a second request lives here.
          // It also passes the click event on, and this prop takes none.
          onLoadMore={() => {
            if (!busy) onLoadMore();
          }}
          focusRequested={focusRequested}
        />
      )}
    </section>
  );
}
