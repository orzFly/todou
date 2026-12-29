import { Timestamp } from "@orz/ui/components/timestamp";
import { useRouterState } from "@tanstack/react-router";
import { clsx } from "clsx";
import type { ComponentProps, ReactNode } from "react";
import { CardLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { commentAnchor } from "@/lib/timeline-anchors.ts";

/**
 * Whatever draws one whole comment — the timeline card, a preview, an
 * annotation bubble. Pointing anywhere inside it, or moving the focus into
 * it, is what brings the header's `#comment-N` out (T-696).
 */
export const COMMENT_SURFACE = "todou-comment";

/**
 * A comment's and the description's `CardHeader` (T-883): both stand on the
 * page's ground, where orz draws a comment as a `Card` (its Styles guideline,
 * and its pull request demo). Over orz's header it keeps the row the names are
 * measured on — baseline-aligned, and the size and the padding that
 * `todou-comment-head` sets — because T-433/T-435/T-487 hold the author, the
 * id and the time on that one baseline.
 *
 * From the breakpoint up the line in it is a flex box that wraps, and wrapping
 * counts an item at the width it would like, so a name longer than the card put
 * the time on a line of its own (T-1270). Here, and not where a narrow popover
 * has a head like it, the name, the first in it, asks for no more than leaves
 * 20rem for the badge, the id, the buttons and the time.
 */
export const COMMENT_CARD_HEADER = clsx(
  "todou-comment-head",
  "sm:[&>:first-child>:first-child>:first-child]:max-w-[min(100%,max(14rem,100%-20rem))]",
);

/**
 * The icons a header's reader may press, between the comment's id and its time
 * (T-1275).
 *
 * One line of the words high, with what is in it reaching past it over and
 * under: the buttons are sized for a pointer, and as tall as they are they
 * would take the names off the middle of the head (T-487).
 */
export const COMMENT_HEADER_ACTION =
  "flex h-lh shrink-0 items-center self-center";

/**
 * Around a button in a header that has words of its own, which belong on the
 * baseline of the others. An orz button contains its layout, and so has no
 * baseline to give; the empty character its sheet puts first in here has.
 */
export const COMMENT_HEADER_WORDS =
  "todou-comment-head-words inline-flex shrink-0 items-center";

/**
 * Everything that names the author — the chip, the agent badge, the edit
 * marker, a spec annotation's anchor.
 *
 * `contents` is load-bearing rather than tidy: above the breakpoint this
 * element generates no box at all, so the desktop row keeps exactly the flex
 * items it had before the group existed, and nothing in it can be pushed by
 * a wrapper that is not there. Below the breakpoint the group is one flex
 * item of the line, which is what lets the line ask a single question — do
 * the author and the time fit side by side — and move only the time when
 * they do not (T-696). It does not wrap inside: what runs out of room is the
 * badge and the name, which truncate, so the author never takes two lines
 * and pushes the time to a third. An anchor holds its line by
 * `COMMENT_HEADER_ANCHOR`.
 *
 * A state mark — `outdated`, `resolved` — sits beside the group, never in
 * it. It is one word that cannot shrink, so inside the group it would take
 * its width from the anchor (T-826). Beside the group it wraps the way the
 * time does.
 */
export const COMMENT_HEADER_IDENTITY =
  "todou-comment-identity contents max-sm:flex max-sm:min-w-0 max-sm:items-baseline";

/**
 * A spec annotation's anchor — `file · v1`, `L3–8 · v2` — inside the
 * identity group.
 *
 * Unshrinkable, so the author's name is what gives way: an ordinary flex
 * item is squeezed in proportion to its width, and an anchor allowed to
 * wrap at its spaces stood `file`, `·` and `v1` on three lines of their own
 * while the name beside it still had letters to spare (T-826).
 *
 * The cap is the last resort, for when the name is down to its avatar and
 * the anchor still does not fit: it wraps in the width that is left instead
 * of running over the Resolve button. 1.75rem is that avatar — the chip's
 * `min-w-5` — plus the group's `gap-x-2`, and has to move with either.
 */
export const COMMENT_HEADER_ANCHOR =
  "max-sm:shrink-0 max-sm:max-w-[calc(100%-1.75rem)]";

/**
 * The body region of a comment card and of the description card above them,
 * on a `CardContent`, which pads it as the card's spacing does.
 */
export const COMMENT_BODY = "todou-comment-body";

export function CommentHeaderIdentity({ children }: { children: ReactNode }) {
  return <span className={COMMENT_HEADER_IDENTITY}>{children}</span>;
}

/**
 * Everything in a header, on one baseline — the identity group, the marks, the
 * meta — held in a box of its own so that the row can centre the lot of it.
 *
 * Flexbox lays a baseline-aligned group flush with the line's cross-start, so
 * in a head that is taller than its words every pixel of the leftover would
 * fall below the names and none above them (T-487). One box around them is one
 * item, and `self-center` then moves the group as a unit. Because nothing in
 * the group is taller than the header's own text, what ends up centred is the
 * text line, and the baseline lands where the header's text puts it.
 *
 * It has to be the group and not each participant. Centring them one by one
 * would put the id and the time off the author's baseline, because boxes of
 * different heights hold their baselines at different distances from their
 * own centres — and that baseline is what T-433 and T-435 are.
 *
 * One line while the author and the time fit beside each other, and the time
 * wraps under them only when they do not, with the buttons before it.
 */
export const COMMENT_HEADER_LINE =
  "todou-comment-head-line flex min-w-0 grow flex-wrap items-baseline self-center";

export function CommentHeaderLine({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={clsx(COMMENT_HEADER_LINE, className)}>{children}</span>
  );
}

/**
 * The end of every comment's header: the comment's `#comment-N` (T-435), what
 * the reader may do with it, and when it was written. The time is last, with
 * nothing after it, so that all the times down a card's page end on one line
 * (T-1275).
 *
 * The id is out of sight until it is wanted (T-696): pointing at the comment,
 * focus inside it, or this comment being the one the address names — and on
 * a narrow screen it is never shown at all. It is
 * never shortened to `#N` to save the room — in a body that spelling is an
 * issue reference, so a reader who copied it would be pointing somewhere
 * else entirely.
 *
 * Both link to the comment in its own issue's timeline, never to the spec
 * document a spec comment is anchored to — the file/line links beside it
 * already go there, and one control cannot mean both.
 *
 * Deliberately not an `IssueLink`: the short suffix is the whole text, so
 * resolving a title would cost a request per rendered header and open a
 * preview inside a preview. A reference written *elsewhere* spells the issue
 * out (T-434); here the card around it already says which issue this is.
 */
export function CommentHeaderMeta({
  createdAt,
  comment,
  timed = true,
  children,
}: {
  createdAt: string;
  /**
   * Absent where there is nothing to point at, and the time stands alone.
   *
   * An optimistic comment has no persisted id. The temporary ids the composer
   * mints decrement (`-1 - key`), so anything testing for `-1` instead would
   * let the second unsent comment of a session claim a permalink of its own.
   *
   * The issue body is not a comment, and the card around it is already where a
   * permalink would send the reader.
   */
  comment?: { slug: string; issueNumber: number; id: number };
  /** Off where the last of `children` says the time: a phone's menu. */
  timed?: boolean;
  /** What stands before the time. */
  children?: ReactNode;
}) {
  const time = <Timestamp value={createdAt} />;
  // Wraps rather than squeezes: each part is `whitespace-nowrap`, so in a
  // container too narrow for all of them the time drops under the id instead
  // of a part being squeezed a character per line. That takes a box free to
  // shrink — no `shrink-0` here, or a five-digit id and the time hold one
  // line and run past the header at 320px. Right-justified, so a
  // second line stays against the same edge as the first.
  return (
    <span
      className="todou-comment-meta ml-auto flex flex-wrap items-baseline whitespace-nowrap"
      data-testid="comment-header-meta"
    >
      {comment && <CommentId {...comment} />}
      {children}
      {!timed ? null : comment ? (
        <CommentLink {...comment} className="todou-comment-meta-time">
          {time}
        </CommentLink>
      ) : (
        <span className="todou-comment-meta-time">{time}</span>
      )}
    </span>
  );
}

function CommentLink({
  slug,
  issueNumber,
  id,
  ...link
}: {
  slug: string;
  issueNumber: number;
  id: number;
} & Pick<ComponentProps<"a">, "className" | "tabIndex" | "children"> & {
    "data-target"?: string;
  }) {
  const returnState = useReturnLinkState();
  return (
    <CardLink
      slug={slug}
      number={issueNumber}
      hash={commentAnchor(id)}
      // The anchor is a destination, not a scroll: arriving at it is
      // useTimelineAnchor's job, and it has collapsed runs to open first.
      hashScrollIntoView={false}
      state={returnState}
      {...link}
    />
  );
}

/**
 * The one span the reader can select on its own, so a drag across it copies the
 * suffix and nothing else — no author, no timestamp, and no issue ref quietly
 * appended (T-427).
 *
 * Hidden with opacity and not removed, above the breakpoint: the space stays
 * held, so pointing at a comment never moves its buttons or wraps its header.
 * Below it the id is never drawn, not even on the comment the address names:
 * there is no pointer to bring it back, every pixel of the first line is spoken
 * for, and the menu's Copy reference is how a phone reaches it.
 *
 * Tab goes past it, to the time, which leads to the same place.
 */
function CommentId(comment: { slug: string; issueNumber: number; id: number }) {
  const named = useCommentNamed(comment.slug, comment.issueNumber, comment.id);
  return (
    <CommentLink
      {...comment}
      tabIndex={-1}
      className="todou-comment-id select-all max-sm:hidden"
      data-target={named ? "" : undefined}
    >{`#${commentAnchor(comment.id)}`}</CommentLink>
  );
}

/** Whether the address names this comment. */
export function useCommentNamed(
  slug: string,
  issueNumber: number,
  commentId: number,
): boolean {
  const anchor = commentAnchor(commentId);
  // Read off the address rather than off the timeline's landing: CSS
  // `:target` would do it for free, but the router moves between hashes
  // with pushState, which `:target` never sees. The selector returns a
  // boolean, so a header re-renders when its own answer flips and not on
  // every navigation.
  return useRouterState({
    select: (s) =>
      s.location.hash === anchor &&
      s.location.pathname === `/projects/${slug}/issues/${issueNumber}`,
  });
}
