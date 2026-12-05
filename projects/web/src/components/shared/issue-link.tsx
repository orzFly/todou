import { cn } from "@orz/ui";
import { LinkChip } from "@orz/ui/components/link-chip";
import type { ElementProps } from "@orz/ui-markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  enumLookup,
  formatRef,
  type LinkTarget,
  parseInternalHref,
  type Status,
} from "@todou/shared";
import { CircleDotIcon, CircleIcon, CircleSlashIcon } from "lucide-react";
import {
  type ComponentProps,
  type ComponentType,
  Fragment,
  type ReactNode,
} from "react";
import {
  commentLocationQuery,
  commentRefQuery,
  issueRefQuery,
  type ResolvedCommentRef,
} from "@/api/issue-refs.ts";
import {
  useBoxedRefLinks,
  useRefPlacement,
  useShowRepeatedRefTitle,
  useTruncateRefTitle,
} from "@/api/prefs.ts";
import { projectsQuery } from "@/api/queries.ts";
import { referenceConfigQuery } from "@/api/references.ts";
import { CommentHoverCard } from "@/components/shared/comment-hover-card.tsx";
import { CommentReference } from "@/components/shared/comment-reference.tsx";
import { useCanHoverPreview } from "@/components/shared/hover-preview.ts";
import { IssueHoverCard } from "@/components/shared/issue-hover-card.tsx";
import {
  IssueTitle,
  issueTitleText,
} from "@/components/shared/issue-title.tsx";
import { MentionLink } from "@/components/shared/mention-link.tsx";
import { RefTitle } from "@/components/shared/ref-title.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { RICH_CHIP_SKIN } from "@/components/shared/rich-chip.ts";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { qualifiedRefSpelling } from "@/lib/issue-refs.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";

/**
 * What an ordinary reference to the card being read adds beside its ref, the
 * first time the document names it. A current-page comment says nothing of
 * the kind: its short `#comment-N` suffix already reads as "here".
 */
const CURRENT_NOTE = "(current)";

/**
 * GitHub-style rich issue reference: status icon, title and muted ref once
 * the complete target is confirmed (in the viewer's preferred order,
 * T-153). Until then a known address remains an ordinary link; a bare
 * unresolved comment remains text. With `commentId` the link deep-links to
 * that comment's anchor and names the final comment ID with its author.
 * Spelling uses the project's CURRENT format (T-80); user-authored text
 * alone is anchored to its created_at.
 *
 * A reference names a card, not an address: `slug`/`number` are where it was
 * written, which is how the row is found. Resolution follows any moves; the
 * displayed title, status and destination are re-read only when the change
 * feed reports the card itself changed (T-549).
 *
 * `asWritten` is the one exception, for a sentence that really is about an
 * address rather than a card: a migration's source and destination, which
 * following the card would collapse onto the card being read.
 */
export function IssueLink({
  slug,
  number,
  commentId,
  pageSlug,
  pageNumber,
  asWritten = false,
  fallback,
  fallbackHref,
  fallbackChildren,
  initialComment,
  initialCommentUpdatedAt,
  fallbackAnchorProps,
  inBody = false,
  repeat = false,
}: {
  slug: string;
  number: number;
  commentId?: number;
  /**
   * The project the reader is on; `undefined` off any project page, which
   * spells every ref in full. No default: a caller that forgot it would
   * silently inherit "wherever this was written is home".
   */
  pageSlug: string | undefined;
  /**
   * The card the reader is on, with `pageSlug` the address of the page
   * itself. An ordinary issue reference can read "current" instead of a ref
   * and a title, and opens no preview. Comments on the page show their short
   * suffix without a title. Omitted where a surface cannot name the page.
   */
  pageNumber?: number;
  asWritten?: boolean;
  /** Literal text to show when the ref resolves to nothing; defaults to the spelling. */
  fallback?: string;
  /** Original explicit URL and children; retained verbatim until confirmation. */
  fallbackHref?: string;
  fallbackChildren?: ReactNode;
  /** A located comment can prime this query at its original cache timestamp. */
  initialComment?: ResolvedCommentRef;
  fallbackAnchorProps?: ComponentProps<"a">;
  initialCommentUpdatedAt?: number;
  /**
   * Render as a chip: the markdown renderer's form, where the reader's
   * preferences may add a border and a title cap. Off everywhere else, so a
   * timeline event row keeps the inline anchor T-359 measured — the default
   * is what makes that the quiet outcome of forgetting rather than a
   * regression nobody asked for.
   */
  inBody?: boolean;
  /** This document has already named the card; the title may be dropped. */
  repeat?: boolean;
}) {
  const ref = useQuery(issueRefQuery(slug, number));
  // Follow moves during the initial lookup and retain that resolved address.
  const at = ref.data?.at;
  const toSlug = at?.slug ?? slug;
  const toNumber = at?.number ?? number;
  const shownSlug = asWritten ? slug : toSlug;
  const shownNumber = asWritten ? number : toNumber;
  const config = useQuery(referenceConfigQuery(shownSlug));
  const commentQuery = useQuery({
    ...commentRefQuery(slug, number, commentId ?? 0),
    enabled: commentId !== undefined && initialComment === undefined,
    initialData: initialComment,
    initialDataUpdatedAt: initialCommentUpdatedAt,
  });
  // A location response is itself the complete authorized comment. Reuse it
  // at its original timestamp, including when a comment-ref entry already exists.
  const comment =
    initialComment === undefined
      ? commentQuery
      : {
          data: initialComment,
          isError: false,
        };
  const refLeads = useRefPlacement("reference") === "before";
  const boxed = useBoxedRefLinks() && inBody;
  const capTitle = useTruncateRefTitle() && inBody;
  const showRepeatedTitle = useShowRepeatedRefTitle();
  const dropTitle = !showRepeatedTitle && repeat;
  const canHover = useCanHoverPreview();
  const returnState = useReturnLinkState();
  const prefix = config.data?.format.prefix ?? null;
  const crossProject = shownSlug !== pageSlug;
  const spelled = crossProject
    ? qualifiedRefSpelling(shownSlug, prefix, shownNumber)
    : formatRef(prefix, shownNumber);
  // An old address that resolved to the page being read names this very card.
  const onPageCard =
    pageNumber !== undefined && toSlug === pageSlug && toNumber === pageNumber;

  // Never paint any part of a rich card from one confirmed query and another
  // unresolved, failed, or mismatched query. In particular the comment's
  // final parent must agree with the issue's final address after redirects.
  const confirmedIssue =
    ref.data !== undefined &&
    ref.data !== null &&
    ref.data.deleted_at == null &&
    // A failed refresh of a confirmed card keeps the confirmed snapshot: a
    // network blip during a T-549 refetch must not strip the decoration.
    // Unreadable targets do not reach here as errors — they resolve to null.
    !ref.isLoadingError &&
    !(ref.data.at === undefined && /^\d+$/.test(toSlug));
  const confirmedComment =
    commentId === undefined ||
    (comment.data !== undefined &&
      comment.data !== null &&
      !comment.isError &&
      comment.data.at.slug === toSlug &&
      comment.data.at.number === toNumber &&
      comment.data.at.commentId === comment.data.id);
  if (!confirmedIssue || !confirmedComment || !ref.data) {
    if (fallbackHref !== undefined) {
      return (
        <a {...fallbackAnchorProps} href={fallbackHref}>
          {fallbackChildren ?? fallback ?? spelled}
        </a>
      );
    }
    // System rows know this address even when metadata cannot be confirmed.
    // A legacy row with no project still exits before it reaches IssueLink.
    const href = `/projects/${slug}/issues/${number}${
      commentId === undefined ? "" : `#${commentAnchor(commentId)}`
    }`;
    const text =
      fallback ??
      `${slug === pageSlug ? `#${number}` : `${slug}#${number}`}${
        commentId === undefined ? "" : `#comment-${commentId}`
      }`;
    return (
      <a href={href} className="font-mono">
        {text}
      </a>
    );
  }

  const item = ref.data;
  const shownTitle = issueTitleText(item);
  const untitled = item.title === "";
  const confirmedNote = commentId === undefined ? null : comment.data;
  const isComment = confirmedNote != null;
  // The card being read keeps its ref — that is the identity the reader
  // copies — and loses its title, which is the page's own heading two
  // centimetres up. Unlike a repeated title this is not the reader's to
  // prefer: "every mention keeps its title" was asked of other cards.
  const hideTitle = dropTitle || onPageCard;
  // Only the first mention says so. After that the document has established
  // which card it is on, and `data-ref-repeat` already knows where "after"
  // begins — one traversal in AST order, not React's mount order.
  const currentNote = !isComment && onPageCard && !repeat;
  /** The non-body tail: in a body the ref is one of the `pieces` below. */
  const trailing = isComment || refLeads || inBody ? "" : spelled;
  // A body glyph is sized in `em` so it follows a heading's font (T-495); an
  // event row has one font size and T-359 measured its geometry against this
  // literal, so that one stays in `rem`. An issue chip's glyph is LinkChip's.
  const iconClass = inBody
    ? "comment-reference-icon inline size-[1em]"
    : "mr-0.5 inline size-3.5 align-middle";
  // In a body an issue reference is orz's wrapping chip (UI-277): its title
  // breaks with the prose, and copying a sentence that holds one pastes
  // only the ref, with no line breaks the DOM does not spell.
  const chip = inBody && !isComment;
  // Ordered contents of an ordinary issue chip, laid out inline with real
  // separators between them. Each one is a leaf: the ref is the sole
  // selectable slot, and a separator is somewhere a long title can wrap.
  const pieces: Array<{ key: string; node: ReactNode }> = [];
  if (inBody && !isComment) {
    // The one part a drag copies. It breaks like any word: a long
    // cross-project spelling is wider than a phone's column. `leading-none`
    // because the code face's ascent and descent are not the UI face's: at
    // the prose's leading its box stood 1px past the line's and grew it
    // (T-922). The baseline does not move with it.
    const refToken = (
      <span
        data-ref-token
        className="font-mono font-normal leading-none text-muted-foreground select-all"
      >
        {spelled}
      </span>
    );
    if (refLeads) pieces.push({ key: "ref", node: refToken });
    if (!hideTitle) {
      pieces.push({
        key: "title",
        node: (
          <RefTitle
            title={shownTitle}
            untitled={untitled}
            cap={capTitle}
            className="select-none"
            data-ref-title
          />
        ),
      });
    }
    if (!refLeads) pieces.push({ key: "ref", node: refToken });
    if (currentNote) {
      pieces.push({
        key: "note",
        node: (
          <span
            data-ref-note
            className="font-normal text-muted-foreground select-none"
          >
            {CURRENT_NOTE}
          </span>
        ),
      });
    }
  }
  // The preview is already paid for: confirming the comment fetched its
  // body too, so hovering asks the server nothing.
  const hovered =
    commentId !== undefined && canHover ? (comment.data ?? null) : null;
  // The confirmed issue already supplied the card contents. A hover preview
  // for a comment reuses its confirmed query result; an issue preview uses
  // the same resolved item and final address.
  const previewable = commentId === undefined && canHover && !onPageCard;
  const link = (
    <Link
      to="/projects/$slug/issues/$number"
      params={{ slug: toSlug, number: String(toNumber) }}
      hash={
        commentId === undefined
          ? undefined
          : commentAnchor(comment.data?.at.commentId ?? commentId)
      }
      // The timeline owns anchor positioning (highlight + lazy page
      // loading); the router's own scroll would race it.
      hashScrollIntoView={false}
      // A prop rather than anything conditional on the lookup: the note above
      // about rebuilt anchors applies to the element, and the origin is the
      // same whatever the batch says (T-407).
      state={returnState}
      data-issue-link={shownNumber}
      // What the browser smokes and the copy tests find an issue chip by:
      // a hover card's trigger takes the chip's `data-slot` for its own.
      data-ref-chip={chip ? "" : undefined}
      data-issue-project={crossProject ? shownSlug : undefined}
      data-comment-link={comment.data?.at.commentId}
      className={
        chip
          ? "font-medium"
          : inBody
            ? cn(
                "font-medium comment-link-body",
                boxed ? RICH_CHIP_SKIN : "hover:underline",
              )
            : "font-medium hover:underline"
      }
      title={
        item
          ? refLeads
            ? `${spelled} ${shownTitle} (${item.status.name})`
            : `${shownTitle} ${spelled} (${item.status.name})`
          : undefined
      }
    >
      {item && (
        <>
          {!chip && (
            <IssueStatusIcon status={item.status} className={iconClass} />
          )}
          {isComment && (
            <CommentReference
              spelled={spelled}
              slug={shownSlug}
              prefix={prefix}
              number={shownNumber}
              commentId={confirmedNote.at.commentId}
              title={hideTitle ? null : shownTitle}
              refLeads={refLeads}
              inBody={inBody}
              capTitle={capTitle}
              author={displayNameOf(confirmedNote.author)}
              current={onPageCard}
            />
          )}
          {pieces.map(({ key, node }, index) => (
            <Fragment key={key}>
              {/* Real text, so a title has somewhere to wrap; left out of a
                  copy with what it separates. */}
              {index > 0 && (
                <span data-ref-decoration className="select-none">
                  {" "}
                </span>
              )}
              {node}
            </Fragment>
          ))}
          {/* The space beside the ref stays outside its span, so it keeps the
              title's width rather than a monospace one. */}
          {!inBody && refLeads && !isComment && (
            <>
              <span className="font-mono font-normal text-muted-foreground">
                {spelled}
              </span>{" "}
            </>
          )}
          {isComment || hideTitle || inBody ? null : <IssueTitle item={item} />}
        </>
      )}
      {trailing !== "" && (
        <>
          {item ? " " : ""}
          <span className="font-mono font-normal text-muted-foreground">
            {trailing}
          </span>
        </>
      )}
    </Link>
  );
  const shown = chip ? (
    <LinkChip asChild wrap boxed={boxed} icon={statusGlyph(item.status)}>
      {link}
    </LinkChip>
  ) : (
    link
  );
  if (hovered !== null) {
    return (
      <CommentHoverCard slug={toSlug} issueNumber={toNumber} comment={hovered}>
        {shown}
      </CommentHoverCard>
    );
  }
  if (previewable) {
    return (
      <IssueHoverCard
        slug={toSlug}
        number={toNumber}
        spelled={spelled}
        item={item}
      >
        {shown}
      </IssueHoverCard>
    );
  }
  return shown;
}

/**
 * LinkChip draws its glyph from a component it sizes and places itself; this
 * is the status icon as one. Kept per status object, so a chip re-rendering
 * with the same status hands LinkChip the same component and its icon is
 * not remounted.
 */
const glyphs = new WeakMap<
  Pick<Status, "category" | "color">,
  (props: { className?: string }) => ReactNode
>();
function statusGlyph(status: Pick<Status, "category" | "color">) {
  let glyph = glyphs.get(status);
  if (glyph === undefined) {
    glyph = ({ className }) => (
      <IssueStatusIcon status={status} className={className ?? ""} />
    );
    glyphs.set(status, glyph);
  }
  return glyph;
}

/** The glyph a resolved reference leads with, coloured by its status. */
export function IssueStatusIcon({
  status,
  className,
}: {
  status: Pick<Status, "category" | "color">;
  className: string;
}) {
  return enumLookup(
    {
      open: (
        <CircleDotIcon
          aria-hidden
          className={className}
          style={{ color: status.color }}
        />
      ),
      closed: (
        <CircleSlashIcon
          aria-hidden
          className={className}
          style={{ color: status.color }}
        />
      ),
    },
    status.category,
    () => (
      <CircleIcon
        aria-hidden
        className={cn(className, "text-muted-foreground")}
      />
    ),
    "issue status category",
  );
}

/**
 * A bare `#comment-M`: the id names a comment, and which issue carries it
 * is a lookup away. Plain text until the initial lookup confirms its target.
 */
function CommentLink({
  slug,
  pageSlug = slug,
  pageNumber,
  commentId,
  fallback,
  repeat = false,
}: {
  /** Where the id is looked up: the project the text was written in. */
  slug: string;
  /** Where it is being read, which decides how the ref is spelled. */
  pageSlug?: string;
  pageNumber?: number;
  commentId: number;
  fallback: string;
  repeat?: boolean;
}) {
  const client = useQueryClient();
  const locationOptions = commentLocationQuery(slug, commentId);
  const located = useQuery(locationOptions);
  if (!located.data || located.isError) {
    return <>{fallback}</>;
  }
  // The location lookup has already fetched the complete comment. Reuse its
  // original dataUpdatedAt when priming the session's comment-ref entry.
  const home = located.data.slug ?? slug;
  const comment = located.data.comment;
  return (
    <IssueLink
      slug={home}
      number={located.data.issue_number}
      commentId={comment.id}
      pageSlug={pageSlug}
      pageNumber={pageNumber}
      fallback={fallback}
      inBody
      repeat={repeat}
      initialComment={{
        ...comment,
        at: {
          slug: home,
          number: located.data.issue_number,
          commentId: comment.id,
        },
      }}
      initialCommentUpdatedAt={
        client.getQueryState(locationOptions.queryKey)?.dataUpdatedAt
      }
    />
  );
}

/**
 * A stored reference, as the resolve pass writes it: `[#12](/projects/7/issues/12)`.
 * Prefer the visible directory's slug for a numeric project id. If the
 * directory has no entry, probe the numeric single-target route anyway: an
 * old unreadable address may redirect to a visible destination. Until that
 * move is confirmed the authored href and children remain an ordinary link.
 */
function useStoredTarget(href: string | undefined): {
  slug: string;
  number: number;
  commentId?: number;
} | null {
  const projects = useQuery(projectsQuery);
  if (href === undefined) return null;
  let target: LinkTarget | null;
  try {
    target = parseInternalHref(href, window.location.origin);
  } catch {
    return null;
  }
  if (target === null || target.kind !== "issue") return null;
  if (target.project.kind === "slug") {
    return {
      slug: target.project.slug,
      number: target.number,
      ...(target.commentId === undefined
        ? {}
        : { commentId: target.commentId }),
    };
  }
  const id = target.project.id;
  const slug =
    (projects.data ?? []).find((p) => p.id === id)?.slug ?? String(id);
  return {
    slug,
    number: target.number,
    ...(target.commentId === undefined ? {} : { commentId: target.commentId }),
  };
}

/** The href shapes remarkIssueRefs emits (see refHref). */
const ISSUE_REF_HREF = /^#issue-(\d{1,9})(?:\/comment-(\d{1,9}))?$/;
const XREF_HREF =
  /^#xref-([a-z0-9][a-z0-9-]*)\/(\d{1,9})(?:\/comment-(\d{1,9}))?$/;
const XREF_COMMENT_HREF = /^#xref-comment-(\d{1,9})$/;
const MENTION_HREF = /^#mention-([a-z0-9][a-z0-9-]*)$/;
const USER_HREF = /^\/users\/(\d{1,15})$/;

type AnchorProps = ElementProps<"a">;

const numberOr = (raw: string | undefined): number | undefined =>
  raw === undefined ? undefined : Number(raw);

/**
 * The markdown `a` wrapper: upgrades a stored reference link, a
 * remarkIssueRefs token and a pasted same-origin permalink to <IssueLink>,
 * and hands every other link on to `Next`, the plugins after it.
 *
 * Since T-266 the stored form of a reference IS a link, so an internal issue
 * address is decorated whatever text it carries. That does mean a
 * hand-written `[the login bug](/projects/…)` shows the card's title instead
 * of the words its author chose: the two shapes are identical in the
 * document, and dropping the decoration would leave every migrated reference
 * plain.
 */
export function MarkdownLink({
  slug,
  pageNumber,
  node,
  repeat = false,
  Next,
  ...props
}: AnchorProps & {
  slug: string;
  /** The card this document is being read on; see IssueLink's own prop. */
  pageNumber?: number;
  repeat?: boolean;
  /** How the link is drawn when it is none of the above. */
  Next: ComponentType<AnchorProps>;
}) {
  const child = node?.children?.length === 1 ? node.children[0] : undefined;
  // The written token, so an unresolvable ref falls back to exactly what
  // its author typed rather than to a spelling they never used.
  const written = child?.type === "text" ? child.value : undefined;
  const home = slug;
  const stored = useStoredTarget(props.href);

  if (stored !== null) {
    return (
      <IssueLink
        slug={stored.slug}
        number={stored.number}
        commentId={stored.commentId}
        pageSlug={slug}
        pageNumber={pageNumber}
        fallback={written}
        fallbackHref={props.href}
        fallbackChildren={props.children}
        inBody
        repeat={repeat}
        fallbackAnchorProps={props}
      />
    );
  }

  const refMatch = props.href?.match(ISSUE_REF_HREF);
  if (refMatch?.[1] !== undefined) {
    return (
      <IssueLink
        slug={home}
        number={Number(refMatch[1])}
        commentId={numberOr(refMatch[2])}
        pageSlug={slug}
        pageNumber={pageNumber}
        fallback={written}
        fallbackHref={`/projects/${home}/issues/${refMatch[1]}${
          refMatch[2] === undefined ? "" : `#comment-${refMatch[2]}`
        }`}
        fallbackChildren={props.children}
        inBody
        fallbackAnchorProps={props}
        repeat={repeat}
      />
    );
  }
  const xrefMatch = props.href?.match(XREF_HREF);
  if (xrefMatch?.[1] !== undefined && xrefMatch[2] !== undefined) {
    return (
      <IssueLink
        slug={xrefMatch[1]}
        number={Number(xrefMatch[2])}
        commentId={numberOr(xrefMatch[3])}
        pageSlug={slug}
        pageNumber={pageNumber}
        fallback={written}
        fallbackHref={`/projects/${xrefMatch[1]}/issues/${xrefMatch[2]}${
          xrefMatch[3] === undefined ? "" : `#comment-${xrefMatch[3]}`
        }`}
        fallbackChildren={props.children}
        repeat={repeat}
        inBody
        fallbackAnchorProps={props}
      />
    );
  }
  const commentMatch = props.href?.match(XREF_COMMENT_HREF);
  if (commentMatch?.[1] !== undefined) {
    return (
      <CommentLink
        slug={home}
        pageSlug={slug}
        pageNumber={pageNumber}
        commentId={Number(commentMatch[1])}
        fallback={written ?? props.href ?? ""}
        repeat={repeat}
      />
    );
  }
  const mentionMatch = props.href?.match(MENTION_HREF);
  if (mentionMatch?.[1] !== undefined) {
    return (
      <MentionLink
        slug={home}
        login={mentionMatch[1]}
        fallback={written ?? props.href ?? ""}
      />
    );
  }
  const userMatch = props.href?.match(USER_HREF);
  if (userMatch?.[1] !== undefined) {
    return (
      <MentionLink
        slug={home}
        userId={Number(userMatch[1])}
        fallback={written ?? props.href ?? ""}
      />
    );
  }
  return <Next node={node} {...props} />;
}
