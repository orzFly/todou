import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { ListSet } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import { Timestamp } from "@orz/ui/components/timestamp";
import {
  Toolbar,
  ToolbarButton,
  ToolbarItem,
  ToolbarLabel,
  ToolbarSpacer,
} from "@orz/ui/components/toolbar";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  type InboxItem,
  type Issue,
  isInboxFor,
  type Label,
  type Member,
  type Status,
  type UnreadTotal,
  type Watcher,
  waitsOnReader,
} from "@todou/shared";
import { CheckCheckIcon, InboxIcon } from "lucide-react";
import {
  memo,
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { INBOX_LISTS } from "@/api/held-lists.ts";
import {
  type InboxGroup,
  inboxCards,
  inboxGroups,
  inboxQuery,
  inboxUnread,
  useInboxRowsDrawn,
} from "@/api/inbox.ts";
import {
  issueQuery,
  useCardTicks,
  useIssueStatusMutation,
} from "@/api/issues.ts";
import {
  labelsQuery,
  membersQuery,
  projectWatchersQuery,
  statusesQuery,
  useCanIfLoaded,
} from "@/api/queries.ts";
import {
  clearInboxUnread,
  type ReadCards,
  readInboxCards,
} from "@/api/reads.ts";
import { CardWarmUp } from "@/components/card-warm-up.tsx";
import { GroupUnreadButton } from "@/components/issue/group-unread-button.tsx";
import {
  IssueListFrame,
  IssueListHead,
} from "@/components/issue/issue-list-frame.tsx";
import {
  IssueRow,
  IssueRowAssignees,
  IssueRowLabels,
  IssueRowStatus,
  IssueRows,
} from "@/components/issue/issue-row.tsx";
import { useCreateLabel } from "@/components/issue/label-picker.tsx";
import { RowsAsOf } from "@/components/issue/mark-read-button.tsx";
import { useMarkAllRead } from "@/components/issue/use-mark-all-read.ts";
import { InboxSkeleton } from "@/components/page-skeleton.tsx";
import { GroupCount } from "@/components/shared/group-count.tsx";
import {
  refWidthStyle,
  useRefColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import {
  useCancelReturnRestore,
  useRegisterReturnLane,
} from "@/components/shared/return-context.tsx";
import { actsOn } from "@/lib/acts-on.ts";
import type { OpenCard, PaneHost } from "@/lib/pane-host.ts";
import type { ProjectRefOption } from "@/lib/project-spellings.ts";
import { remindsOnce } from "@/lib/remind-once.ts";
import {
  DOCK_INBOX_REGION,
  INBOX_TABS,
  type InboxTab,
} from "@/lib/return-view.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useResortedRows } from "@/lib/use-resorted-rows.ts";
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
export const matchesTab = (item: InboxItem, tab: InboxTab): boolean =>
  tab === "all" || isInboxFor(item, tab);

/**
 * A question waits for this reader's answer, so the card opens on it. Not on a
 * closed one, whose questions wait on nobody (T-111): what brought its row here
 * was said since.
 */
const waitsForAnswer = (item: InboxItem) =>
  item.status.category !== "closed" && isInboxFor(item, "questions");

/**
 * A spec waiting for somebody, on the row of a reader who cannot review it:
 * the server says `pending_spec_review` false of those (T-1094), and the row
 * still names what the card waits for, as the lists do. For everyone else
 * false there means that nobody is asked, or that they pushed it themselves.
 */
const specWaitsOnOthers = (item: InboxItem) =>
  !actsOn(item.project.viewer_role).reviews &&
  item.status.category !== "closed" &&
  item.spec_review_status === "unreviewed";

const isCard = (item: InboxItem, card: OpenCard) =>
  item.project.slug === card.slug && item.number === card.number;

/**
 * A row named by its card, never by its id: under dedicated placement every
 * project database numbers its own ids, and two projects' rows share them.
 */
const cardOf = (item: InboxItem): OpenCard => ({
  slug: item.project.slug,
  number: item.number,
});

/**
 * The row a card left behind once it was read. Out of the inbox, nothing on
 * it waits for the reader any more; the rest is the card as it now is, read
 * from the card beside the inbox when that is loaded (T-930), and under its
 * project as the inbox now names it.
 *
 * In a status that reminds once (T-1001) the spec and the questions still
 * wait, but they have reminded: the row keeps the spec while it is still
 * unreviewed and draws both quiet, as the lists do. The two flags are set
 * here rather than read from the card, whose single read never works them
 * out.
 */
function asRead(
  item: InboxItem,
  card: Issue | undefined,
  project: InboxItem["project"] | undefined,
): InboxItem {
  // A card cached from an earlier visit is drawn from until its page's own
  // refetch lands, and it can be older than the row. `muted` is only worked
  // out for a list, and the card's read says null.
  const newer =
    card !== undefined && card.updated_at >= item.updated_at ? card : {};
  const {
    body: _body,
    metadata: _metadata,
    muted: _muted,
    ...fields
  } = newer as Partial<Issue>;
  const merged = { ...item, ...fields, project: project ?? item.project };
  const quiet = remindsOnce(merged.status);
  return {
    ...merged,
    unread: false,
    unread_comments: 0,
    mentions_you: false,
    unblocked: false,
    pending_spec_review:
      quiet &&
      merged.pending_spec_review &&
      merged.spec_review_status === "unreviewed",
    spec_review_reminded: quiet,
    questions_reminded: quiet,
  };
}

/**
 * Where the inbox would put a row it no longer has: by its last activity,
 * newest first, as the server sorts. Among rows of that same moment it goes
 * back under the row it was last under, so taking it out moves nothing.
 */
function heldIndex(
  items: readonly InboxItem[],
  at: string,
  after: InboxItem | null,
): number {
  const first = items.findIndex((item) => item.last_activity_at <= at);
  if (first === -1) return items.length;
  const above =
    after === null
      ? -1
      : items.findIndex((item) => isCard(item, cardOf(after)));
  return above >= first && items[above]?.last_activity_at === at
    ? above + 1
    : first;
}

type Held = {
  item: InboxItem;
  /** Its last activity as its card was opened, which is where it stands. */
  at: string;
  /** The row above it when it last stood there; `null` at the top. */
  after: InboxItem | null;
  /** It has waited on the reader while its card was open. */
  waited: boolean;
  tab: InboxTab;
  /**
   * A Mark read covering the row was clicked while the inbox held the write
   * made at this time. The sweep clears the rest of the list in a write of
   * its own, which reaches the list some frames after the click, and the
   * row goes in that same render rather than ahead of its neighbours.
   */
  sweptAt?: number;
};

/**
 * Keep the open card's row once reading it has taken it out of the inbox
 * (T-904): the row goes when the server says it should, which is while the
 * reader is looking at it, and every row under it would move up beneath
 * their pointer. It stays, read, only while its card is open (T-994):
 * closing the card, opening another, changing the tab, or a Mark read that
 * covers it lets it go. The server no longer has it, so once kept past its
 * card nothing the reader does to the inbox could clear it. A row that still
 * has a reason to be here (a question, a spec) is drawn as the list has it.
 *
 * Only the row is kept (T-930). It stands where the inbox would put it if it
 * still had it, so the projects and rows around it go on moving as the inbox
 * does, and it is drawn as the card now is.
 *
 * Either way it stands where it stood as its card was opened (T-1193): an
 * answer or a review is news of the card, and would take it and its project
 * to the top under the reader, or down from among the cards that wait.
 */
function useHeldRow(
  items: InboxItem[] | undefined,
  current: OpenCard | null,
  tab: InboxTab,
  /**
   * When the inbox was last written. A getter, read only around a sweep:
   * once read, every write redraws the page, a refetch that changes nothing
   * included, which T-692 keeps from redrawing it.
   */
  updatedAt: () => number,
): {
  rows: InboxItem[] | undefined;
  /** A row that stands among those that wait, the one kept there included. */
  waits: (item: InboxItem) => boolean;
  /** Let the row go with the sweep's write, or only if it is the named project's. */
  release: (slug?: string) => void;
} {
  const [held, setHeld] = useState<Held | null>(null);
  let next = held;
  if (
    next !== null &&
    (next.tab !== tab ||
      current === null ||
      !isCard(next.item, current) ||
      (next.sweptAt !== undefined && next.sweptAt !== updatedAt()))
  ) {
    next = null;
  }
  if (items !== undefined && current !== null) {
    const index = items.findIndex((item) => isCard(item, current));
    const found = items[index];
    if (found !== undefined) {
      const at = next?.at ?? found.last_activity_at;
      const after =
        next === null || found.last_activity_at === at
          ? (items[index - 1] ?? null)
          : next.after;
      const waited = next?.waited || waitsOnReader(found);
      if (
        next === null ||
        next.item !== found ||
        next.after !== after ||
        next.waited !== waited
      ) {
        next = { item: found, at, after, waited, tab };
      }
    }
  }
  // Adjusted during render, as the issue page resets its sheet for the next
  // card: no frame shows the row anywhere but where it belongs.
  if (next !== held) setHeld(next);
  const kept = next?.item;
  // Read from the cache, never fetched from here: beside the inbox the card
  // page keeps it current, and back on home it is the card as last seen.
  const card = useQueries({
    queries: (kept === undefined ? [] : [kept]).map((item) => ({
      ...issueQuery(item.project.slug, item.number),
      enabled: false,
    })),
  })[0]?.data;
  const project = items?.find(
    (item) => item.project.slug === kept?.project.slug,
  )?.project;
  // Its own memo, so that a refetch which leaves the card alone leaves its
  // row's identity alone too, and the memoized row does not redraw (T-692).
  const read = useMemo(
    () => (kept === undefined ? null : asRead(kept, card, project)),
    [kept, card, project],
  );
  const after = next?.after ?? null;
  const at = next?.at;
  const rows = useMemo(() => {
    if (items === undefined || read === null || at === undefined) return items;
    const here = items.find((item) => isCard(item, cardOf(read)));
    if (here?.last_activity_at === at) return items;
    const others = items.filter((item) => item !== here);
    const index = heldIndex(others, at, after);
    return [...others.slice(0, index), here ?? read, ...others.slice(index)];
  }, [items, read, at, after]);
  const waited = next?.waited ? cardOf(next.item) : null;
  const waits = (item: InboxItem) =>
    waitsOnReader(item) || (waited !== null && isCard(item, waited));
  const release = useCallback(
    (slug?: string) => {
      const sweptAt = updatedAt();
      setHeld((was) =>
        was === null || (slug !== undefined && was.item.project.slug !== slug)
          ? was
          : { ...was, sweptAt },
      );
    },
    [updatedAt],
  );
  return { rows, waits, release };
}

/**
 * Where the reader is once a Mark read has taken rows out (T-1141). Its button
 * is pinned over the rows, so it is pressed from the middle of them too, and
 * the page, standing as far down as it was, would then show rows from that much
 * further on, past projects nobody has seen. It goes back to where the rows
 * that went began: what is left of the project, or the one after it.
 *
 * Told on the click, and done in the commit that takes the rows out.
 */
function useSweptPlace(
  rows: readonly InboxItem[] | undefined,
  scroller: PaneHost["scroller"] | undefined,
): (from: HTMLElement | null) => void {
  const place = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies(rows): the trigger, not an input — the rows going is what moves the page.
  useLayoutEffect(() => {
    const top = place.current;
    if (top === null) return;
    place.current = null;
    (scroller?.current ?? window).scrollTo({ top });
  }, [rows, scroller]);
  return useCallback(
    (from) => {
      const now = scroller?.current?.scrollTop ?? window.scrollY;
      const head = from?.querySelector("[data-header-follow]");
      // How far the head has come down from the top of its group, pinned.
      const down =
        from === null
          ? now
          : (head?.getBoundingClientRect().top ?? 0) -
            from.getBoundingClientRect().top;
      place.current = down > 0 ? Math.max(0, now - down) : null;
    },
    [scroller],
  );
}

/**
 * The cross-project inbox (T-97): everything that needs my attention,
 * grouped by project (design decision on the card), newest group first, and
 * in each what waits on the reader before the rest (T-1193).
 *
 * On its own it is the home page on a narrow window, scrolled with the
 * window. In the shell's pane (`pane`) it scrolls in its own column, and
 * marks the row of the card open beside it or in its place (T-904, T-936).
 */
export function InboxPanel({
  pane,
  tab: paneTab,
  lead,
}: {
  pane?: PaneHost;
  /**
   * Home's address says which tab is chosen, and beside a card, whose
   * address says nothing about the inbox, the pane remembers it.
   */
  tab?: InboxTab;
  /** Ahead of the title on the bar: the way to the places, where they are not on screen. */
  lead?: ReactNode;
} = {}) {
  const inbox = useQuery(inboxQuery);
  useInboxRowsDrawn();
  const items = inbox.data?.items;
  const projects = useMemo(() => items?.map((item) => item.project), [items]);
  const refs = useProjectRefs(projects);
  // The test harness mounts this page at its own route, so read non-strictly.
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const tab = paneTab ?? INBOX_TABS.find((key) => key === search.tab) ?? "all";
  const data = inbox.data;
  const hasContent = data !== undefined;
  const current = pane?.current ?? null;
  const filtered = useMemo(
    () => data?.items.filter((item) => matchesTab(item, tab)),
    [data, tab],
  );
  const {
    rows: shown,
    waits,
    release,
  } = useHeldRow(filtered, current, tab, () => inbox.dataUpdatedAt);
  // A tab's Mark read reads the cards that are in it and no others (T-1177);
  // All's reads everything, what the inbox does not list included.
  const reason = tab === "all" ? undefined : tab;
  const unread = useMemo(
    () => data && inboxUnread(data, reason),
    [data, reason],
  );
  const cards = useMemo(
    () =>
      data === undefined || reason === undefined
        ? undefined
        : inboxCards(data, reason),
    [data, reason],
  );
  const settleAt = useSweptPlace(shown, pane?.scroller);
  const sweep = useCallback(
    (slug?: string, from: HTMLElement | null = null) => {
      release(slug);
      if (data === undefined || filtered === undefined) return;
      // Only where rows are to go from this tab: a page that keeps every row
      // it has stays where it is.
      const read =
        cards === undefined
          ? clearInboxUnread(data, slug)
          : readInboxCards(
              data,
              [...cards.values()].filter(
                (of) => slug === undefined || of.slug === slug,
              ),
            );
      const kept = read.items.filter((item) => matchesTab(item, tab));
      if (kept.length < filtered.length) settleAt(from);
    },
    [release, data, filtered, tab, cards, settleAt],
  );
  const { replace, notice } = useReadFailure(
    [inbox.isError ? inbox.error : null],
    hasContent,
    inboxQuery.queryKey,
  );
  const cancelRestore = useCancelReturnRestore();
  const navigate = useNavigate();
  const tabName = reason && TAB_LABELS[reason];
  const markAll = useMarkAllRead(
    undefined,
    tabName ?? "the inbox",
    undefined,
    cards && [...cards.values()],
  );

  // Declared rather than left out, so that the inbox having no Load more is a
  // decision and not an omission somebody restores by hand: it is one payload,
  // cut by the server rather than paged.
  useRegisterReturnLane(null);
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
    <Toolbar aria-label="Inbox" className="todou-issue-list-toolbar">
      {lead}
      <ToolbarItem>
        <h1 className="todou-page-title me-2">Inbox</h1>
      </ToolbarItem>
      <SegmentedControl
        aria-label="Show"
        value={tab}
        onValueChange={(next) => {
          // Choosing a tab retires any pending position restore.
          cancelRestore();
          // Home, where the tab is the address: beside a card it is the
          // list that changes, and the card goes with it, as a mail
          // client's reading pane empties for another folder (T-904).
          navigate({
            to: "/",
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
      <ToolbarButton
        priority={1}
        labelCollapse="never"
        aria-label={markAll.wordedLabel}
        disabled={markAll.pending}
        onClick={() => {
          sweep();
          markAll.markAllRead();
        }}
      >
        <CheckCheckIcon />
        <ToolbarLabel>Mark all read</ToolbarLabel>
      </ToolbarButton>
    </Toolbar>
  );

  // Opening a card from here is what takes its row out of the list — reading
  // it retires the unread reason — so the row a position was anchored to is
  // routinely gone by the time the reader returns. The candidates remembered
  // after it are what carry the restore on this page (T-407).
  const frame = (children: ReactNode) => (
    <IssueListFrame
      pane={pane}
      region={DOCK_INBOX_REGION}
      drawnFrom={INBOX_LISTS}
      bar={bar}
      className="todou-inbox"
    >
      {children}
    </IssueListFrame>
  );

  if (replace) {
    return frame(
      <LoadFailure
        orientation="vertical"
        icon={InboxIcon}
        message="Couldn't load the inbox"
        detail={replace}
        onRetry={() => inbox.refetch()}
        retrying={inbox.isFetching}
        className="py-16"
      />,
    );
  }
  if (!hasContent || shown === undefined) return <InboxSkeleton />;

  const groups = inboxGroups(shown, waits);
  const emptyTab = EMPTY_TABS.find((each) => each.tab === tab);

  return frame(
    <>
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
                <Link to="/">Show all</Link>
              </Button>
            }
          />
        )
      ) : (
        <RowsAsOf asOf={(slug) => data.as_of?.[slug]}>
          <ListSet className="todou-issue-list">
            {groups.map((group) => (
              <InboxGroupSection
                key={group.project.slug}
                group={group}
                unread={unread?.get(group.project.slug)}
                asOf={data.as_of?.[group.project.slug]}
                tabName={tabName}
                cards={cards?.get(group.project.slug)}
                refs={refs}
                current={current}
                onMarkRead={sweep}
              />
            ))}
          </ListSet>
        </RowsAsOf>
      )}

      {data.truncated && (
        <p className="todou-note todou-note--size-ui-sm text-center">
          Some projects have more unread than shown.
        </p>
      )}
      {hasContent && <CardWarmUp />}
    </>,
  );
}

function InboxGroupSection({
  group,
  unread,
  asOf,
  tabName,
  cards,
  refs,
  current,
  onMarkRead,
}: {
  group: InboxGroup;
  /** What the project has unread in the tab on screen. */
  unread: UnreadTotal | undefined;
  /** When the server read that. */
  asOf: string | undefined;
  /** What the tab on screen is called; All is not one to name. */
  tabName: string | undefined;
  /** The project's cards in that tab; left out in All, which reads all of it. */
  cards: ReadCards | undefined;
  refs: Map<string, ProjectRefOption>;
  current: OpenCard | null;
  /** Before the sweep is sent, with the project's own part of the page. */
  onMarkRead: (slug: string, group: HTMLElement | null) => void;
}) {
  const slug = group.project.slug;
  const headingId = useId();
  const section = useRef<HTMLElement>(null);
  const markAll = useMarkAllRead(
    slug,
    tabName === undefined
      ? group.project.name
      : `${tabName} in ${group.project.name}`,
    asOf,
    cards && [cards],
  );
  const rows = useRef<HTMLUListElement>(null);
  useResortedRows(rows, group.items);
  const refWidth = useRefColumnWidth(
    group.items.map((item) => ({
      slug,
      number: item.number,
      refPrefix: item.project.ref_prefix,
    })),
  );
  // The inbox says what the reader is in each project, so a row is drawn with
  // the controls it keeps. Drawn without them until the project answered, it
  // grew under the reader and pushed the rows below down (T-1088).
  const role = group.project.viewer_role;
  const canTriage = useCanIfLoaded(slug, "issue.triage", role);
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
  // The same pickers as the project's own list (T-962), and the same writes.
  // Their menus alone read the labels and the members, and only triage gets
  // the menus.
  const allLabels =
    useQuery({ ...labelsQuery(slug), enabled: canTriage }).data ?? NO_LABELS;
  const members =
    useQuery({ ...membersQuery(slug), enabled: canTriage }).data ?? NO_MEMBERS;
  // Not the list's `useCanCreateLabels`, which suspends on the project: the
  // inbox draws every project's rows without waiting on each one.
  const canCreateLabels = useCanIfLoaded(slug, "label.create", role);
  const createLabel = useCreateLabel(slug);
  const { onToggleLabel, onToggleAssignee } = useCardTicks(slug, members);
  return (
    <section ref={section} aria-labelledby={headingId}>
      <IssueRows>
        <IssueListHead className="justify-between">
          <div className="todou-inbox-project-line flex min-w-0 items-center">
            <h2 id={headingId} className="min-w-0">
              <Link
                to="/projects/$slug"
                params={{ slug: group.project.slug }}
                // The project's own list only: beside the inbox one of its cards
                // may be on screen, and it is the card's row that is current.
                activeOptions={{ exact: true }}
                className="todou-inbox-project flex min-w-0 items-center"
              >
                <ProjectIcon
                  project={{
                    slug: group.project.slug,
                    name: group.project.name,
                    prefix: refs.get(group.project.slug)?.prefix ?? null,
                    icon_url: group.project.icon_url,
                  }}
                  className="todou-project-icon shrink-0"
                  aria-hidden
                />
                <span className="truncate">{group.project.name}</span>
              </Link>
            </h2>
            <GroupCount count={group.items.length} />
          </div>
          <GroupUnreadButton
            total={unread}
            label={markAll.label}
            disabled={markAll.pending}
            onRead={() => {
              onMarkRead(slug, section.current);
              markAll.markAllRead();
            }}
          />
        </IssueListHead>
        <ul ref={rows} style={refWidthStyle(refWidth)}>
          {group.items.map((item) => (
            <InboxRow
              key={item.id}
              item={item}
              current={current !== null && isCard(item, current)}
              statuses={statuses}
              allLabels={allLabels}
              members={members}
              watchers={watchers?.[String(item.number)]}
              onStatus={canTriage ? onStatus : undefined}
              onToggleLabel={canTriage ? onToggleLabel : undefined}
              onCreateLabel={canCreateLabels ? createLabel : undefined}
              onToggleAssignee={canTriage ? onToggleAssignee : undefined}
            />
          ))}
        </ul>
      </IssueRows>
    </section>
  );
}

const NO_STATUSES: Status[] = [];
const NO_LABELS: Label[] = [];
const NO_MEMBERS: Member[] = [];

/**
 * The shared issue row (T-118, T-935) with the list's byline (T-962): its
 * labels, and the pickers for labels and assignees, with the time it last
 * moved at the far edge. Its project — the one thing the list's row never
 * has to name — is already the section it sits in.
 *
 * Memoized, so that a refetch of the inbox re-renders the rows it changed and
 * not the whole page (T-692). The query keeps an unchanged row's identity,
 * and every other prop is stable per group.
 */
const InboxRow = memo(function InboxRow({
  item,
  current,
  statuses,
  allLabels,
  members,
  watchers,
  onStatus,
  onToggleLabel,
  onCreateLabel,
  onToggleAssignee,
}: {
  item: InboxItem;
  current: boolean;
  statuses: readonly Status[];
  allLabels: Label[];
  members: Member[];
  watchers?: readonly Watcher[];
  onStatus?: (issueNumber: number, status: Status) => void;
  onToggleLabel?: (item: InboxItem, label: Label) => void;
  onCreateLabel?: (name: string) => Promise<Label>;
  onToggleAssignee?: (item: InboxItem, userId: number) => void;
}) {
  return (
    <IssueRow
      slug={item.project.slug}
      refPrefix={item.project.ref_prefix}
      issue={item}
      from="inbox"
      current={current}
      viewerRole={item.project.viewer_role}
      specAwaitingReview={item.pending_spec_review || specWaitsOnOthers(item)}
      mentionsYou={item.mentions_you}
      opensOnQuestion={waitsForAnswer(item)}
      status={
        <IssueRowStatus
          status={item.status}
          statuses={statuses}
          onStatus={onStatus && ((status) => onStatus(item.number, status))}
        />
      }
      labels={
        <IssueRowLabels
          issue={item}
          allLabels={allLabels}
          onToggleLabel={
            onToggleLabel && ((label) => onToggleLabel(item, label))
          }
          onCreateLabel={onCreateLabel}
        />
      }
      trailing={
        <IssueRowAssignees
          issue={item}
          members={members}
          watchers={watchers}
          onToggleAssignee={
            onToggleAssignee && ((userId) => onToggleAssignee(item, userId))
          }
          after={
            <Timestamp
              value={item.last_activity_at}
              className="todou-inbox-time"
            />
          }
        />
      }
    />
  );
});
