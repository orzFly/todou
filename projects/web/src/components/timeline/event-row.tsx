import { useQuery } from "@tanstack/react-query";
import {
  compareLabelNames,
  enumLookup,
  enumValue,
  formatAnchorRange,
  formatRef,
  isHidden,
  referencesAsTyped,
  resolveSlugAt,
  type SlugClaimEntry,
  type SpecCommentItem,
  SpecCommentsResolvedPayload,
  type SpecReviewVerdict,
  type TimelineEvent,
} from "@todou/shared";
import {
  ArchiveRestoreIcon,
  BookOpenTextIcon,
  CheckIcon,
  CircleDotIcon,
  CircleHelpIcon,
  CirclePauseIcon,
  CirclePlayIcon,
  CircleSlashIcon,
  FileCheck2Icon,
  FileTextIcon,
  FileX2Icon,
  LinkIcon,
  ListChecksIcon,
  LogInIcon,
  LogOutIcon,
  MessageSquareTextIcon,
  PaperclipIcon,
  PencilIcon,
  RefreshCwIcon,
  TagIcon,
  Trash2Icon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react";
import { Fragment, type ReactNode, useMemo } from "react";
import { issueQuery } from "@/api/issues.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  refConfigFor,
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "@/api/references.ts";
import { specCommentsQuery } from "@/api/spec.ts";
import { AttachmentEventLink } from "@/components/issue/attachment-list.tsx";
import { LabelChip } from "@/components/issue/label-chip.tsx";
import { StatusPill } from "@/components/issue/status-pill.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { IssueLink } from "@/components/shared/issue-link.tsx";
import { NO_TITLE } from "@/components/shared/issue-title.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { SpecAnnotationHoverCard } from "@/components/shared/spec-annotation-hover-card.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { EventHeadRow } from "@/components/timeline/event-head-row.tsx";
import {
  type EventEntities,
  resolveLabel,
  resolveStatus,
  resolveUser,
  useEventEntities,
} from "@/components/timeline/use-event-entities.ts";
import { type RefConfig, splitIssueRefs } from "@/lib/issue-refs.ts";
import type { ReturnLinkState } from "@/lib/return-view-history.ts";
import { commentAnchor, eventAnchor } from "@/lib/timeline-anchors.ts";

/** Entity emphasis inside an event sentence: as the actor's name is. */
export const IN_SENTENCE = "todou-event-head-row-name";

/**
 * What an arrow leaves, a status or a person, and the arrow: one piece where
 * the line breaks, so that the arrow stays with it. A name as wide as the line
 * is cut to make room for the arrow, which is what the grid is for: in a flex
 * box a pill may take all of the line (T-1251).
 */
export function ArrowFrom({ children }: { children: ReactNode }) {
  return (
    <span className="todou-event-row-from inline-grid max-w-full grid-flow-col grid-cols-[minmax(0,auto)] items-baseline sm:min-w-0">
      {children}
    </span>
  );
}

export type EventRenderContext = {
  /** Enables #N → issue link rendering; omit where there is no project. */
  slug?: string;
  issueNumber?: number;
  refConfig: RefConfig;
  /** Slug claims, so a cross-reference resolves as of the event (T-156). */
  slugEntries: SlugClaimEntry[];
  /** Project id → current slug, preferred over the payload's slug. */
  slugOfProject?: (id: number) => string | undefined;
  entities: EventEntities;
  /**
   * Spec annotations of this issue, by comment id. Optional because a context
   * built off an issue page has none, and a resolution row degrades to its
   * anchor path rather than waiting for one.
   */
  specAnnotations?: Map<number, SpecCommentItem>;
  /**
   * The origin every link out of a row carries (T-407). It rides the context
   * because the rows are built by plain functions, which cannot ask for it
   * themselves; `undefined` where there is no origin, which is what keeps a
   * card opened from nowhere free of one.
   */
  returnState?: ReturnLinkState;
};

export function useEventRenderContext(
  slug?: string,
  issueNumber?: number,
): EventRenderContext {
  // UI strings spell refs in the project's current format (T-80); the
  // query no-ops (enabled: false) in project-less contexts.
  const refConfigData = useQuery({
    ...referenceConfigQuery(slug ?? ""),
    enabled: slug !== undefined,
  });
  const directory = useQuery(referenceDirectoryQuery);
  const projects = useQuery(projectsQuery);
  const entities = useEventEntities(slug);
  const onIssue = slug !== undefined && issueNumber !== undefined;
  // Gated the way useIssueSpec gates its own surfaces (T-23): the page holds
  // the issue by the time a timeline renders, so a card with no spec never
  // asks for annotations it cannot have. One entry serves every resolution
  // row on the page, and SpecVersionCard has usually filled it already.
  const issue = useQuery({
    ...issueQuery(slug ?? "", issueNumber ?? 0),
    enabled: onIssue,
  });
  const annotations = useQuery({
    ...specCommentsQuery(slug ?? "", issueNumber ?? 0),
    enabled: onIssue && issue.data?.spec_version != null,
  });
  const returnState = useReturnLinkState();
  const slugById = useMemo(() => {
    const map = new Map<number, string>();
    for (const project of projects.data ?? [])
      map.set(project.id, project.slug);
    return map;
  }, [projects.data]);
  const specAnnotations = useMemo(
    () =>
      new Map((annotations.data?.items ?? []).map((i) => [i.comment_id, i])),
    [annotations.data],
  );
  return {
    slug,
    issueNumber,
    refConfig: refConfigFor(refConfigData.data),
    slugEntries: directory.data?.slug_entries ?? [],
    slugOfProject: (id) => slugById.get(id),
    entities,
    specAnnotations,
    returnState,
  };
}

/** How much of an annotation body a row carries. */
const SNIPPET_MAX = 60;

/**
 * Markdown source rather than rendered text: stripping emphasis off sixty
 * characters would cost the timeline a markdown-to-text pass neither package
 * has, so a body opening with `**why**` shows its asterisks. CSS also clips
 * the preview to the row's available width; the hover card keeps the full body.
 */
function snippetOf(body: string): string {
  const line =
    referencesAsTyped(body)
      .split("\n")
      .find((l) => l.trim() !== "") ?? "";
  const collapsed = line.replace(/\s+/g, " ").trim();
  return collapsed.length > SNIPPET_MAX
    ? `${collapsed.slice(0, SNIPPET_MAX)}…`
    : collapsed;
}

/** One resolved annotation, as the row naming it and its plain-text mirror. */
export type ResolvedAnnotation = {
  id: number;
  hidden: boolean;
  node: ReactNode;
  text: string;
};

/**
 * One annotation's row. The listing supplies the anchor range and the body;
 * without it the payload's own path still names the file, and without that
 * the comment id does — each level keeps the link to the annotation, which
 * is the whole of what the row has to answer.
 *
 * A hidden annotation keeps its anchor and loses its snippet: revealing
 * where it pointed never puts back the words the reader asked to be rid of.
 */
function annotationRow(
  id: number,
  path: string | undefined,
  item: SpecCommentItem | undefined,
  ctx: EventRenderContext,
): ResolvedAnnotation {
  const { slug, issueNumber } = ctx;
  const hidden = item !== undefined && isHidden(item);
  const where =
    item !== undefined
      ? `${item.anchor.path} ${formatAnchorRange(item.anchor)}`
      : (path ?? `spec comment #${id}`);
  const snippet = item === undefined || hidden ? null : snippetOf(item.body);
  const text = snippet === null ? where : `${where} "${snippet}"`;
  if (slug === undefined || issueNumber === undefined) {
    return { id, hidden, node: text, text };
  }
  const link = (
    <CardLink
      slug={slug}
      number={issueNumber}
      hash={commentAnchor(id)}
      hashScrollIntoView={false}
      state={ctx.returnState}
      className="todou-plain-link min-w-0 max-w-1/2 shrink-0"
    >
      <span className="block truncate">{where}</span>
    </CardLink>
  );
  return {
    id,
    hidden,
    node: (
      // Clip text leaves only: the icon and hover trigger keep their full boxes.
      <span className="todou-event-row-annotation flex min-w-0 items-center">
        <MessageSquareTextIcon className="todou-event-icon todou-event-icon--tone-muted shrink-0" />
        {item === undefined ? (
          link
        ) : (
          <SpecAnnotationHoverCard
            slug={slug}
            issueNumber={issueNumber}
            annotation={item}
          >
            {link}
          </SpecAnnotationHoverCard>
        )}
        {snippet !== null && (
          <span className="todou-note min-w-0 truncate">“{snippet}”</span>
        )}
      </span>
    ),
    text,
  };
}

/** Every annotation a `spec_comments_resolved` event settled, as its rows. */
export function resolvedAnnotations(
  event: TimelineEvent,
  ctx: EventRenderContext,
): ResolvedAnnotation[] {
  const parsed = SpecCommentsResolvedPayload.safeParse(event.payload);
  if (!parsed.success) return [];
  return parsed.data.comment_ids.map((id, i) =>
    annotationRow(
      id,
      parsed.data.paths?.[i],
      ctx.specAnnotations?.get(id),
      ctx,
    ),
  );
}

/**
 * The one place a timeline event turns into a row. `node` is the rich
 * rendering and `text` its plain-text mirror (tooltip, truncation, tests);
 * both leave the same switch, so neither can drift from the other.
 *
 * Entities render through the same components as the rest of the app —
 * statuses as pills, labels as chips, users as chips — resolved against
 * current project metadata rather than the payload snapshot (see
 * use-event-entities).
 *
 * `wraps` is set where the sentence names a person, a status or a label. To
 * the browser each of these is one piece, and in a line that is cut a piece
 * that does not fit is not drawn at all: "assigned Alice" read as "assigned"
 * and a face, "moved A → B" as "moved …" (T-1099). Text loses its end alone,
 * and the tooltip has it.
 */
export function renderEvent(
  event: TimelineEvent,
  ctx: EventRenderContext,
): { node: ReactNode; text: string; wraps?: boolean } {
  enumValue(event.event_type, "event_type");
  const { payload } = event;
  const { entities } = ctx;
  const seg = (text: string, commentId?: number): ReactNode =>
    ctx.slug === undefined
      ? text
      : linkifyIssueRefs(text, ctx.slug, ctx.refConfig, commentId);
  const plain = (text: string, commentId?: number) => ({
    node: seg(text, commentId),
    text,
  });

  switch (event.event_type) {
    case "opened":
      return plain("opened this issue");
    case "closed":
    case "reopened": {
      const verb = event.event_type === "closed" ? "closed" : "reopened";
      const status = resolveStatus(payload.to, entities.statusById);
      return {
        node: (
          <>
            {`${verb} this `}
            <StatusPill status={status} />
          </>
        ),
        // Parentheses are the plain-text stand-in for the pill's outline.
        text: `${verb} this (${status.name})`,
        wraps: true,
      };
    }
    case "status_changed": {
      const from = resolveStatus(payload.from, entities.statusById);
      const to = resolveStatus(payload.to, entities.statusById);
      return {
        node: (
          <>
            {"moved "}
            <ArrowFrom>
              <StatusPill status={from} />
              {" →"}
            </ArrowFrom>{" "}
            <StatusPill status={to} />
          </>
        ),
        text: `moved ${from.name} → ${to.name}`,
        wraps: true,
      };
    }
    case "title_changed": {
      const from = String(payload.from);
      const to = String(payload.to);
      // Either side may be empty (T-785); bare, so it is not read as a title.
      const untitled = (
        <span data-untitled className="todou-issue-title-untitled">
          {NO_TITLE}
        </span>
      );
      const quoted = (t: string) => (t === "" ? NO_TITLE : `"${t}"`);
      return {
        node: (
          <>
            {"renamed "}
            <span className="todou-event-row-old-title">
              {from === "" ? untitled : seg(from)}
            </span>{" "}
            {to === "" ? (
              untitled
            ) : (
              <span className={IN_SENTENCE}>{seg(to)}</span>
            )}
          </>
        ),
        // The arrow carries in text what the strike-through carries visually.
        text: `renamed ${quoted(from)} → ${quoted(to)}`,
      };
    }
    case "label_added":
    case "label_removed": {
      const verb = event.event_type === "label_added" ? "added" : "removed";
      const label = resolveLabel(payload.label, entities.labelById);
      return {
        node: (
          <>
            {`${verb} label `}
            <LabelChip label={label} />
          </>
        ),
        text: `${verb} label ${label.name}`,
        wraps: true,
      };
    }
    case "assigned":
    case "unassigned": {
      const verb = event.event_type === "assigned" ? "assigned" : "unassigned";
      const { user, text } = resolveUser(payload.user, entities.memberById);
      return {
        node: (
          <>
            {`${verb} `}
            {user ? (
              <UserChip user={user} nameClassName={IN_SENTENCE} />
            ) : (
              <span className={IN_SENTENCE}>{text}</span>
            )}
          </>
        ),
        text: `${verb} ${text}`,
        wraps: true,
      };
    }
    case "referenced":
    case "cross_referenced": {
      const source = referenceSource(event, ctx);
      return {
        node: (
          <>
            {"referenced by "}
            {source.node}
          </>
        ),
        text: `referenced by ${source.text}`,
      };
    }
    case "attachment_added": {
      const attachment = payload.attachment as
        | { id?: number; filename?: string }
        | undefined;
      const filename = attachment?.filename ?? "a file";
      const text = `attached ${filename}`;
      // The preview modal needs the issue's attachment query, so the link
      // only appears where the context props are there.
      if (
        attachment?.id === undefined ||
        ctx.slug === undefined ||
        ctx.issueNumber === undefined
      )
        return plain(text);
      return {
        node: (
          <>
            {"attached "}
            <AttachmentEventLink
              slug={ctx.slug}
              issueNumber={ctx.issueNumber}
              attachmentId={attachment.id}
              filename={filename}
            />
          </>
        ),
        text,
      };
    }
    case "attachment_deleted": {
      const attachment = payload.attachment as
        | { filename?: string }
        | undefined;
      // Plain text: there is nothing left to link to.
      return plain(`deleted ${attachment?.filename ?? "a file"}`);
    }
    case "question_answered": {
      const answers = payload.answers as unknown[] | undefined;
      const count = answers?.length ?? 0;
      const text = `answered ${count} question${count === 1 ? "" : "s"}`;
      const commentId =
        typeof payload.comment_id === "number" ? payload.comment_id : undefined;
      if (
        commentId === undefined ||
        ctx.slug === undefined ||
        ctx.issueNumber === undefined
      )
        return plain(text);
      return {
        node: (
          <CardLink
            slug={ctx.slug}
            number={ctx.issueNumber}
            hash={commentAnchor(commentId)}
            hashScrollIntoView={false}
            state={ctx.returnState}
            className="todou-plain-link"
          >
            {text}
          </CardLink>
        ),
        text,
      };
    }
    case "question_withdrawn": {
      const label = "withdrew questions";
      // Withdrawal reasons are literal text, including mentions and issue
      // refs, as with `spec_withdrawn`: `plain` would turn those refs into links.
      const reason =
        typeof payload.reason === "string" ? ` — ${payload.reason}` : "";
      const text = `${label}${reason}`;
      const commentId =
        typeof payload.comment_id === "number" ? payload.comment_id : undefined;
      if (
        commentId === undefined ||
        ctx.slug === undefined ||
        ctx.issueNumber === undefined
      )
        return { node: text, text };
      return {
        node: (
          <>
            <CardLink
              slug={ctx.slug}
              number={ctx.issueNumber}
              hash={commentAnchor(commentId)}
              hashScrollIntoView={false}
              state={ctx.returnState}
              className="todou-plain-link"
            >
              {label}
            </CardLink>
            {reason}
          </>
        ),
        text,
      };
    }
    case "spec_pushed": {
      const list = (v: unknown) => (Array.isArray(v) ? v.length : 0);
      const parts = [
        [list(payload.added), "added"],
        [list(payload.changed), "changed"],
        [list(payload.removed), "removed"],
      ]
        .filter(([n]) => (n as number) > 0)
        .map(([n, word]) => `${n} ${word}`)
        .join(", ");
      // Its message is on the card under it, once (T-1184).
      return plain(`pushed spec v${String(payload.version)} (${parts})`);
    }
    case "spec_withdrawn": {
      const reason =
        typeof payload.reason === "string" ? ` — ${payload.reason}` : "";
      const text = `withdrew spec v${String(payload.version)} · reworking${reason}`;
      // Withdrawal reasons are literal text, including mentions and issue refs.
      // `plain` would turn those refs into links.
      return { node: text, text };
    }
    case "spec_review": {
      const labels: Record<SpecReviewVerdict, string> = {
        approve: "approved",
        request_changes: "requested changes on",
        comment: "commented on",
      };
      const verdict = enumLookup(
        labels,
        enumValue(payload.verdict, "review verdict"),
        () => "reviewed",
        "verdict",
      );
      const count = Number(payload.annotation_count ?? 0);
      const suffix =
        count > 0 ? ` with ${count} comment${count === 1 ? "" : "s"}` : "";
      return plain(`${verdict} spec v${String(payload.version)}${suffix}`);
    }
    case "spec_comments_resolved": {
      // A list family always reaches the group path, so this case is not what
      // the app draws — SpecResolvedGroup is. It stays in step because the
      // sentence is cheapest to assert here, and a case saying something else
      // would be a trap for the next reader.
      const rows = resolvedAnnotations(event, ctx);
      if (rows.length === 0) {
        const ids = payload.comment_ids as unknown[] | undefined;
        const count = ids?.length ?? 0;
        return plain(`resolved ${count} spec comment${count === 1 ? "" : "s"}`);
      }
      return {
        node: (
          <>
            {"resolved "}
            {rows.map((row, i) => (
              <Fragment key={row.id}>
                {i > 0 && ", "}
                {row.node}
              </Fragment>
            ))}
          </>
        ),
        text: `resolved ${rows.map((row) => row.text).join(", ")}`,
      };
    }
    case "deleted":
      return plain("moved this to the trash");
    case "restored":
      return plain("restored this from the trash");
    case "moved_in": {
      const slug = payload.from_project;
      const number = payload.from_number;
      // Sorted here because events written before T-996 carry the order the
      // move happened to read them in.
      const dropped = Array.isArray(payload.dropped_labels)
        ? payload.dropped_labels
            .filter((l): l is string => typeof l === "string")
            .sort(compareLabelNames)
        : [];
      const extras = [
        payload.status_from !== payload.status_to &&
        typeof payload.status_to === "string"
          ? `${String(payload.status_from)} → ${payload.status_to}`
          : null,
        dropped.length > 0 ? `dropped labels: ${dropped.join(", ")}` : null,
      ].filter((part): part is string => part !== null);
      // Text, but the statuses are at its end, so it wraps as `moved` does.
      const suffix = extras.length > 0 ? ` (${extras.join("; ")})` : "";
      // Blanked source = a project this reader has no role in. Naming it
      // "another project" is the whole of what they are entitled to know.
      if (typeof slug !== "string" || typeof number !== "number") {
        return {
          ...plain(`moved this in from another project${suffix}`),
          wraps: true,
        };
      }
      return {
        node: (
          <>
            {"moved this in from "}
            <IssueLink
              slug={slug}
              number={number}
              pageSlug={ctx.slug}
              asWritten
              fallback={`${slug}#${number}`}
            />
            {suffix}
          </>
        ),
        text: `moved this in from ${slug}#${number}${suffix}`,
        wraps: true,
      };
    }
    case "moved_out": {
      const slug = payload.to_project;
      const number = payload.to_number;
      if (typeof slug !== "string" || typeof number !== "number") {
        return plain("moved this out to another project");
      }
      return {
        node: (
          <>
            {"moved this out to "}
            <IssueLink
              slug={slug}
              number={number}
              pageSlug={ctx.slug}
              asWritten
              fallback={`${slug}#${number}`}
            />
          </>
        ),
        text: `moved this out to ${slug}#${number}`,
      };
    }
    case "block_added":
    case "block_removed": {
      // `role` is which end of the edge this card is, so one event type
      // serves both timelines (T-377).
      enumValue(payload.role, "block role");
      const verb = blockVerb(event);
      if (verb === null) {
        const details = Object.entries(payload)
          .filter(
            ([, value]) =>
              typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean",
          )
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(", ");
        const text = `logged event: ${event.event_type} (${details})`;
        return { node: text, text };
      }
      const other = blockEnd(
        payload.other_project_id,
        payload.other_number,
        ctx,
      );
      return {
        node: (
          <>
            {`${verb} `}
            {other.node}
          </>
        ),
        text: `${verb} ${other.text}`,
      };
    }
    case "block_cleared":
    case "block_reblocked": {
      const verb = blockVerb(event);
      const other = blockEnd(
        payload.blocker_project_id,
        payload.blocker_number,
        ctx,
      );
      return {
        node: (
          <>
            {`${verb} `}
            {other.node}
          </>
        ),
        text: `${verb} ${other.text}`,
      };
    }
    default:
      return {
        node: `logged an unknown event: ${event.event_type}`,
        text: `logged an unknown event: ${event.event_type}`,
      };
  }
}

/**
 * What a block event did, without the card it did it to. A merged block
 * group says it once in its header and lists the cards underneath, so the
 * header and the single row share this one spelling. `null` for a role
 * neither end of an edge carries, and for every other type.
 */
export function blockVerb(event: TimelineEvent): string | null {
  switch (event.event_type) {
    case "block_added":
    case "block_removed": {
      const { role } = event.payload;
      if (role !== "blocked" && role !== "blocker") return null;
      const blocked = role === "blocked";
      return event.event_type === "block_added"
        ? blocked
          ? "marked this blocked by"
          : "marked this a blocker of"
        : blocked
          ? "removed the block by"
          : "removed this card's block on";
    }
    case "block_cleared":
      return "cleared the block by";
    case "block_reblocked":
      return "re-applied the block by";
    default:
      return null;
  }
}

/**
 * The card at the other end of a block edge. Both fields go null together
 * when the reader may not read that project, and what is left — that
 * something is there — is the part the card's own reader is entitled to.
 */
export function blockEnd(
  projectId: unknown,
  number: unknown,
  ctx: EventRenderContext,
): { node: ReactNode; text: string } {
  const slug =
    typeof projectId === "number" ? ctx.slugOfProject?.(projectId) : undefined;
  if (slug === undefined || typeof number !== "number") {
    const hidden = "a card you cannot see";
    return { node: hidden, text: hidden };
  }
  return {
    node: <IssueLink slug={slug} number={number} pageSlug={ctx.slug} />,
    text: `${slug}#${number}`,
  };
}

/**
 * The far side of a reference event — the card that pointed here — with no
 * "referenced by" in front of it. A merged run says that once in its header
 * and then lists sources bare, so the verb belongs to the caller. Both
 * reference types resolve here so neither surface can spell one of them the
 * other's way: a cross-project number read as this project's names a real
 * card, which is a wrong link nothing downstream can catch.
 */
export function referenceSource(
  event: TimelineEvent,
  ctx: EventRenderContext,
): { node: ReactNode; text: string } {
  const { payload } = event;
  // Deep-links to the referencing comment when the event recorded one;
  // older events without by_comment link the issue.
  const commentId =
    typeof payload.by_comment === "number" ? payload.by_comment : undefined;

  const unknown = { node: "another card", text: "another card" };
  const number = payload.by_issue;
  if (typeof number !== "number") return unknown;

  // Which project wrote the reference. An id beats a slug: a slug has to be
  // read as of the event's own instant, and after it changes hands that
  // answer is a guess. A row carrying neither is a local reference from
  // before the two event types merged (T-266) — local by definition, since
  // that is the only kind the old `referenced` type ever held.
  const byId =
    typeof payload.by_project_id === "number"
      ? ctx.slugOfProject?.(payload.by_project_id)
      : undefined;
  const legacy =
    typeof payload.by_project === "string" ? payload.by_project : null;
  const named =
    byId ??
    (legacy === null
      ? null
      : (resolveSlugAt(ctx.slugEntries, [], legacy, event.created_at) ??
        legacy));
  // Falling back to the current project is only right for a row that names
  // none. One that names a project nobody here can resolve must not be
  // attributed to this one: `#3` would then link a real, unrelated card, and
  // even unlinked it reads as this project's 3. The server sends only rows
  // the reader may see, so this is a directory still loading or failed.
  const namesProject =
    typeof payload.by_project_id === "number" || legacy !== null;
  const slug = namesProject ? named : ctx.slug;
  if (slug === undefined || slug === null) {
    if (namesProject) return unknown;
    // A local reference read with no page project: `#3` is still its card.
    const text = `#${number}`;
    return { node: text, text };
  }

  // Local or not is a display property now, worked out by comparing where
  // the reference was written with where it is being read.
  const local = slug === ctx.slug;
  const issueText = local
    ? formatRef(ctx.refConfig.internalPrefix, number)
    : `${slug}#${number}`;
  const text =
    commentId === undefined ? issueText : `${issueText}#comment-${commentId}`;
  return {
    node: (
      <IssueLink
        slug={slug}
        number={number}
        commentId={commentId}
        pageSlug={ctx.slug}
        fallback={text}
      />
    ),
    text,
  };
}

const UNKNOWN_EVENT_ICON = (
  <CircleHelpIcon className="todou-event-icon todou-event-icon--tone-muted" />
);

export const ICONS: Record<TimelineEvent["event_type"], ReactNode> = {
  opened: (
    <CircleDotIcon className="todou-event-icon todou-event-icon--tone-success" />
  ),
  closed: (
    <CircleSlashIcon className="todou-event-icon todou-event-icon--tone-muted" />
  ),
  reopened: (
    <CircleDotIcon className="todou-event-icon todou-event-icon--tone-success" />
  ),
  status_changed: <RefreshCwIcon className="todou-event-icon" />,
  title_changed: <PencilIcon className="todou-event-icon" />,
  label_added: <TagIcon className="todou-event-icon" />,
  label_removed: <TagIcon className="todou-event-icon" />,
  assigned: <UserPlusIcon className="todou-event-icon" />,
  unassigned: <UserMinusIcon className="todou-event-icon" />,
  referenced: <LinkIcon className="todou-event-icon" />,
  cross_referenced: <LinkIcon className="todou-event-icon" />,
  attachment_added: <PaperclipIcon className="todou-event-icon" />,
  attachment_deleted: (
    <PaperclipIcon className="todou-event-icon todou-event-icon--tone-muted" />
  ),
  question_answered: (
    <ListChecksIcon className="todou-event-icon todou-event-icon--tone-success" />
  ),
  question_withdrawn: <CirclePauseIcon className="todou-event-icon" />,
  spec_pushed: <BookOpenTextIcon className="todou-event-icon" />,
  spec_withdrawn: <CirclePauseIcon className="todou-event-icon" />,
  // Drawn per verdict by `iconForEvent`; this is the one an unknown verdict
  // falls back to.
  spec_review: (
    <FileTextIcon className="todou-event-icon todou-event-icon--tone-muted" />
  ),
  spec_comments_resolved: (
    <CheckIcon className="todou-event-icon todou-event-icon--tone-success" />
  ),
  deleted: (
    <Trash2Icon className="todou-event-icon todou-event-icon--tone-destructive" />
  ),
  restored: <ArchiveRestoreIcon className="todou-event-icon" />,
  moved_out: <LogOutIcon className="todou-event-icon" />,
  moved_in: <LogInIcon className="todou-event-icon" />,
  block_added: <CirclePauseIcon className="todou-event-icon" />,
  block_removed: <CirclePauseIcon className="todou-event-icon" />,
  block_cleared: (
    <CirclePlayIcon className="todou-event-icon todou-event-icon--tone-success" />
  ),
  block_reblocked: <CirclePauseIcon className="todou-event-icon" />,
};

/**
 * A review's verdict, told apart at a glance: approving, sending back and
 * only commenting were one amber icon, and a reader had to read every
 * sentence to find the one that sent the spec back.
 */
const REVIEW_ICONS: Record<SpecReviewVerdict, ReactNode> = {
  approve: (
    <FileCheck2Icon className="todou-event-icon todou-event-icon--tone-success" />
  ),
  request_changes: (
    <FileX2Icon className="todou-event-icon todou-event-icon--tone-destructive" />
  ),
  comment: (
    <FileTextIcon className="todou-event-icon todou-event-icon--tone-muted" />
  ),
};

export function iconForEvent(
  event: Pick<TimelineEvent, "event_type" | "payload">,
): ReactNode {
  if (event.event_type === "spec_review") {
    return enumLookup(
      REVIEW_ICONS,
      enumValue(event.payload.verdict, "review verdict"),
      () => REVIEW_ICONS.comment,
      "verdict",
    );
  }
  return enumLookup(
    ICONS,
    event.event_type,
    () => UNKNOWN_EVENT_ICON,
    "event_type",
  );
}

/**
 * Replace #N tokens with issue links; the rest stays literal text.
 * `commentId` deep-links every ref to that comment's anchor — only
 * `referenced` events provide it, and they contain exactly one ref.
 */
export function linkifyIssueRefs(
  text: string,
  slug: string,
  config: RefConfig,
  commentId?: number,
): ReactNode[] {
  return splitIssueRefs(text, config).map((segment, i) =>
    segment.type === "ref" ? (
      <IssueLink
        // Index keys are safe: the segments of one action string never
        // reorder.
        // biome-ignore lint/suspicious/noArrayIndexKey: static list
        key={i}
        slug={slug}
        number={segment.number}
        commentId={commentId}
        pageSlug={slug}
      />
    ) : segment.type === "text" ? (
      segment.value
    ) : (
      // Action strings are UI-spelled and carry no autolink tokens, but
      // the tokenizer type still includes them.
      segment.text
    ),
  );
}

export function EventRow({
  event,
  slug,
  issueNumber,
  hideActor = false,
}: {
  event: TimelineEvent;
  /** Enables #N → issue link rendering; omit where there is no project. */
  slug?: string;
  issueNumber?: number;
  /** Inside an expanded merge group (T-92) the header already names the
      actor once — sub-rows drop the chip and badge. */
  hideActor?: boolean;
}) {
  const ctx = useEventRenderContext(slug, issueNumber);
  const { node, text, wraps } = renderEvent(event, ctx);
  return (
    <EventHeadRow
      id={eventAnchor(event.id)}
      icon={iconForEvent(event)}
      actor={
        hideActor ? null : { user: event.actor, context: event.agent_context }
      }
      summary={wraps ? undefined : text}
      time={{
        at: event.created_at,
        link:
          slug !== undefined && issueNumber !== undefined
            ? { slug, issueNumber, hash: eventAnchor(event.id) }
            : undefined,
      }}
    >
      {/* A single item of the box that wraps, so that inside it the sentence
          is text, with a text's spaces and its breaks. */}
      {wraps ? <span className="min-w-0">{node}</span> : node}
    </EventHeadRow>
  );
}
