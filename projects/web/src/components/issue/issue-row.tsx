import { cn } from "@orz/ui";
import { formatTimestamp, Timestamp } from "@orz/ui/components/timestamp";
import { Link } from "@tanstack/react-router";
import {
  formatRef,
  type IssueListItem,
  type Label,
  type Member,
  type Status,
  type Watcher,
} from "@todou/shared";
import { EyeIcon, TagIcon, UserPlusIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { useRefPlacement } from "@/api/prefs.ts";
import { useRefPrefix } from "@/api/references.ts";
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
import { StatusDot, StatusPill } from "@/components/issue/status-pill.tsx";
import { ISSUE_REF_WIDTH, IssueRef } from "@/components/shared/issue-ref.tsx";
import { IssueTitle, untitledLine } from "@/components/shared/issue-title.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { groupWatchers } from "@/components/shared/watcher-stack.tsx";

/**
 * The card a list page's group of rows stands in (T-883): the rows run edge to
 * edge under its header, and keep the page's reading size, where a card would
 * set them in its smaller UI text.
 */
export const ISSUE_ROWS_CARD = "gap-0 py-0 text-base";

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
    >
  >;

/**
 * One issue row, worn by every list of cards (T-118, T-935): the project
 * list, the trash, the inbox, a user's page and a day of their calendar. Two
 * bands and no column to the left of them, so every row starts its title at
 * the same edge whatever it carries:
 *
 * - The title, up to two lines, and closing its first line the cluster: what
 *   waits on the reader (a question, a spec review, a mention) and the unread
 *   marker. Nothing there when nothing waits.
 * - The byline: the status's dot, the ref, the block badges, then `byline`,
 *   whose right-hand group the caller pushes to the far edge with `ml-auto`
 *   so it wraps as one onto a line of its own.
 *
 * The dot is the row's checkbox where the list can select (T-732): the box
 * replaces it while the pointer is on the row, the box has the focus, the
 * row is checked, or anything in the list is.
 *
 * `slug` comes per row, not from a page-level context: the inbox mixes
 * projects, and every link, ref prefix and mark-read call is project-scoped.
 * The ref takes the list's width from `--issue-ref-width`, which the `<ul>`
 * sets (`useRefColumnWidth`), so what follows it lines up down the list.
 */
export function IssueRow({
  slug,
  issue,
  status,
  specAwaitingReview = issue.spec_review_status === "unreviewed",
  mentionsYou = false,
  unblocked = false,
  byline,
  readMarker = true,
  badges = true,
  blocked = true,
  returnAnchor = true,
  select,
  current = false,
}: {
  slug: string;
  issue: IssueRowIssue;
  /** The dot that opens the byline. Absent, the byline opens with the ref. */
  status?: Pick<Status, "name" | "color">;
  /**
   * Whether a spec is waiting on the viewer. The inbox overrides the default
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
  /** What follows the block badges on the second band. */
  byline?: ReactNode;
  /** The unread marker. Off for a list with no read state. */
  readMarker?: boolean;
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
   * The row's checkbox (T-707), in the status dot's cell. `selecting` is the
   * list having anything checked, which shows every row's box (T-732).
   * `extend` is a shift-click.
   */
  select?: {
    checked: boolean;
    onToggle: (extend: boolean) => void;
    selecting: boolean;
  };
  /**
   * This card is the one open beside the list (T-904): the home page's inbox
   * row whose card fills the column to its right.
   */
  current?: boolean;
}) {
  const refPrefix = useRefPrefix(slug);
  const refLeads = useRefPlacement("list") === "before";
  const ref = formatRef(refPrefix, issue.number);
  const returnState = useReturnLinkState();
  const [hovered, setHovered] = useState(false);
  const selectId = `issue-select-${issue.id}`;
  return (
    <li
      // The anchor a returning reader is put back on (T-407). The database id
      // rather than the number, because a move rewrites the number and the
      // remembered anchor would then name a different card — or none.
      data-return-id={returnAnchor ? String(issue.id) : undefined}
      data-sweep-key={select ? issue.number : undefined}
      data-current={current ? "" : undefined}
      // A finger on the row is no hover: touch gets no box (T-732).
      onPointerEnter={
        select ? (e) => setHovered(e.pointerType !== "touch") : undefined
      }
      onPointerLeave={select ? () => setHovered(false) : undefined}
      className={cn(
        "group/row relative border-b px-3.5 py-2.5 transition-colors last:border-0 hover:bg-muted/50",
        select?.checked && "bg-primary/10 hover:bg-primary/10",
        // The open item's look, as a table wears its current row.
        current && "bg-accent text-accent-foreground state-cue hover:bg-accent",
      )}
    >
      <div className="flex items-start gap-2">
        <Link
          to="/projects/$slug/issues/$number"
          params={{ slug, number: String(issue.number) }}
          state={returnState}
          aria-current={current ? "page" : undefined}
          className={cn(
            "line-clamp-2 min-w-0 flex-1 font-medium wrap-anywhere hover:underline",
            untitledLine(issue),
          )}
        >
          {refLeads && (
            <>
              <IssueRef
                slug={slug}
                number={issue.number}
                className={cn(ISSUE_REF_WIDTH, "inline-block font-normal")}
              />{" "}
            </>
          )}
          <IssueTitle item={issue} />
        </Link>
        {/* As tall as the title's line, whatever text size the list sets,
            so the cluster centres on that line and a row with one is no
            taller than a row without. Empty, it is not drawn at all, so the
            title runs to the row's edge instead of stopping a gap short of
            nothing. */}
        <span className="flex h-lh shrink-0 items-center gap-1 empty:hidden">
          {badges && (issue.open_questions ?? 0) > 0 && (
            <QuestionBadge
              slug={slug}
              issueNumber={issue.number}
              count={issue.open_questions ?? 0}
            />
          )}
          {badges && specAwaitingReview && (
            <SpecReviewBadge
              slug={slug}
              issueNumber={issue.number}
              version={issue.spec_version ?? null}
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
            />
          )}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
        {status &&
          (select ? (
            // The label is the hit area: 24px square around the 16px cell,
            // reaching 4px to each side, short of the ref 8px along.
            <label
              htmlFor={selectId}
              data-sweep-start=""
              className="-m-1 flex cursor-pointer p-1 touch:pointer-events-none"
            >
              <StatusDot
                status={status}
                select={{
                  id: selectId,
                  checked: select.checked,
                  revealed: hovered || select.selecting,
                  label: `select ${ref}`,
                  onClick: (e) => select.onToggle(e.shiftKey),
                }}
              />
            </label>
          ) : (
            <StatusDot status={status} />
          ))}
        {!refLeads && (
          <IssueRef
            slug={slug}
            number={issue.number}
            className={ISSUE_REF_WIDTH}
          />
        )}
        {blocked && (
          <>
            <BlockedBadge slug={slug} blockedBy={issue.blocked_by ?? []} />
            <BlocksBadge slug={slug} blocks={issue.blocks ?? []} />
          </>
        )}
        {byline}
      </div>
    </li>
  );
}

/**
 * What closes a row in a list that spans projects: what the card is doing,
 * and where it lives.
 *
 * One component rather than one spelling per list, because the user page's
 * two lists stand in the same slot — picking a day on the calendar swaps that
 * day's cards in for "Their cards" — and two orderings of these same three
 * things would read as the rows themselves changing shape when a day is
 * picked.
 *
 * The status is its name alone: the row's byline opens with its dot (T-935).
 * It survives the phone; the project is hidden there instead of
 * shrunk, because what is left of a name at phone width is a letter and a
 * half. The time goes with it: beside the pill it left a day's titles about
 * seven letters at 390px (T-864), and without it a day's rows on a phone are
 * the same shape as "Their cards".
 *
 * The group does not shrink, and the project name is capped rather than left
 * to take whatever the name happens to be: the row's flexible space belongs
 * to the title, and a shrinkable group divides it in proportion instead, which
 * on a long title cut `Refract Engine` down to `F`. What the cap gives up is
 * the tail of an unusually long name; the title keeps the room.
 */
export function IssueRowProjectTrailing({
  status,
  project,
  activeAt,
}: {
  status: Pick<Status, "name" | "color">;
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
    <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
      <StatusPill status={status} dot={false} />
      <span className="flex max-w-40 items-center gap-2 max-sm:hidden">
        <ProjectIcon
          project={project}
          className="size-5 shrink-0"
          aria-hidden
        />
        {/* No `min-w-0`: `truncate` brings `overflow-hidden`, which already
            resolves this flex item's `min-width: auto` to 0. */}
        <span className="truncate">{project.name}</span>
      </span>
      {activeAt && (
        // As wide as the widest time the reader's locale writes, the text
        // right-aligned: a time only as wide as itself (1:06 AM, 10:48 PM)
        // moved the status and the project left and right from row to row.
        // The widest times are laid invisibly in the same cell as
        // pseudo-elements, so they are not text anyone can select, find or
        // hear. The zone does not matter to a width, so they are written in
        // UTC; the locale is the reader's, as the list's provider leaves it.
        <span
          data-widest-am={formatTimestamp(WIDEST_TIMES[0], "time", UTC)}
          data-widest-pm={formatTimestamp(WIDEST_TIMES[1], "time", UTC)}
          className="inline-grid shrink-0 justify-items-end tabular-nums before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-widest-am)] after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-widest-pm)] max-sm:hidden"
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
 * The project list's byline: labels, then at the far edge the assignees and
 * the status menu, its name without the dot the byline opens with (T-935).
 * Split from the row so pages that only report pay for none of the mutation
 * machinery; the inbox takes just the avatars and the status menu (T-561).
 */
export function IssueRowMeta({
  issue,
  statuses,
  allLabels,
  members,
  onStatus,
  onToggleLabel,
  onCreateLabel,
  onToggleAssignee,
  watchers,
}: {
  issue: IssueListItem;
  statuses: Status[];
  allLabels: Label[];
  /** What the assignee menu offers; only read with `onToggleAssignee`. */
  members?: Member[];
  /** Absent where the viewer may not assign; the avatars stay as display. */
  onToggleAssignee?: (userId: number) => void;
  onStatus: (status: Status) => void;
  onToggleLabel: (label: Label) => void;
  onCreateLabel?: (name: string) => Promise<Label>;
  /** This card's card-level watchers (T-540); the user page passes none. */
  watchers?: readonly Watcher[];
}) {
  const hasAvatars = issue.assignees.length > 0 || (watchers?.length ?? 0) > 0;
  return (
    <>
      <LabelChips labels={issue.labels} />
      <LabelPicker
        allLabels={allLabels}
        selected={issue.labels}
        onToggle={onToggleLabel}
        onCreate={onCreateLabel}
        trigger={
          <MetaEditButton
            label="Edit labels"
            icon={<TagIcon className="size-3.5" />}
          />
        }
      />
      {/* The icon leads the avatars (T-536), and the status closes the row,
          as the inbox's does. `ml-auto` rather than a spacer keeps the group
          on the right edge when it wraps to its own line, as on a board
          card. */}
      <span className="ml-auto flex items-center gap-1">
        {onToggleAssignee && (
          <AssigneePicker
            members={members ?? []}
            selectedIds={issue.assignees.map((user) => user.id)}
            onToggle={onToggleAssignee}
            trigger={
              <MetaEditButton
                label="Edit assignees"
                icon={<UserPlusIcon className="size-3.5" />}
                className={cn(hasAvatars && "mr-1")}
              />
            }
          />
        )}
        <AssigneesAndWatchers issue={issue} watchers={watchers} />
        <StatusMenu
          status={issue.status}
          statuses={statuses}
          onStatus={onStatus}
          dot={false}
        />
      </span>
    </>
  );
}

/**
 * The avatars of a row's assignee group (T-540). A watching assignee gets
 * the live dot on the avatar it already has; watchers nobody assigned follow
 * behind an eye that stays visible, because the edit icon ahead of the
 * assignees is hover-only on the board and cannot separate the two groups.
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
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground",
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
      className={cn(
        "relative flex cursor-pointer text-muted-foreground hover:text-foreground",
        "after:absolute after:-inset-1.5 pointer-coarse:after:-inset-2.5",
        className,
      )}
      {...props}
    >
      {icon}
    </button>
  );
}
