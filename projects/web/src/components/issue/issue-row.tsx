import { Checkbox } from "@orz/ui/components/checkbox";
import { List, ListItem } from "@orz/ui/components/list";
import { formatTimestamp, Timestamp } from "@orz/ui/components/timestamp";
import {
  formatRef,
  type IssueListItem,
  type Label,
  type Member,
  type MemberRole,
  type Status,
  type Watcher,
} from "@todou/shared";
import { clsx } from "clsx";
import { EyeIcon, TagIcon, UserPlusIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { useRefPlacement } from "@/api/prefs.ts";
import { useRefPrefix } from "@/api/references.ts";
import { useAboveLine } from "@/components/issue/above-line.ts";
import { AssigneePicker } from "@/components/issue/assignee-picker.tsx";
import {
  BlockedBadge,
  BlocksBadge,
  MentionBadge,
  QuestionBadge,
  SpecReviewBadge,
} from "@/components/issue/attention-badge.tsx";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import { LabelPicker } from "@/components/issue/label-picker.tsx";
import { MarkReadButton } from "@/components/issue/mark-read-button.tsx";
import { StatusMenu } from "@/components/issue/status-menu.tsx";
import { StatusPill, statusColor } from "@/components/issue/status-pill.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import {
  ISSUE_REF_WIDTH,
  IssueRef,
  REF_IN_TITLE,
} from "@/components/shared/issue-ref.tsx";
import { IssueTitle, untitledLine } from "@/components/shared/issue-title.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { groupWatchers } from "@/components/shared/watcher-stack.tsx";
import { actsOn } from "@/lib/acts-on.ts";
import type { CardFrom } from "@/lib/card-from.ts";
import { FOCUS_FIRST } from "@/lib/focus-keeper.ts";
import { UNANSWERED_QUESTIONS_HASH } from "@/lib/question-landing.ts";
import { pendingReminder } from "@/lib/remind-once.ts";

/**
 * What a group of rows stands in: orz's framed `List`, a groove with the rows
 * as blocks laid in it and the group's head cut into its top (T-1085). A
 * `status`, what the group holds, has its colour mixed into the groove's floor, as a board
 * column's is into its lane. In a card that is all about them the rows stand
 * on the card's face, `framed={false}`: it is their box already.
 *
 * `beside` always: a row is only ever `current` while its card stands beside
 * the list, and where the card covers the list the list is not drawn.
 */
export function IssueRows({
  status,
  framed = true,
  className,
  style,
  ...props
}: ComponentProps<"div"> & {
  status?: Pick<Status, "color">;
  framed?: boolean;
}) {
  return (
    <List
      variant="listbox"
      framed={framed}
      beside
      data-colored={status === undefined ? undefined : ""}
      className={clsx("todou-issue-rows", className)}
      style={
        status === undefined ? style : { ...statusColor(status), ...style }
      }
      {...props}
    />
  );
}

/**
 * What a row cannot do without. Everything behind an affordance is optional,
 * so a list that switches those affordances off can hand over the three facts
 * it actually has instead of inventing read state and empty label arrays.
 */
export type IssueRowIssue = Pick<IssueListItem, "id" | "number" | "title"> &
  Partial<
    Pick<
      IssueListItem,
      | "unread"
      | "unread_comments"
      | "unblocked"
      | "muted"
      | "body_preview"
      | "open_questions"
      | "spec_version"
      | "spec_review_status"
      | "blocked_by"
      | "blocks"
      | "status"
      | "spec_review_reminded"
      | "questions_reminded"
    >
  >;

/**
 * One issue row, worn by every list of cards (T-118, T-935): the project
 * list, the trash, the inbox, a user's page and a day of their calendar. It is
 * laid out alike however wide its list is (T-1118): two bands and nothing to
 * the left of them, so every row starts its title at the same edge whatever it
 * carries:
 *
 * - The title, up to two lines, and floated at the end of its first line the
 *   cluster: what waits on the reader (a question, a spec review, a mention)
 *   and the unread marker. Nothing there when nothing waits. Only the first
 *   line gives way to it; the second runs to the row's edge (T-954).
 * - The byline: the ref, the status, the block badges, the labels, then
 *   `trailing`, which the caller pushes to the far edge with `ml-auto` so it
 *   wraps as one onto a line of its own. Where the line cannot hold them all,
 *   the block badges and the labels go up as one onto the byline's first
 *   line, and the status keeps the right-hand group's line (T-990).
 *
 * Where the list can select, the row's box hangs on the row's left edge
 * (T-732, T-952), outside both bands.
 *
 * `slug` comes per row, not from a page-level context: the inbox mixes
 * projects, and every link, ref prefix and mark-read call is project-scoped.
 * The ref takes the list's width from `--issue-ref-width`, which the `<ul>`
 * sets (`useRefColumnWidth`), so what follows it lines up down the list.
 */
export function IssueRow({
  slug,
  refPrefix: knownPrefix,
  issue,
  viewerRole,
  specAwaitingReview = issue.spec_review_status === "unreviewed",
  mentionsYou = false,
  unblocked = false,
  status,
  labels,
  trailing,
  readMarker = true,
  opensOnQuestion = false,
  badges = true,
  blocked = true,
  returnAnchor = true,
  select,
  current = false,
  from,
}: {
  slug: string;
  /**
   * The project's prefix, for a list whose rows come with it (T-1091): the
   * ref is then written once, where the project's own settings are asked for
   * only after the rows have named the project.
   */
  refPrefix?: string | null;
  issue: IssueRowIssue;
  /**
   * What the viewer is in the row's project: the question and the spec are
   * drawn as waiting on them only where they can settle one (T-1094).
   */
  viewerRole?: MemberRole;
  /**
   * Whether a spec is waiting for a review. The inbox overrides the default
   * with the server's caller-aware flag, which also excludes versions the
   * viewer pushed themselves — not derivable from `spec_review_status`.
   */
  specAwaitingReview?: boolean;
  /** The viewer was @-mentioned on this card (T-373). */
  mentionsYou?: boolean;
  /**
   * Every blocker cleared and one clearing unread (T-935), for a row whose
   * `issue` does not carry the server's own `unblocked`.
   */
  unblocked?: boolean;
  /**
   * An `IssueRowStatus`, right behind the ref on the second band, or opening
   * it where the ref leads the title: the ref is as wide down the list as the
   * longest one, so every status starts at the same place (T-981). Drawn
   * whole, its dot never parted from its name (T-952).
   */
  status?: ReactNode;
  /**
   * The labels and their editor's icon, which go up with the block badges.
   * The icon is told apart by `data-label-picker`: alone it never moves.
   */
  labels?: ReactNode;
  /** The byline's right-hand group, which the caller pushes right with `ml-auto`. */
  trailing?: ReactNode;
  /** The unread marker. Off for a list with no read state. */
  readMarker?: boolean;
  /** The title opens the card on its first unanswered question (T-1177). */
  opensOnQuestion?: boolean;
  /** Open questions, spec review and mention badges. */
  badges?: boolean;
  /** Both block badges: what this card waits for, and what waits for it. */
  blocked?: boolean;
  /**
   * Whether this row is a place a returning reader can be put back on. Only
   * the list a page is *about* may claim that: a second list of the same cards
   * would offer the restorer two anchors carrying one id.
   */
  returnAnchor?: boolean;
  /**
   * The row's checkbox (T-707). The list marks the element around its rows
   * `data-selecting` so every box shows once any is checked (T-732).
   * `extend` is a shift-click.
   */
  select?: { checked: boolean; onToggle: (extend: boolean) => void };
  /**
   * This card is the one open beside the collection the row is in, or in
   * its place (T-904, T-936).
   */
  current?: boolean;
  /**
   * The collection this row is in: a click on any link in it to its card
   * opens the card in this collection (T-936, T-963). A row on any other page
   * leaves it out.
   */
  from?: CardFrom;
}) {
  const refPrefix = useRefPrefix(slug, knownPrefix);
  const refLeads = useRefPlacement("list") === "before";
  const ref = formatRef(refPrefix, issue.number);
  const returnState = useReturnLinkState();
  const acts = actsOn(viewerRole);
  const bylineRef = useRef<HTMLDivElement>(null);
  const aboveRef = useRef<HTMLDivElement>(null);
  useAboveLine(bylineRef, aboveRef);
  return (
    <ListItem asChild current={current} selected={select?.checked ?? false}>
      <li
        // The anchor a returning reader is put back on (T-407). The database id
        // rather than the number, because a move rewrites the number and the
        // remembered anchor would then name a different card — or none.
        data-return-id={returnAnchor ? String(issue.id) : undefined}
        data-card-id={issue.id}
        data-sweep-key={select ? issue.number : undefined}
        // For a skin: here the marker at the row's end says it.
        data-unread={
          issue.unread || (issue.unread_comments ?? 0) > 0 ? "" : undefined
        }
        className="todou-issue-row relative"
      >
        {select && (
          // The label is the hit area; where it stands is `issue-row.css`'s.
          <label
            htmlFor={`issue-select-${issue.id}`}
            data-sweep-start=""
            className="todou-issue-row-select-area touch:hidden"
          >
            <Checkbox
              id={`issue-select-${issue.id}`}
              aria-label={`select ${ref}`}
              checked={select.checked}
              // onClick rather than onCheckedChange: only the click carries
              // shiftKey, and it fires for Space as well.
              onClick={(e) => select.onToggle(e.shiftKey)}
              className="todou-issue-row-select"
            />
          </label>
        )}
        <div className="todou-issue-row-band wrap-anywhere">
          {/* The clamp's one child, so the float is a child of a plain block
            whatever an engine makes of a `-webkit-box`'s children: an
            implementation that lays each of them out as a box of its own
            would give the cluster a line to itself. */}
          <div className="todou-issue-row-line">
            {/* Floated, so only the line it stands on gives way to it: the
              title's second line runs on beneath it to the row's edge
              (T-954). A float sits beside the text that follows it, so the
              cluster comes before the title link in the document, and a
              reader or Tab reaches it first. As tall as the title's line,
              whatever text size the list sets, so it centres on that line and
              keeps to it. Empty, it is not drawn at all. */}
            <span className="todou-issue-row-cluster flex items-center empty:hidden">
              {badges && (issue.open_questions ?? 0) > 0 && (
                <QuestionBadge
                  slug={slug}
                  issueNumber={issue.number}
                  count={issue.open_questions ?? 0}
                  from={from}
                  quiet={!acts.answers || issue.questions_reminded}
                />
              )}
              {badges && specAwaitingReview && (
                <SpecReviewBadge
                  slug={slug}
                  issueNumber={issue.number}
                  version={issue.spec_version ?? null}
                  from={from}
                  quiet={!acts.reviews || issue.spec_review_reminded}
                />
              )}
              {badges && mentionsYou && <MentionBadge />}
              {readMarker && (
                <MarkReadButton
                  slug={slug}
                  number={issue.number}
                  unread={issue.unread ?? false}
                  unreadComments={issue.unread_comments ?? 0}
                  muted={issue.muted ?? null}
                  unblocked={issue.unblocked ?? unblocked}
                  reminder={pendingReminder(issue, {
                    spec: acts.reviews && specAwaitingReview,
                    questions: acts.answers,
                  })}
                />
              )}
            </span>
            {/* A plain block, which the float reaches into, so the link still
              takes the band's whole width; an untitled card's `truncate`
              makes it a formatting context of its own instead, and its one
              line stops short of the cluster. */}
            <CardLink
              slug={slug}
              number={issue.number}
              from={from}
              {...(opensOnQuestion && {
                hash: UNANSWERED_QUESTIONS_HASH,
                hashScrollIntoView: false,
                // Its row is still the open card's.
                downPage: false,
              })}
              state={returnState}
              aria-current={current ? "page" : undefined}
              className={clsx("todou-issue-row-title", untitledLine(issue))}
              {...FOCUS_FIRST}
            >
              {refLeads && (
                <>
                  <IssueRef
                    slug={slug}
                    number={issue.number}
                    refPrefix={knownPrefix}
                    className={clsx(
                      ISSUE_REF_WIDTH,
                      "inline-block",
                      REF_IN_TITLE,
                    )}
                  />{" "}
                </>
              )}
              <IssueTitle item={issue} />
            </CardLink>
          </div>
        </div>
        <div ref={bylineRef} className="todou-issue-row-byline empty:hidden">
          {!refLeads && (
            <IssueRef
              slug={slug}
              number={issue.number}
              refPrefix={knownPrefix}
              className={clsx("todou-issue-row-ref", ISSUE_REF_WIDTH)}
            />
          )}
          {status}
          {(blocked || labels !== undefined) && (
            // After the status in the document, so a status that opens the
            // byline is still its first child and keeps its pull-back.
            // `above-line.ts` says when it goes up.
            <div ref={aboveRef} className="todou-issue-row-above">
              {blocked && (
                <>
                  <BlockedBadge
                    slug={slug}
                    blockedBy={issue.blocked_by ?? []}
                  />
                  <BlocksBadge slug={slug} blocks={issue.blocks ?? []} />
                </>
              )}
              {labels}
            </div>
          )}
          {trailing}
        </div>
      </li>
    </ListItem>
  );
}

/**
 * How far a status menu that opens the byline reaches back into the row's
 * padding, so that its dot stands on the title's left edge as a bare status's
 * does: orz's `xs` button's `px-2`, which this follows. Behind the ref it stays
 * put, where pulling back would lay the button's hover on the ref.
 */
const MENU_LEADS = "first:-ml-2";

/**
 * A row's status, for `IssueRow`'s `status`: the status menu where the
 * viewer may move the card, the bare status where not. Rows hand this over
 * rather than a `StatusPill` of their own, so a status is drawn in this file
 * whatever list the row stands in.
 */
export function IssueRowStatus({
  status,
  statuses,
  onStatus,
  className,
}: {
  status: Status;
  /**
   * `todou-issue-row-status--tone-muted` on the user page and a calendar day,
   * which only report.
   */
  className?: string;
} & (
  | { statuses?: undefined; onStatus?: undefined }
  | {
      statuses: readonly Status[];
      /** Absent where the viewer may not move the card. */
      onStatus?: (status: Status) => void;
    }
)) {
  const menu = onStatus !== undefined && statuses !== undefined;
  return (
    <span
      className={clsx(
        "todou-issue-row-status max-w-full shrink-0",
        menu && MENU_LEADS,
        className,
      )}
    >
      {menu ? (
        <StatusMenu status={status} statuses={statuses} onStatus={onStatus} />
      ) : (
        <StatusPill status={status} />
      )}
    </span>
  );
}

/**
 * What closes a row in a list that spans projects: where the card lives.
 *
 * One component rather than one spelling per list, because the user page's
 * two lists stand in the same slot — picking a day on the calendar swaps that
 * day's cards in for "Their cards" — and two orderings of these same things
 * would read as the rows themselves changing shape when a day is picked.
 *
 * None of it is drawn on a phone. The project is hidden there instead of
 * shrunk, because what is left of a name at phone width is a letter and a
 * half. The time goes with it: it left a day's titles about seven letters at
 * 390px (T-864), and without it a day's rows on a phone are the same shape as
 * "Their cards".
 *
 * The group does not shrink, and the project name is capped rather than left
 * to take whatever the name happens to be: the row's flexible space belongs
 * to the title, and a shrinkable group divides it in proportion instead, which
 * on a long title cut `Refract Engine` down to `F`. What the cap gives up is
 * the tail of an unusually long name; the title keeps the room.
 */
export function IssueRowProjectTrailing({
  project,
  activeAt,
}: {
  project: {
    slug: string;
    name: string;
    prefix: string | null;
    icon_url?: string | null;
  };
  /**
   * Last activity, for the list whose group is a day rather than a person.
   * Written as the time alone, since the group's heading already names the
   * day: the instant has to fall on that day in the zone of the nearest
   * `TimestampProvider`.
   */
  activeAt?: string;
}) {
  return (
    <span className="todou-issue-row-project flex shrink-0 items-center">
      <span className="todou-issue-row-project-name flex max-w-40 items-center max-sm:hidden">
        <ProjectIcon
          project={project}
          className="todou-project-icon shrink-0"
          aria-hidden
        />
        {/* No `min-w-0`: `truncate` brings `overflow-hidden`, which already
            resolves this flex item's `min-width: auto` to 0. */}
        <span className="truncate">{project.name}</span>
      </span>
      {activeAt && (
        // As wide as the widest time the reader's locale writes, the text
        // right-aligned: a time only as wide as itself (1:06 AM, 10:48 PM)
        // moved the project left and right from row to row.
        // The widest times are laid invisibly in the same cell as
        // pseudo-elements, so they are not text anyone can select, find or
        // hear. The zone does not matter to a width, so they are written in
        // UTC; the locale is the reader's, as the list's provider leaves it.
        <span
          data-widest-am={formatTimestamp(WIDEST_TIMES[0], "time", UTC)}
          data-widest-pm={formatTimestamp(WIDEST_TIMES[1], "time", UTC)}
          className="todou-issue-row-project-time inline-grid shrink-0 justify-items-end before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-widest-am)] after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-widest-pm)] max-sm:hidden"
        >
          <Timestamp
            value={activeAt}
            format="time"
            className="col-start-1 row-start-1"
          />
        </span>
      )}
    </span>
  );
}

/** A two-digit hour in each half of the day: as wide as a time gets. */
const WIDEST_TIMES = ["2000-01-01T10:58:00Z", "2000-01-01T22:58:00Z"];
const UTC = { timeZone: "UTC" };

/**
 * The labels of the project list's rows and the inbox's (T-962), and the
 * icon that edits them where the viewer may, for `IssueRow`'s `labels`. Split
 * from the row so pages that only report pay for none of the mutation
 * machinery.
 */
export function IssueRowLabels({
  issue,
  allLabels,
  onToggleLabel,
  onCreateLabel,
}: {
  issue: Pick<IssueListItem, "labels">;
  /** What the label menu offers; only read with `onToggleLabel`. */
  allLabels: Label[];
  /** Absent where the viewer may not label; the chips stay as display. */
  onToggleLabel?: (label: Label) => void;
  onCreateLabel?: (name: string) => Promise<Label>;
}) {
  return (
    <>
      <LabelChips labels={issue.labels} />
      {onToggleLabel && (
        <LabelPicker
          allLabels={allLabels}
          selected={issue.labels}
          onToggle={onToggleLabel}
          onCreate={onCreateLabel}
          trigger={
            <MetaEditButton
              label="Edit labels"
              icon={<TagIcon />}
              data-label-picker=""
            />
          }
        />
      )}
    </>
  );
}

/**
 * The far edge of the project list's rows and the inbox's, for `IssueRow`'s
 * `trailing`: the icon that edits the assignees, then their avatars and the
 * watchers' (T-536, T-540), then `after`.
 */
export function IssueRowAssignees({
  issue,
  members,
  onToggleAssignee,
  watchers,
  after,
}: {
  issue: Pick<IssueListItem, "assignees">;
  /** What the assignee menu offers; only read with `onToggleAssignee`. */
  members?: Member[];
  /** Absent where the viewer may not assign; the avatars stay as display. */
  onToggleAssignee?: (userId: number) => void;
  /** This card's card-level watchers (T-540); the user page passes none. */
  watchers?: readonly Watcher[];
  /** After the avatars, at the row's far edge: the inbox's time (T-962). */
  after?: ReactNode;
}) {
  const hasAvatars = issue.assignees.length > 0 || (watchers?.length ?? 0) > 0;
  return (
    // `ml-auto` rather than a spacer keeps the group on the right edge when
    // it wraps to its own line, as on a board card.
    <span className="todou-issue-row-assignees flex items-center">
      {onToggleAssignee && (
        <AssigneePicker
          members={members ?? []}
          selectedIds={issue.assignees.map((user) => user.id)}
          onToggle={onToggleAssignee}
          trigger={
            <MetaEditButton
              label="Edit assignees"
              icon={<UserPlusIcon />}
              className={clsx(hasAvatars && "mr-1")}
            />
          }
        />
      )}
      <AssigneesAndWatchers issue={issue} watchers={watchers} />
      {after}
    </span>
  );
}

/**
 * The avatars of a row's assignee group (T-540). A watching assignee gets
 * the live dot on the avatar it already has; watchers nobody assigned follow
 * behind an eye that stays visible, because the edit icon ahead of the
 * assignees shows only under a pointer and cannot separate the two groups.
 */
export function AssigneesAndWatchers({
  issue,
  watchers = [],
}: {
  issue: Pick<IssueListItem, "assignees">;
  watchers?: readonly Watcher[];
}) {
  // The watcher's copy of the account wins: the feed refetches it when the
  // account is renamed or changes avatar, and nothing refetches the list's
  // (T-571). Without it the live dot sits on the old avatar while the
  // toolbar's stack already shows the new one.
  const watching = new Map(
    watchers.map((watcher) => [watcher.user.id, watcher.user]),
  );
  const assigned = new Set(issue.assignees.map((user) => user.id));
  const others = groupWatchers(watchers).filter(
    (group) => !assigned.has(group.user.id),
  );
  return (
    <>
      {issue.assignees.map((user) => (
        <UserChip
          key={user.id}
          user={watching.get(user.id) ?? user}
          compact
          live={watching.has(user.id)}
        />
      ))}
      {others.length > 0 && (
        <>
          <EyeIcon
            aria-hidden
            className={clsx(
              "todou-quiet-icon shrink-0",
              issue.assignees.length > 0 && "ml-1",
            )}
          />
          {others.map((group) => (
            <UserChip key={group.user.id} user={group.user} compact live />
          ))}
        </>
      )}
    </>
  );
}

/**
 * The 14px icon that opens a picker from a list row or a board card. Props
 * are spread because Radix's `asChild` hands its trigger the handlers, ref
 * and open state that way. The hit area grows past the icon through a
 * pseudo-element, so a finger gets a target without the line growing.
 */
export function MetaEditButton({
  label,
  icon,
  className,
  ...props
}: ComponentProps<"button"> & { label: string; icon: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={clsx(
        "todou-meta-edit relative flex",
        "after:absolute after:-inset-1.5 pointer-coarse:after:-inset-2.5",
        className,
      )}
      {...props}
    >
      {icon}
    </button>
  );
}
