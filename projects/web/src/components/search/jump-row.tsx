import { clsx } from "clsx";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { type Byline, StackedByline } from "@/components/search/byline.tsx";
import { ISSUE_REF_FACE } from "@/components/shared/issue-ref.tsx";
import {
  allocateCommentRef,
  type RefIdentity,
  refTokenParts,
} from "@/lib/comment-ref-layout.ts";
import { pixels, segmentMetrics } from "@/lib/ref-text-metrics.ts";

type Elision = {
  width: number;
  tailWidth: number;
  tailCount: number;
  clipped: boolean;
};

type Layout = { segments: Elision[]; wrap: boolean; available: number };

/**
 * Where the icon sits on a row that has a byline under it: one line tall and
 * centred in it, which is what the row's own `items-center` did for it when
 * the first line was the whole row.
 */
const SLOT = "mt-px flex h-[1lh] shrink-0 items-center self-start";

/**
 * One elided run of a ref token: a fixed-width head carrying the browser's own
 * ellipsis, then the last character or three.
 *
 * Only ever rendered for a run the allocator actually clipped. A row with room
 * for its ref keeps one text node per element, exactly as it had before any of
 * this existed, which is what lets "short refs are untouched" be checked as
 * literal geometry rather than as a resemblance.
 */
function Segment({
  text,
  allocation,
  wrap,
}: {
  text: string;
  allocation: Elision | undefined;
  wrap: boolean;
}) {
  if (allocation === undefined || !allocation.clipped) return text;
  const chars = Array.from(text);
  return (
    <span
      className={
        wrap ? "wrap-anywhere" : "inline-block align-baseline whitespace-nowrap"
      }
    >
      <span
        className="inline-block overflow-hidden align-bottom text-ellipsis whitespace-nowrap"
        style={{ width: Math.max(0, allocation.width - allocation.tailWidth) }}
      >
        {chars.slice(0, -allocation.tailCount).join("")}
      </span>
      <span>{chars.slice(-allocation.tailCount).join("")}</span>
    </span>
  );
}

/**
 * The inside of a search row that leads with a ref token — the offer panel's
 * rows and the search page's jump banner, which show the same four kinds of
 * row and used to share only their shape.
 *
 * Every one of them had exactly one thing that could give width up, the title
 * in the middle, and a 97-character ref beside it drove that title to 0px and
 * then kept going: 925px of page off the side of the banner, and 972px of row
 * out of reach inside the panel, where the panel's own `overflow-y-auto` turns
 * the overflow horizontal and hides it instead (T-446). So the token elides in
 * the middle like the body's comment chip does, through the same allocator.
 *
 * A row that points at a comment says who wrote it on a line of its own, the
 * byline a search hit has on a phone (T-869). The panel is about 340px wide at
 * every viewport, and on the first line an avatar and an agent badge could
 * only have been paid for out of the title or the name.
 *
 * The complete spelling stays in `title`. There is no copy affordance here on
 * purpose: a reader looking at one of these rows typed the ref into the box
 * themselves, or arrived through a `?q=` that still holds it.
 *
 * The caller keeps its own row element, its link semantics and its icon; this
 * is only what goes inside.
 */
export function JumpRowBody({
  icon,
  spelled,
  identity,
  refClassName,
  refColumn,
  lead,
  text,
  textClassName,
  byline = null,
  trailing,
}: {
  /** The row's leading glyph, or the blank box a row uses in its place. */
  icon: React.ReactNode;
  /** The token as written, which is also what hovering it reveals. */
  spelled: string;
  /** The card it names, where one is known; `null` elides the token whole. */
  identity: RefIdentity | null;
  refClassName?: string;
  /**
   * The width every ref in this row's list takes, from `refColumnWidth`, so
   * the titles line up (T-879). Never more than the room the token has: a
   * column wider than that would push the row out of its panel, which is
   * what the elision exists to prevent.
   */
  refColumn?: string;
  /**
   * One unshrinkable element between the token and the text — the project
   * icon. Its measured width comes off the budget, so it has to be a single
   * element rather than a fragment.
   */
  lead?: React.ReactNode;
  /** The middle column: a card's title, a project's name, a link's host. */
  text: React.ReactNode;
  textClassName?: string;
  /** Who wrote the comment, for the rows that point at one. */
  byline?: (Byline & { hidden: boolean }) | null;
  /** The status pill, where the row carries one. */
  trailing?: React.ReactNode;
}) {
  const block = useRef<HTMLSpanElement>(null);
  const token = useRef<HTMLSpanElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const parts = refTokenParts(spelled, identity);
  // Every call site builds its identity inline, so the parts are a new array
  // on each render and cannot themselves say whether the token changed.
  const signature = parts.map((part) => `${part.kind}:${part.text}`).join(" ");

  // The runs are measured against the elements they are rendered in, not read
  // back out of them: a run that is already elided has lost the characters the
  // next allocation has to weigh, so the widths come off the original strings.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the token is the measurement input, and a byline moves the block it is measured in.
  useLayoutEffect(() => {
    const element = block.current;
    if (element === null) return;
    let disposed = false;
    const measure = () => {
      const styled = token.current;
      // The row is laid out by flex, so this box is the leftover after the
      // icon, the gaps around it and the status pill have been paid for —
      // which is the whole budget, and the reason none of it is a constant.
      if (disposed || styled === null || element.clientWidth === 0) return;
      const children = [...element.children];
      const gap = pixels(getComputedStyle(element).columnGap);
      const reserved = children
        .filter((child) => !child.hasAttribute("data-jump-part"))
        .reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
      const available = Math.max(
        0,
        element.clientWidth - gap * Math.max(0, children.length - 1) - reserved,
      );
      const metrics = parts
        .filter((part) => part.kind !== "fixed")
        .map((part) => segmentMetrics(styled, part.text));
      const fixed = parts
        .filter((part) => part.kind === "fixed")
        .reduce((sum, part) => sum + segmentMetrics(styled, part.text).full, 0);
      // happy-dom has no text geometry. Leave its original DOM intact; only
      // real measurements (or deliberate test doubles) drive allocation.
      if (fixed === 0 && metrics.every(({ full }) => full === 0)) return;
      const allocation = allocateCommentRef(available, fixed, metrics);
      const next: Layout = {
        wrap: allocation.wrap,
        available,
        segments: metrics.map((metric, index) => {
          const width = allocation.widths[index];
          const three = !allocation.wrap && metric.threeWidth <= width;
          return {
            width,
            tailWidth: three ? metric.tailThreeWidth : metric.tailWidth,
            tailCount: three ? 3 : 1,
            clipped: width < metric.full - 0.01,
          };
        }),
      };
      setLayout((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [signature, byline === null]);

  const wrap = layout?.wrap ?? false;
  const elided = layout?.segments.some(({ clipped }) => clipped) ?? false;

  let run = 0;
  // Wrapping is the last resort under the elision, and it is switched on only
  // once the allocator says the line cannot close — never left on. Flex breaks
  // lines by each item's *content* width before anything shrinks, so a
  // standing `flex-wrap` sends the title to a row of its own the moment it is
  // longer than the space left, instead of letting it give that space up,
  // which is the one thing every row here has always done. `items-center`
  // and the gap are the row's own, so an unelided row sits exactly where its
  // parts would by themselves.
  const first = (
    <span
      ref={block}
      data-jump-row
      className={clsx(
        "flex min-w-0 flex-1 items-center gap-x-[inherit]",
        wrap && "flex-wrap",
      )}
    >
      <span
        ref={token}
        data-jump-part
        title={spelled}
        className={clsx(
          ISSUE_REF_FACE,
          // What `shrink-0` used to buy, without refusing to shrink: a ref
          // is full of hyphens and slashes, every one of them a break
          // opportunity, so a token that may shrink breaks itself across two
          // lines the moment the title stops covering for it. The allocated
          // head widths are what this row narrows by; the text itself stays
          // on one line until the allocator says no one line will do.
          wrap ? "wrap-anywhere" : "whitespace-nowrap",
          refClassName,
        )}
        style={
          refColumn === undefined
            ? undefined
            : {
                minWidth:
                  layout === null
                    ? refColumn
                    : `min(${refColumn}, ${layout.available}px)`,
              }
        }
      >
        {elided
          ? parts.map((part, at) =>
              part.kind === "fixed" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: the token is rebuilt whole, so position is its identity.
                <Fragment key={at}>{part.text}</Fragment>
              ) : (
                <Segment
                  // biome-ignore lint/suspicious/noArrayIndexKey: the token is rebuilt whole, so position is its identity.
                  key={at}
                  text={part.text}
                  allocation={layout?.segments[run++]}
                  wrap={wrap}
                />
              ),
            )
          : spelled}
      </span>
      {lead}
      <span data-jump-part className={clsx("truncate", textClassName)}>
        {text}
      </span>
    </span>
  );

  if (byline === null) {
    return (
      <>
        {icon}
        {first}
        {trailing}
      </>
    );
  }
  // The status shares the first line with the block, so the column below
  // runs to the row's own edge and the byline under it does too: stopped
  // short of the status, a 390px panel left the name of a hidden comment at
  // `B…` (T-869). Both gaps are the row's, inherited through the column. The
  // pixel over it is what a row of one line has, centred in orz's least height.
  return (
    <>
      <span data-jump-slot className={SLOT}>
        {icon}
      </span>
      <span className="my-px flex min-w-0 flex-1 flex-col gap-x-[inherit] gap-y-1">
        <span
          data-jump-line
          className="flex min-w-0 items-center gap-x-[inherit]"
        >
          {first}
          {trailing}
        </span>
        <StackedByline
          data-jump-byline
          byline={byline}
          hidden={byline.hidden}
        />
      </span>
    </>
  );
}
