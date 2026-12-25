import { clsx } from "clsx";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { RefTitle } from "@/components/shared/ref-title.tsx";
import {
  allocateCommentRef,
  splitCommentIssueRef,
} from "@/lib/comment-ref-layout.ts";
import { pixels, segmentMetrics, textWidth } from "@/lib/ref-text-metrics.ts";

export type CommentReferenceProps = {
  spelled: string;
  slug: string;
  prefix: string | null;
  number: number;
  commentId: number;
  title: string | null;
  refLeads: boolean;
  inBody: boolean;
  capTitle: boolean;
  author: string;
  current: boolean;
};

type SegmentLayout = {
  width: number;
  tailWidth: number;
  tailCount: number;
  clipped: boolean;
};
type Layout = {
  segments: SegmentLayout[];
  wrap: boolean;
};

function contentContainer(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent) {
    const { display } = getComputedStyle(parent);
    if (
      display !== "" &&
      display !== "none" &&
      display !== "contents" &&
      display !== "inline" &&
      !display.startsWith("inline-")
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

/** Contents of the existing navigable issue link; never creates another link. */
export function CommentReference({
  spelled,
  slug,
  prefix,
  number,
  commentId,
  title,
  refLeads,
  inBody,
  capTitle,
  author,
  current,
}: CommentReferenceProps) {
  const root = useRef<HTMLSpanElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const parts = useMemo(
    () => (current ? [] : splitCommentIssueRef(spelled, slug, prefix, number)),
    [spelled, slug, prefix, number, current],
  );
  const suffix = `#comment-${commentId}`;
  const shownTitle = current ? null : title;

  // The effect measures the committed text nodes, so identity changes must
  // remeasure even when the parent box and font have not changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: parts and suffix are the DOM measurement inputs.
  useLayoutEffect(() => {
    const element = root.current;
    if (!inBody || !element) return;
    const container = contentContainer(element);
    if (!container) return;
    const anchor = element.closest("a");
    let disposed = false;
    const measure = () => {
      // Keep observing the nearest container while a closed details/hidden
      // ancestor gives it no box; opening it must not use an outer width.
      if (disposed || container.clientWidth === 0) return;
      const containerStyle = getComputedStyle(container);
      let available =
        container.clientWidth -
        pixels(containerStyle.paddingLeft) -
        pixels(containerStyle.paddingRight) +
        // The flow guard pays for the cloned edge on behalf of inline author
        // text. This allocator already charges that edge below; do not pay twice.
        pixels(containerStyle.getPropertyValue("--ref-chip-gutter"));
      if (anchor) {
        const style = getComputedStyle(anchor);
        available -=
          pixels(style.paddingLeft) +
          pixels(style.paddingRight) +
          pixels(style.borderLeftWidth) +
          pixels(style.borderRightWidth);
        // The end edge a second time: `box-decoration-break: clone` repeats
        // it on every fragment, and Chromium reserves only the opening edge
        // when it breaks the line, so content runs to the paragraph's own
        // edge and the cloned closing box is drawn past it — 1.63px at 390px.
        available -=
          pixels(style.paddingRight) + pixels(style.borderRightWidth);
        const icon = anchor.querySelector(".todou-issue-link-icon");
        if (icon) {
          const iconStyle = getComputedStyle(icon);
          available -=
            icon.getBoundingClientRect().width +
            pixels(iconStyle.marginLeft) +
            pixels(iconStyle.marginRight);
        }
      }
      available = Math.max(0, available);
      const segments = Array.from(
        element.querySelectorAll<HTMLElement>("[data-comment-segment]"),
      );
      const metrics = segments.map((segment) => segmentMetrics(segment));
      const fixed = Array.from(
        element.querySelectorAll<HTMLElement>('[data-ref-part="fixed"]'),
      ).reduce((sum, part) => sum + textWidth(part), 0);
      // happy-dom has no text geometry. Leave its original DOM intact; only
      // real measurements (or deliberate test doubles) drive allocation.
      if (fixed === 0 && metrics.every(({ full }) => full === 0)) return;
      const allocation = allocateCommentRef(available, fixed, metrics);
      const next: Layout = {
        wrap: allocation.wrap,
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
    observer?.observe(container);
    const chromeObserver =
      anchor && typeof MutationObserver !== "undefined"
        ? new MutationObserver(measure)
        : null;
    if (anchor) {
      chromeObserver?.observe(anchor, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      disposed = true;
      observer?.disconnect();
      chromeObserver?.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [inBody, parts, suffix]);

  const active = inBody ? layout : null;
  let segmentIndex = 0;
  const issue = parts.map((part) => {
    if (part.kind === "fixed") {
      return (
        <span key={`${part.kind}-${part.text}`} data-ref-part="fixed">
          {part.text}
        </span>
      );
    }
    const allocation = active?.segments[segmentIndex++];
    const chars = Array.from(part.text);
    const tailCount = allocation?.tailCount ?? 1;
    return (
      <span
        key={`${part.kind}-${part.text}`}
        data-comment-segment={part.kind}
        data-comment-clipped={allocation?.clipped || undefined}
        className="todou-comment-reference-segment"
      >
        <span
          data-ref-part={part.kind}
          className="todou-comment-reference-head"
          style={
            allocation?.clipped
              ? { width: Math.max(0, allocation.width - allocation.tailWidth) }
              : undefined
          }
        >
          {chars.slice(0, -tailCount).join("")}
        </span>
        <span data-ref-part={part.kind}>
          {chars.slice(-tailCount).join("")}
        </span>
      </span>
    );
  });
  const comment = <span data-ref-part="fixed">{suffix}</span>;
  const titleNode =
    shownTitle === null ? null : inBody ? (
      <RefTitle
        title={shownTitle}
        cap={capTitle}
        className="todou-comment-reference-title"
        data-comment-title
      />
    ) : (
      <span data-comment-title className="todou-comment-reference-title">
        {shownTitle}
      </span>
    );
  const decoration = <span data-comment-decoration>{" · "}</span>;
  return (
    <span
      ref={root}
      className={clsx(
        "todou-comment-reference",
        inBody && "todou-comment-reference--place-body",
      )}
    >
      <span
        data-comment-ref
        data-comment-wrap={active?.wrap || undefined}
        data-comment-has-title={shownTitle !== null || undefined}
        className="todou-comment-reference-ref"
      >
        {titleNode && !refLeads ? (
          <>
            {titleNode}
            {decoration}
          </>
        ) : null}
        <span className="todou-comment-reference-identity">
          {issue}
          {titleNode && refLeads ? null : comment}
        </span>
        {titleNode && refLeads ? (
          <>
            <span data-comment-decoration> </span>
            {titleNode}
            {decoration}
            <span className="todou-comment-reference-identity">{comment}</span>
          </>
        ) : null}
      </span>
      <span data-comment-author className="todou-comment-reference-author">
        {` by ${author}`}
      </span>
      {/* `keep-all` on the author also removes the break between the name's
          last character and the prose after the chip (T-720). */}
      {inBody ? <wbr /> : null}
    </span>
  );
}
