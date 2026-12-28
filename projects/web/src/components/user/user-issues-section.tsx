import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { LoadMoreFooter } from "@orz/ui/components/load-more";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  Toolbar,
  ToolbarItem,
  ToolbarSpacer,
} from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import type {
  UserIssueItem,
  UserIssueRole,
  UserIssueState,
} from "@todou/shared";
import { ListTodoIcon } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import {
  hasMoreIssues,
  isFillFailure,
  LIST_PAGING,
  shownIssues,
} from "@/api/issue-pages.ts";
import { userIssuesQuery } from "@/api/users.ts";
import {
  IssueRow,
  IssueRowProjectTrailing,
  IssueRowStatus,
  IssueRows,
} from "@/components/issue/issue-row.tsx";
import {
  returnLane,
  useMoreIssues,
} from "@/components/issue/use-more-issues.ts";
import { IssueRowsSkeleton } from "@/components/page-skeleton.tsx";
import {
  refWidthStyle,
  useRefColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import {
  useRegisterReturnArea,
  useRegisterReturnLane,
} from "@/components/shared/return-context.tsx";
import { WINDOW_REGION } from "@/lib/return-view.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { headerBottom } from "@/lib/use-header-height.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useResortedRows } from "@/lib/use-resorted-rows.ts";

const ROLES: { key: UserIssueRole; label: string }[] = [
  { key: "any", label: "All" },
  { key: "author", label: "Created" },
  { key: "assignee", label: "Assigned" },
];

const STATES: { key: UserIssueState; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "closed", label: "Closed" },
  { key: "all", label: "All" },
];

const NO_CARDS: UserIssueItem[] = [];

/**
 * The rows a reading position is remembered against (T-407), read out of the
 * DOM: it is the laid-out element the sampler measures, not the item.
 * `data-return-id` carries an issue's database id, which survives the move
 * that rewrites its number.
 */
function returnRows(
  root: HTMLElement | null,
): { id: string; element: HTMLElement }[] {
  if (root === null) return [];
  const found = root.querySelectorAll<HTMLElement>("[data-return-id]");
  return [...found].flatMap((element) => {
    const id = element.dataset.returnId;
    return id === undefined || id === "" ? [] : [{ id, element }];
  });
}

/**
 * The cards someone is involved in, across every project the reader can see
 * (T-374). Rows are the shared `IssueRow` (T-118) carrying `slug` per row,
 * because this list mixes projects exactly as the inbox does.
 *
 * `role` and `state` come from the route's search params, so a filtered
 * view is a URL somebody can send.
 */
export function UserIssuesSection({
  login,
  role,
  state,
  onFilters,
  onReady,
}: {
  login: string;
  role: UserIssueRole;
  state: UserIssueState;
  onFilters: (next: { role?: UserIssueRole; state?: UserIssueState }) => void;
  /** Whether this list is past its skeleton; see `useReturnView`'s `ready`. */
  onReady?: (ready: boolean) => void;
}) {
  const filters = { ref: login, role, state };
  const query = userIssuesQuery(filters);
  const list = useQuery(query);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const more = useMoreIssues(query.queryKey, list);
  const hasContent = list.data !== undefined;
  const { replace, notice } = useReadFailure(
    [list.isError && !isFillFailure(list.error) ? list.error : null],
    hasContent,
    query.queryKey,
  );
  const items = useMemo(
    () => (list.data ? shownIssues(list.data, LIST_PAGING) : NO_CARDS),
    [list.data],
  );
  const rows = useRef<HTMLUListElement>(null);
  useResortedRows(rows, items);
  const projects = useMemo(() => items.map((item) => item.project), [items]);
  const refs = useProjectRefs(projects);
  const refWidth = useRefColumnWidth(
    items.map((item) => ({
      slug: item.project.slug,
      number: item.number,
      refPrefix: item.project.ref_prefix,
    })),
  );
  // One flat lane: this list has no groups to read to different depths.
  useRegisterReturnLane({ lane: "flat", ...returnLane(list, more) });
  const header = useShellHeader();
  // The window scrolls this page, and nothing floats over it but the shell
  // header. The rows are read from this section alone, so the projects
  // section below it cannot contribute an anchor (T-407).
  useRegisterReturnArea({
    region: WINDOW_REGION,
    element: () => null,
    rows: () => returnRows(rootRef.current),
    inset: () => headerBottom(header.current),
    axis: "y",
  });

  // Not ready while an appended page is in flight: the list is then a page
  // short of what the reader left, and a position located against it would
  // land them above the rows they were reading. A failed read stays not ready
  // too — the restore keeps waiting, so Retry still lands them where they
  // were (T-407).
  const rowsReady = hasContent && !more.pending;
  useLayoutEffect(() => {
    onReady?.(rowsReady);
  }, [onReady, rowsReady]);
  // A section that has gone back to its skeleton — the page's own read reset,
  // a logout — must not leave the page above it describing itself as
  // measurable. Its dep is stable, so this cleanup is the unmount and nothing
  // else.
  useLayoutEffect(() => () => onReady?.(false), [onReady]);

  return (
    <Card ref={rootRef} role="region" aria-labelledby={headingId}>
      <CardHeader>
        {/* The inbox's segmented controls rather than `FilterBar`, which is
            built around one project's statuses, labels and members — none of
            which a list spanning projects has. The bar's own padding comes
            off, so its title lines up with the other cards' and the header
            keeps their height. */}
        <Toolbar
          pane={false}
          size="xs"
          aria-label="Their cards"
          className="-m-1 min-w-0 flex-1"
        >
          <ToolbarItem>
            <CardTitle>
              <h2 id={headingId}>Their cards</h2>
            </CardTitle>
          </ToolbarItem>
          <ToolbarSpacer />
          <SegmentedControl
            aria-label="Involvement"
            value={role}
            onValueChange={(next) => onFilters({ role: next as UserIssueRole })}
            priority={1}
            toolbarActive={role !== "any"}
          >
            {ROLES.map((option) => (
              <SegmentedControlItem key={option.key} value={option.key}>
                {option.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <SegmentedControl
            aria-label="State"
            value={state}
            onValueChange={(next) =>
              onFilters({ state: next as UserIssueState })
            }
            priority={2}
            toolbarActive={state !== "open"}
          >
            {STATES.map((option) => (
              <SegmentedControlItem key={option.key} value={option.key}>
                {option.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </Toolbar>
      </CardHeader>

      {notice && (
        <CardContent>
          <RefreshFailure
            what="these cards"
            detail={notice}
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        </CardContent>
      )}

      {replace ? (
        <CardContent>
          <LoadFailure
            orientation="horizontal"
            icon={ListTodoIcon}
            message="Couldn't load these cards"
            detail={replace}
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        </CardContent>
      ) : !hasContent ? (
        <IssueRowsSkeleton />
      ) : items.length === 0 ? (
        <CardContent>
          <EmptyState
            orientation="horizontal"
            icon={ListTodoIcon}
            title="No cards you can see"
          />
        </CardContent>
      ) : (
        <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <IssueRows framed={false}>
            <ul ref={rows} style={refWidthStyle(refWidth)}>
              {items.map((item) => (
                <IssueRow
                  key={`${item.project.id}/${item.id}`}
                  slug={item.project.slug}
                  refPrefix={item.project.ref_prefix}
                  viewerRole={item.project.viewer_role}
                  issue={item}
                  status={
                    <IssueRowStatus
                      status={item.status}
                      className="todou-issue-row-status--tone-muted"
                    />
                  }
                  trailing={
                    <IssueRowProjectTrailing
                      project={{
                        slug: item.project.slug,
                        name: item.project.name,
                        prefix: refs.get(item.project.slug)?.prefix ?? null,
                        icon_url: item.project.icon_url,
                      }}
                    />
                  }
                />
              ))}
            </ul>
          </IssueRows>
          {list.data && hasMoreIssues(list.data, LIST_PAGING) && (
            <LoadMoreFooter
              pending={more.pending}
              error={more.error}
              onLoadMore={more.onLoadMore}
              focusRequested={more.focusRequested}
            />
          )}
        </CardContent>
      )}
    </Card>
  );
}
