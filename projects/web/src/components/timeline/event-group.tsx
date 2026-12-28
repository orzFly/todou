import { Button } from "@orz/ui/components/button";
import { formatTimestamp } from "@orz/ui/components/timestamp";
import { type Label, sortLabels, type TimelineEvent } from "@todou/shared";
import { clsx } from "clsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  AttachmentEventLink,
  attachmentIcon,
} from "@/components/issue/attachment-list.tsx";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import { StatusPill } from "@/components/issue/status-pill.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { EventHeadRow } from "@/components/timeline/event-head-row.tsx";
import {
  blockEnd,
  blockVerb,
  type EventRenderContext,
  EventRow,
  IN_SENTENCE,
  iconForEvent,
  referenceSource,
  resolvedAnnotations,
  useEventRenderContext,
} from "@/components/timeline/event-row.tsx";
import {
  type CollapsedFamily,
  type GroupFold,
  isBlockFamily,
  type MergeFamily,
  netAssignees,
  netStatusChain,
  rendersAsList,
} from "@/components/timeline/group-events.ts";
import {
  underSentence,
  useRunPlace,
} from "@/components/timeline/timeline-run.tsx";
import {
  type EventEntities,
  type ResolvedUser,
  resolveLabel,
  resolveStatus,
  resolveUser,
  useEventEntities,
} from "@/components/timeline/use-event-entities.ts";
import { eventAnchor } from "@/lib/timeline-anchors.ts";

/**
 * Opens and closes what a group header holds: its rows, its folded
 * references, its hidden spec comments. A button, with the chevron saying
 * which way it goes, sized and given its touch target by orz.
 */
function GroupToggle({
  open,
  onToggle,
  testId,
  children,
}: {
  open: boolean;
  onToggle?: () => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      aria-expanded={open}
      onClick={onToggle}
      className="todou-quiet-button todou-event-group-toggle -my-1 align-middle sm:my-0 sm:self-center"
      data-testid={testId}
    >
      {children}
      {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
    </Button>
  );
}

type ListRow = {
  key: string | number;
  /** The `#event-N` target, on the one row that stands for that event. */
  id?: string;
  /** The row's own timestamp, which survives as its tooltip. */
  title?: string;
  node: ReactNode;
};

/** Collapsed summary: the rich node for the row, and where the row cuts it
    short, a plain-text mirror for the tooltip (the EventRow pattern). A
    sentence that names what something went from and to is not cut: its end is
    the news in it (T-1097). `icon` is for the families whose sentence and
    whose first event can disagree. */
type Summary = {
  node: ReactNode;
  text?: string;
  dim?: boolean;
  icon?: ReactNode;
};

/** Chips carry their own gaps only inside a flex box; the summary row is
    inline text flow, so the list needs one of its own. */
const ChipRow = ({ children }: { children: ReactNode }) => (
  <span className="todou-event-group-chips inline-flex flex-wrap items-center align-middle">
    {children}
  </span>
);

/** The same for a sentence that wraps, which from sm up is a flex box itself
    and breaks between these. */
const StatusRow = ({ children }: { children: ReactNode }) => (
  <span className="todou-event-group-chips inline-flex flex-wrap items-center align-middle sm:contents">
    {children}
  </span>
);

/** Names follow the sentence baseline; badge-like status and label chips stay centered. */
const AssigneeRow = ({ children }: { children: ReactNode }) => (
  <span className="todou-event-group-names inline-flex flex-wrap items-baseline align-baseline sm:contents">
    {children}
  </span>
);

/** What an arrow leaves, and the arrow: one piece where the line breaks, so
    that the arrow stays with it, and a name as wide as the line is cut. */
const From = ({ children }: { children: ReactNode }) => (
  <span className="todou-event-group-from contents sm:inline-flex sm:max-w-full sm:min-w-0 sm:items-baseline">
    {children}
  </span>
);

/** A label toggled twice in one run would otherwise repeat, keys and all. */
const distinct = (labels: Label[]): Label[] => [
  ...new Map(labels.map((l) => [l.id, l])).values(),
];

/** An assignee as a chip, or as the bare `@login` resolveUser degrades to
    for someone the project no longer knows. */
const UserFace = ({ face }: { face: ResolvedUser }) =>
  face.user ? (
    <UserChip user={face.user} nameClassName={IN_SENTENCE} />
  ) : (
    <span className={IN_SENTENCE}>{face.text}</span>
  );

function summarize(
  family: CollapsedFamily,
  events: TimelineEvent[],
  entities: EventEntities,
): Summary {
  switch (family) {
    case "status": {
      const chain = netStatusChain(events);
      // A noop chain has no net transition worth printing — show the full
      // path instead, dimmed, so the reader can skip it at a glance (T-92).
      const path = chain.isNoop
        ? [chain.net.from, ...chain.hops.map((h) => h.to)]
        : [chain.net.from, chain.net.to];
      const faces = path.map((end) => resolveStatus(end, entities.statusById));
      return {
        node: (
          <>
            {"moved "}
            <StatusRow>
              {faces.map((face, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a chain may revisit a status
                <From key={i}>
                  <StatusPill status={face} />
                  {i < faces.length - 1 && "→"}
                </From>
              ))}
            </StatusRow>
          </>
        ),
        dim: chain.isNoop,
      };
    }
    case "labels": {
      // Sorted here as well as in LabelChips so the plain-text summary names
      // the labels in the order the chips draw them.
      const labels = (type: TimelineEvent["event_type"]) =>
        sortLabels(
          distinct(
            events
              .filter((e) => e.event_type === type)
              .map((e) => resolveLabel(e.payload.label, entities.labelById)),
          ),
        );
      const added = labels("label_added");
      const removed = labels("label_removed");
      const phrase = (verb: string, list: Label[]) =>
        `${verb} label${list.length === 1 ? "" : "s"} `;
      const names = (list: Label[]) => list.map((l) => l.name).join(", ");
      return {
        node: (
          <>
            {added.length > 0 && (
              <>
                {phrase("added", added)}
                <ChipRow>
                  <LabelChips labels={added} />
                </ChipRow>
              </>
            )}
            {added.length > 0 && removed.length > 0 && " · "}
            {removed.length > 0 && (
              <>
                {phrase("removed", removed)}
                <ChipRow>
                  <LabelChips labels={removed} />
                </ChipRow>
              </>
            )}
          </>
        ),
        text: [
          added.length > 0 ? phrase("added", added) + names(added) : null,
          removed.length > 0
            ? phrase("removed", removed) + names(removed)
            : null,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "assignees": {
      const chain = netAssignees(events);
      // A run that cancels out has no net assignment to print, so it prints
      // the whole gesture dimmed, as a noop status chain does.
      const shown = chain.isNoop ? chain.touched : chain.net;
      const faces = (users: unknown[]) =>
        users.map((user) => resolveUser(user, entities.memberById));
      const added = faces(shown.added);
      const removed = faces(shown.removed);
      const [to] = added;
      const [from] = removed;
      if (!chain.isNoop && added.length === 1 && removed.length === 1) {
        if (to && from) {
          return {
            node: (
              <>
                {"reassigned "}
                <AssigneeRow>
                  <From>
                    <UserFace face={from} />
                    {"→"}
                  </From>
                  <UserFace face={to} />
                </AssigneeRow>
              </>
            ),
            icon: <UserPlusIcon className="todou-event-icon" />,
          };
        }
      }
      const half = (verb: string, list: ResolvedUser[]) =>
        list.length === 0 ? null : (
          <>
            {`${verb} `}
            <AssigneeRow>
              {list.map((face, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two payloads may name the same ghost
                <UserFace key={i} face={face} />
              ))}
            </AssigneeRow>
          </>
        );
      const netIcon =
        added.length > 0 ? (
          <UserPlusIcon className="todou-event-icon" />
        ) : (
          <UserMinusIcon className="todou-event-icon" />
        );
      return {
        node: (
          <>
            {half("assigned", added)}
            {added.length > 0 && removed.length > 0 && " · "}
            {half("unassigned", removed)}
          </>
        ),
        dim: chain.isNoop,
        icon: chain.isNoop ? undefined : netIcon,
      };
    }
  }
}

/**
 * One render unit for a merged run (T-92). Status, label and assignment runs
 * collapse to a summary row with an expander; the list families keep every
 * event visible as a block list (T-99, T-369) — nothing to expand.
 */
export function EventGroup({
  family,
  events,
  slug,
  issueNumber,
  anchorEventId,
  folded,
  undoneBy,
  onToggleFold,
}: {
  family: MergeFamily;
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
  /** Parsed `#event-N` target currently in the URL hash, if any. */
  anchorEventId?: number;
  /** What this group's block events took off the timeline (T-598). */
  folded?: GroupFold;
  /** A round trip's removes, by the add each one undid (T-613). */
  undoneBy?: Map<number, TimelineEvent>;
  onToggleFold?: () => void;
}) {
  if (rendersAsList(family)) {
    if (isBlockFamily(family)) {
      return (
        <BlockGroup
          events={events}
          slug={slug}
          issueNumber={issueNumber}
          folded={folded}
          undoneBy={family === "block_round_trip" ? undoneBy : undefined}
          toggle={
            folded && <FoldToggle folded={folded} onToggle={onToggleFold} />
          }
        />
      );
    }
    if (family === "attachments") {
      return (
        <AttachmentsGroup
          events={events}
          slug={slug}
          issueNumber={issueNumber}
        />
      );
    }
    if (family === "attachments_deleted") {
      return (
        <DeletedAttachmentsGroup
          events={events}
          slug={slug}
          issueNumber={issueNumber}
        />
      );
    }
    if (family === "spec_resolved") {
      return (
        <SpecResolvedGroup
          events={events}
          slug={slug}
          issueNumber={issueNumber}
          anchorEventId={anchorEventId}
        />
      );
    }
    return (
      <ReferencedGroup events={events} slug={slug} issueNumber={issueNumber} />
    );
  }
  return (
    <CollapsedGroup
      family={family}
      events={events}
      slug={slug}
      issueNumber={issueNumber}
      anchorEventId={anchorEventId}
    />
  );
}

/**
 * GitHub's "This was referenced" shape (T-99): a header naming the actor
 * once, then one always-visible line per event — long content wraps instead
 * of truncating. A lone event renders this exact way too (groupTimeline
 * emits singles of these families as groups), so there is no second
 * rendering path. The `#event-N` anchors sit on the list rows themselves,
 * so deep links land without any expansion; each row's created_at survives
 * only as its tooltip.
 *
 * Every family that renders as a list shares this one component rather than
 * a copied skeleton, which is what keeps "one per line" from growing several
 * slightly different faces.
 */
function ListGroup({
  events,
  slug,
  issueNumber,
  headline,
  rows,
  toggle,
  dim,
}: {
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
  /** The header's sentence, in the family's own words. */
  headline: ReactNode;
  /** Faded as a noop status chain is: the group changed nothing. */
  dim?: boolean;
  /** A control left of the timestamp, where a collapsed group keeps its own. */
  toggle?: ReactNode;
  /**
   * Built by the caller rather than mapped from `events`: a resolve call
   * settles several annotations, and each of those is a row.
   */
  rows: ListRow[];
}) {
  const place = useRunPlace();
  const first = events[0];
  if (!first) return null;

  return (
    <div
      data-testid="event-group"
      data-dim={dim ? "" : undefined}
      className="todou-event-group"
    >
      <EventHeadRow
        icon={iconForEvent(first)}
        actor={{ user: first.actor, context: first.agent_context }}
        toggle={toggle || undefined}
        time={{
          at: first.created_at,
          link: { slug, issueNumber, hash: eventAnchor(first.id) },
        }}
      >
        {headline}
      </EventHeadRow>
      <ul className={clsx("todou-event-group-list", underSentence(place))}>
        {rows.map((row) => (
          <li
            key={row.key}
            id={row.id}
            title={row.title}
            className="todou-event-group-item wrap-anywhere"
          >
            {row.node}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReferencedGroup({
  events,
  slug,
  issueNumber,
}: {
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
}) {
  const ctx = useEventRenderContext(slug, issueNumber);
  return (
    <ListGroup
      events={events}
      slug={slug}
      issueNumber={issueNumber}
      headline={
        <>
          referenced {events.length} time{events.length === 1 ? "" : "s"}
        </>
      }
      rows={events.map((event) => ({
        key: event.id,
        id: eventAnchor(event.id),
        title: formatTimestamp(event.created_at),
        node: referenceSource(event, ctx).node,
      }))}
    />
  );
}

/**
 * One block verb in the header, the cards it was done to underneath, titles
 * wrapping in full (T-598). A lone event takes this shape too, for the same
 * reason a lone reference does.
 *
 * While collapsed, a card whose reference came from a comment is drawn the
 * way that reference row draws it, comment and author included (T-718): the
 * row is off the page, the comment may be the only place that says why the
 * block was added, and the card should not change face when the fold opens.
 * Expanded, the reference row is back and carries it itself.
 *
 * Given `undoneBy`, the events are adds that were removed again with
 * nothing else to fold them under (T-613): one dimmed group, each row
 * carrying its remove's `#event-N` and both moments in its tooltip.
 */
function BlockGroup({
  events,
  slug,
  issueNumber,
  folded,
  undoneBy,
  toggle,
}: {
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
  folded?: GroupFold;
  undoneBy?: Map<number, TimelineEvent>;
  toggle?: ReactNode;
}) {
  const ctx = useEventRenderContext(slug, issueNumber);
  const first = events[0];
  if (!first) return null;
  return (
    <ListGroup
      events={events}
      slug={slug}
      issueNumber={issueNumber}
      headline={
        undoneBy
          ? first.payload.role === "blocked"
            ? "added and removed the block by"
            : "added and removed this card's block on"
          : blockVerb(first)
      }
      dim={undoneBy !== undefined}
      toggle={toggle}
      rows={events.map((event) => {
        const { payload } = event;
        const cleared =
          event.event_type === "block_cleared" ||
          event.event_type === "block_reblocked";
        const other = cleared
          ? blockEnd(payload.blocker_project_id, payload.blocker_number, ctx)
          : blockEnd(payload.other_project_id, payload.other_number, ctx);
        const references = folded?.expanded
          ? []
          : (folded?.hosts.get(event.id)?.references ?? []);
        const remove = undoneBy?.get(event.id);
        if (remove) {
          return {
            key: event.id,
            id: eventAnchor(event.id),
            title: `added ${formatTimestamp(event.created_at)} · removed ${formatTimestamp(remove.created_at)}`,
            node: <span id={eventAnchor(remove.id)}>{other.node}</span>,
          };
        }
        const fromComments = references.filter((reference) =>
          namesComment(reference, ctx),
        );
        return {
          key: event.id,
          id: eventAnchor(event.id),
          title: formatTimestamp(event.created_at),
          node:
            fromComments.length === 0
              ? other.node
              : fromComments.map((reference) => (
                  <span
                    key={reference.id}
                    className="block"
                    data-testid="fold-reference"
                  >
                    {referenceSource(reference, ctx).node}
                  </span>
                )),
        };
      })}
    />
  );
}

/** A folded reference written in a comment its project can be named for. One
    from a card body says nothing the block row does not. */
function namesComment(
  reference: TimelineEvent,
  ctx: EventRenderContext,
): boolean {
  const { by_comment, by_issue, by_project_id } = reference.payload;
  if (typeof by_comment !== "number" || typeof by_issue !== "number") {
    return false;
  }
  // The fold only takes a reference that names its project by id or names
  // none, so a missing id here means this project.
  return (
    typeof by_project_id !== "number" ||
    ctx.slugOfProject?.(by_project_id) !== undefined
  );
}

/** Counted per reason, since "+3" alone would not say what reopening
    brings back. */
function FoldToggle({
  folded,
  onToggle,
}: {
  folded: GroupFold;
  onToggle?: () => void;
}) {
  const references = folded.references.length;
  const undone = folded.undone.length;
  const label = [
    references > 0
      ? `+${references} reference${references === 1 ? "" : "s"}`
      : null,
    undone > 0 ? `+${undone} undone` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <GroupToggle
      open={folded.expanded}
      onToggle={onToggle}
      testId="fold-toggle"
    >
      {label}
    </GroupToggle>
  );
}

/**
 * `attached …` as one row per file (T-369). A lone upload takes this shape
 * too: the alternative is a second face for the family that has to be
 * maintained — and to go wrong — separately.
 *
 * No per-row timestamp, as with references: the files of one upload are
 * seconds apart, so the header's own stamp is the whole story and the exact
 * moment stays on each row's tooltip.
 */
function AttachmentsGroup({
  events,
  slug,
  issueNumber,
}: {
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
}) {
  return (
    <ListGroup
      events={events}
      slug={slug}
      issueNumber={issueNumber}
      headline={
        <>
          attached {events.length} file{events.length === 1 ? "" : "s"}
        </>
      }
      rows={events.map((event) => {
        const file = event.payload.attachment as
          | { id?: number; filename?: string }
          | undefined;
        const filename = file?.filename ?? "a file";
        return {
          key: event.id,
          id: eventAnchor(event.id),
          title: formatTimestamp(event.created_at),
          node:
            file?.id === undefined ? (
              filename
            ) : (
              <AttachmentEventLink
                slug={slug}
                issueNumber={issueNumber}
                attachmentId={file.id}
                filename={filename}
              />
            ),
        };
      })}
    />
  );
}

/**
 * `deleted …` as one row per file (T-700), the same shape as an upload. The
 * rows are unlinked and not struck through: the file is gone, so there is
 * nothing to link to, and the header's verb already says so.
 */
function DeletedAttachmentsGroup({
  events,
  slug,
  issueNumber,
}: {
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
}) {
  return (
    <ListGroup
      events={events}
      slug={slug}
      issueNumber={issueNumber}
      headline={
        <>
          deleted {events.length} file{events.length === 1 ? "" : "s"}
        </>
      }
      rows={events.map((event) => {
        const file = event.payload.attachment as
          | { filename?: string }
          | undefined;
        const filename = file?.filename ?? "a file";
        const Icon = attachmentIcon({ filename });
        return {
          key: event.id,
          id: eventAnchor(event.id),
          title: formatTimestamp(event.created_at),
          node: (
            <span className="todou-note">
              <Icon
                aria-hidden
                className="todou-event-icon mr-0.5 inline align-middle"
              />
              {filename}
            </span>
          ),
        };
      })}
    />
  );
}

/**
 * A review round's resolutions, one row per annotation (T-406). A resolve
 * call settles up to a hundred at once, so rows are per annotation and not
 * per event: a row reading "3 annotations" inside a list whose whole purpose
 * is naming them would be the defect this shape exists to fix.
 *
 * Hidden annotations are drawn apart, behind a closed chevron. Where one
 * pointed is the spec document's own text and stays readable; the reviewer's
 * words are what the hide took away, and opening this block does not give
 * them back.
 */
function SpecResolvedGroup({
  events,
  slug,
  issueNumber,
  anchorEventId,
}: {
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
  anchorEventId?: number;
}) {
  const ctx = useEventRenderContext(slug, issueNumber);
  const [open, setOpen] = useState(false);

  const shown: ListRow[] = [];
  const hidden: ListRow[] = [];
  let anchorInside = false;
  let total = 0;
  for (const event of events) {
    // Counted off the payload, not off the rows: a payload too malformed to
    // name its annotations still knows how many there were.
    const ids = event.payload.comment_ids;
    total += Array.isArray(ids) ? ids.length : 0;

    const annotations = resolvedAnnotations(event, ctx);
    // The event's `#event-N` target goes on its first visible row, and on the
    // hidden side only when it has no visible one — a permalink should land
    // on something already on screen wherever that is possible.
    const anchored = annotations.find((a) => !a.hidden) ?? annotations[0];
    if (event.id === anchorEventId && anchored?.hidden === true) {
      anchorInside = true;
    }
    for (const annotation of annotations) {
      (annotation.hidden ? hidden : shown).push({
        key: annotation.id,
        id: annotation === anchored ? eventAnchor(event.id) : undefined,
        title: formatTimestamp(event.created_at),
        node: annotation.node,
      });
    }
  }

  useEffect(() => {
    if (anchorInside) setOpen(true);
  }, [anchorInside]);

  const rows = [...shown];
  if (hidden.length > 0) {
    rows.push({
      key: "hidden",
      node: (
        <GroupToggle
          open={open}
          onToggle={() => setOpen((v) => !v)}
          testId="spec-hidden-toggle"
        >
          {hidden.length} hidden comment{hidden.length === 1 ? "" : "s"}
        </GroupToggle>
      ),
    });
    if (open) rows.push(...hidden);
  }

  return (
    <ListGroup
      events={events}
      slug={slug}
      issueNumber={issueNumber}
      headline={
        <>
          resolved {total} spec comment{total === 1 ? "" : "s"}
        </>
      }
      rows={rows}
    />
  );
}

/**
 * The collapsing families (T-92): shared actor header, a family-specific
 * summary, and an expander that restores the raw rows. The group has no
 * anchor of its own — per-event `#event-N` targets live on the sub-rows,
 * so a permalink into the group must force it open.
 */
function CollapsedGroup({
  family,
  events,
  slug,
  issueNumber,
  anchorEventId,
}: {
  family: CollapsedFamily;
  events: TimelineEvent[];
  slug: string;
  issueNumber: number;
  anchorEventId?: number;
}) {
  const place = useRunPlace();
  const [open, setOpen] = useState(false);
  const anchorInside =
    anchorEventId !== undefined &&
    events.some((event) => event.id === anchorEventId);
  // Reacts to in-page permalink clicks too, not just the initial mount.
  // A later manual collapse sticks because the effect only re-fires when
  // the hash target (or the group's membership) changes.
  useEffect(() => {
    if (anchorInside) setOpen(true);
  }, [anchorInside]);

  const entities = useEventEntities(slug);

  const first = events[0];
  if (!first) return null;

  const summary = summarize(family, events, entities);

  return (
    <div
      data-testid="event-group"
      data-dim={summary.dim ? "" : undefined}
      className="todou-event-group"
    >
      <EventHeadRow
        icon={summary.icon ?? iconForEvent(first)}
        actor={{ user: first.actor, context: first.agent_context }}
        summary={summary.text}
        toggle={
          <GroupToggle
            open={open}
            onToggle={() => setOpen((v) => !v)}
            testId="event-group-toggle"
          >
            {events.length} items
          </GroupToggle>
        }
        time={{
          at: first.created_at,
          link: { slug, issueNumber, hash: eventAnchor(first.id) },
        }}
      >
        {summary.node}
      </EventHeadRow>
      {open && (
        <div className={clsx("todou-event-group-run", underSentence(place))}>
          {events.map((event) => (
            <EventRow
              key={event.id}
              event={event}
              slug={slug}
              issueNumber={issueNumber}
              hideActor
            />
          ))}
        </div>
      )}
    </div>
  );
}
