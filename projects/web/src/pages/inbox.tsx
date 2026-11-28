import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  Toolbar,
  ToolbarButton,
  ToolbarItem,
  ToolbarLabel,
  ToolbarSpacer,
} from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { InboxItem, Status, Watcher } from "@todou/shared";
import { CheckCheckIcon, InboxIcon } from "lucide-react";
import { memo, useCallback, useMemo, useRef } from "react";
import { groupInboxItems, type InboxGroup, inboxQuery } from "@/api/inbox.ts";
import { useIssueStatusMutation } from "@/api/issues.ts";
import { mutesQuery } from "@/api/mutes.ts";
import {
  projectWatchersQuery,
  statusesQuery,
  useCanIfLoaded,
} from "@/api/queries.ts";
import {
  AssigneesAndWatchers,
  ISSUE_ROWS_WRAP,
  IssueRow,
  useIssueListGrid,
} from "@/components/issue/issue-row.tsx";
import {
  MarkAllReadButton,
  useMarkAllRead,
} from "@/components/issue/mark-all-read-button.tsx";
import { StatusMenu } from "@/components/issue/status-menu.tsx";
import { PageSkeleton } from "@/components/page-skeleton.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import {
  useCancelReturnRestore,
  useRegisterReturnArea,
  useRegisterReturnLane,
} from "@/components/shared/return-context.tsx";
import type { ProjectRefOption } from "@/lib/project-spellings.ts";
import { INBOX_TABS, type InboxTab, WINDOW_REGION } from "@/lib/return-view.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { headerBottom } from "@/lib/use-header-height.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useReturnView } from "@/lib/use-return-view.ts";

/**
 * Labels for the canonical tab keys, also used in return snapshots.
 */
const TAB_LABELS: Record<InboxTab, string> = {
  all: "All",
  mentions: "Mentions",
  comments: "Comments",
  specs: "Specs",
  questions: "Questions",
};

/**
 * The rows a reading position is remembered against (T-407), read out of the
 * DOM: it is the laid-out element the sampler measures, not the item, and the
 * rows sit inside the per-project sections rather than in one list here.
 * `data-return-id` carries an issue's database id.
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
 * What a tab says when it holds nothing while the inbox does (T-797). A
 * list rather than a lookup by tab: the inbox as a whole has its own line.
 */
const EMPTY_TABS: readonly { tab: InboxTab; title: string }[] = [
  { tab: "mentions", title: "No mentions" },
  { tab: "comments", title: "No unread comments" },
  { tab: "specs", title: "No specs to review" },
  { tab: "questions", title: "No open questions" },
];

/** Tab → reason predicate; exported pure for tests. */
export function matchesTab(item: InboxItem, tab: InboxTab): boolean {
  switch (tab) {
    case "all":
      return true;
    case "mentions":
      return item.mentions_you;
    case "comments":
      return item.unread_comments > 0;
    case "specs":
      return item.pending_spec_review;
    case "questions":
      return item.open_questions > 0;
  }
}

/**
 * The cross-project inbox (T-97): everything that needs my attention,
 * grouped by project (design decision on the card), newest group first.
 */
export function InboxPage() {
  const inbox = useQuery(inboxQuery);
  const { data: mutes } = useQuery(mutesQuery);
  const mutedCount =
    (mutes?.issues.length ?? 0) + (mutes?.projects.length ?? 0);
  const items = inbox.data?.items;
  const projects = useMemo(() => items?.map((item) => item.project), [items]);
  const refs = useProjectRefs(projects);
  // The test harness mounts this page at its own route, so read non-strictly.
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const tab = INBOX_TABS.find((key) => key === search.tab) ?? "all";
  const data = inbox.data;
  const hasContent = data !== undefined;
  const { replace, notice } = useReadFailure(
    [inbox.isError ? inbox.error : null],
    hasContent,
    inboxQuery.queryKey,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelRestore = useCancelReturnRestore();
  const navigate = useNavigate();
  const markAll = useMarkAllRead(undefined, "the inbox");

  // Declared rather than left out, so that the inbox having no Load more is a
  // decision and not an omission somebody restores by hand: it is one payload,
  // cut by the server rather than paged.
  useRegisterReturnLane(null);
  const header = useShellHeader();
  // Opening a card from here is what takes its row out of the list — reading
  // it retires the unread reason — so the row a position was anchored to is
  // routinely gone by the time the reader returns. The candidates remembered
  // after it are what carry the restore on this page (T-407).
  useRegisterReturnArea({
    region: WINDOW_REGION,
    element: () => null,
    rows: () => returnRows(rootRef.current),
    inset: () => headerBottom(header.current),
    axis: "y",
  });
  // The URL selects the tab. Keep it in the snapshot too so the detail page
  // can build its return link, including snapshots captured before T-397.
  // A failed read stays not ready so Retry can still restore the position.
  useReturnView({
    target: { kind: "inbox" },
    tab,
    ready: hasContent,
  });

  // One bar: the title, the tabs, and what acts on the whole inbox. The
  // tabs filter this one list, as the list's Open and Closed do (T-754),
  // and give way to a dropdown before the page can scroll sideways.
  const bar = (
    <Toolbar size="sm" aria-label="Inbox" className="-mx-1 min-h-11 py-1.5">
      <ToolbarItem>
        <h1 className="me-2 font-heading text-title font-semibold">Inbox</h1>
      </ToolbarItem>
      <SegmentedControl
        aria-label="Show"
        value={tab}
        onValueChange={(next) => {
          // Choosing a tab retires any pending position restore.
          cancelRestore();
          navigate({
            to: ".",
            search: next === "all" ? {} : { tab: next as InboxTab },
          });
        }}
        priority={2}
        toolbarActive={tab !== "all"}
      >
        {INBOX_TABS.map((key) => (
          <SegmentedControlItem key={key} value={key}>
            {TAB_LABELS[key]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <ToolbarSpacer />
      <ToolbarButton asChild priority={1}>
        <Link to="/inbox/muted">
          Muted
          {mutedCount > 0 && (
            <span className="text-ui-xs text-muted-foreground tabular-nums">
              {mutedCount}
            </span>
          )}
        </Link>
      </ToolbarButton>
      <ToolbarButton
        priority={1}
        labelCollapse="never"
        aria-label={markAll.label}
        disabled={markAll.pending}
        onClick={markAll.markAllRead}
      >
        <CheckCheckIcon />
        <ToolbarLabel>Mark all read</ToolbarLabel>
      </ToolbarButton>
    </Toolbar>
  );

  if (replace) {
    return (
      <div className="space-y-4">
        {bar}
        <LoadFailure
          orientation="vertical"
          icon={InboxIcon}
          message="Could not load the inbox"
          detail={replace}
          onRetry={() => inbox.refetch()}
          retrying={inbox.isFetching}
          className="py-16"
        />
      </div>
    );
  }
  if (!hasContent) return <PageSkeleton kind="inbox" />;

  const filtered = data.items.filter((item) => matchesTab(item, tab));
  const groups = groupInboxItems(filtered);
  const emptyTab = EMPTY_TABS.find((each) => each.tab === tab);

  return (
    <div ref={rootRef} className="space-y-4">
      {bar}

      {notice && (
        <RefreshFailure
          what="the inbox"
          detail={notice}
          onRetry={() => inbox.refetch()}
          retrying={inbox.isFetching}
        />
      )}

      {groups.length === 0 ? (
        data.items.length === 0 || emptyTab === undefined ? (
          <EmptyState
            icon={InboxIcon}
            title="Inbox all dug out 🥔"
            className="py-16"
          />
        ) : (
          <EmptyState
            icon={InboxIcon}
            title={emptyTab.title}
            className="py-16"
            action={
              <Button variant="outline" size="sm" asChild>
                <Link to="/inbox">Show all</Link>
              </Button>
            }
          />
        )
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <InboxGroupSection
              key={group.project.slug}
              group={group}
              refs={refs}
            />
          ))}
        </div>
      )}

      {data.truncated && (
        <p className="text-center text-ui-sm text-muted-foreground">
          Some projects have more unread than shown.
        </p>
      )}
    </div>
  );
}

function InboxGroupSection({
  group,
  refs,
}: {
  group: InboxGroup;
  refs: Map<string, ProjectRefOption>;
}) {
  const grid = useIssueListGrid();
  const slug = group.project.slug;
  const canTriage = useCanIfLoaded(slug, "issue.triage");
  const statuses =
    useQuery({ ...statusesQuery(slug), enabled: canTriage }).data ??
    NO_STATUSES;
  // One read per project, as on its own list; every row of the group shares it.
  const watchers = useQuery(projectWatchersQuery(slug)).data?.issues;
  const statusMutate = useIssueStatusMutation().mutate;
  const onStatus = useCallback(
    (issueNumber: number, status: Status) =>
      statusMutate({ slug, issueNumber, status }),
    [statusMutate, slug],
  );
  return (
    <section
      className={cn("overflow-hidden rounded-lg border", ISSUE_ROWS_WRAP)}
    >
      <header className="flex items-center justify-between gap-2 border-b bg-muted/50 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <Link
            to="/projects/$slug"
            params={{ slug: group.project.slug }}
            className="flex items-center gap-1.5 font-semibold hover:underline"
          >
            <ProjectIcon
              project={{
                slug: group.project.slug,
                name: group.project.name,
                prefix: refs.get(group.project.slug)?.prefix ?? null,
                icon_url: group.project.icon_url,
              }}
              className="size-5"
              aria-hidden
            />
            {group.project.name}
          </Link>
          <GroupCount count={group.items.length} />
        </div>
        <MarkAllReadButton
          slug={group.project.slug}
          scopeName={group.project.name}
          compact
          className="-my-1"
        />
      </header>
      <ul className={grid}>
        {group.items.map((item) => (
          <InboxRow
            key={item.id}
            item={item}
            statuses={statuses}
            watchers={watchers?.[String(item.number)]}
            onStatus={canTriage && statuses.length > 0 ? onStatus : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

const NO_STATUSES: Status[] = [];

/**
 * The shared issue row (T-118) on one line, the list's second line folded
 * into its trailing group (T-561): the inbox is scanned, and without labels
 * and edit icons what is left fits beside the title. Its project — the one
 * thing the list's row never has to name — is already the section it sits in.
 *
 * Below 480px of its group the status and the time take a second line, under
 * the title, which keeps the first to itself (T-797); the avatars are hidden
 * on a phone as they always were.
 *
 * Memoized, so that a refetch of the inbox re-renders the rows it changed and
 * not the whole page (T-692). The query keeps an unchanged row's identity,
 * and every other prop is stable per group.
 */
const InboxRow = memo(function InboxRow({
  item,
  statuses,
  watchers,
  onStatus,
}: {
  item: InboxItem;
  statuses: readonly Status[];
  watchers?: readonly Watcher[];
  onStatus?: (issueNumber: number, status: Status) => void;
}) {
  // No wrapper when empty: an empty flex item would still take a gap.
  const hasAvatars = item.assignees.length > 0 || (watchers?.length ?? 0) > 0;
  return (
    <IssueRow
      slug={item.project.slug}
      issue={item}
      specAwaitingReview={item.pending_spec_review}
      mentionsYou={item.mentions_you}
      unblocked={item.unblocked}
      trailing={
        <span className="ml-auto flex shrink-0 items-center gap-2 @max-[30rem]/issue-rows:ml-0">
          {hasAvatars && (
            <span className="flex items-center gap-1 max-sm:hidden">
              <AssigneesAndWatchers issue={item} watchers={watchers} />
            </span>
          )}
          <StatusMenu
            status={item.status}
            statuses={statuses}
            onStatus={onStatus && ((status) => onStatus(item.number, status))}
          />
          <span
            className="text-xs text-muted-foreground"
            title={item.last_activity_at}
          >
            <time dateTime={item.last_activity_at}>
              {new Date(item.last_activity_at).toLocaleString()}
            </time>
          </span>
        </span>
      }
    />
  );
});
