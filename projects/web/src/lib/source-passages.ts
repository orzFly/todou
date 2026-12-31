import { formatAnchorRange } from "@todou/shared";
import { pickedIn, type SelectionEnds } from "./quote-selection.ts";
import type {
  PassageMatch,
  PassageStop,
  PassageSurface,
  PassageTarget,
} from "./spec-passages.ts";

/** The half of pierre's `File` and `FileDiff` this asks for. */
export type PierreLines = {
  setSelectedLines: (
    range: {
      start: number;
      end: number;
      side?: "additions" | "deletions";
      endSide?: "additions" | "deletions";
    } | null,
    options?: { notify?: boolean },
  ) => void;
  /** Shows a line a diff keeps folded. */
  revealLine?: (line: number) => boolean;
  expandHunk?: (index: number, direction: "up" | "down" | "both") => void;
};

/**
 * What pierre's shadow root is told besides, over its own sheet: the line the
 * focus is on has orz's ring, and the text of a chosen line is not washed a
 * second time by the selection its button hangs from.
 */
export const PASSAGE_ROWS_CSS = `
[data-line]:focus-visible, [data-separator-wrapper]:focus-visible {
  outline: 2px solid var(--orz-ring);
  outline-offset: -2px;
}
[data-line]:focus:not(:focus-visible), [data-separator-wrapper]:focus:not(:focus-visible) {
  outline: none;
}
[data-selected-line]::selection, [data-selected-line] *::selection {
  background-color: transparent;
}
`;

const MOST_MATCHES = 500;

/**
 * The ends with the one first that is drawn first. A browser tells them in the
 * document's order, and there every row, in the shadow root, is ahead of all
 * the comments between the rows (T-1316).
 */
function asDrawn(
  shadow: ShadowRoot | null | undefined,
  { start, end }: SelectionEnds,
): SelectionEnds {
  const [from, to] = [start, end].map(({ node }) => {
    const own = node instanceof Element ? node : node.parentElement;
    return own?.closest("[slot]")?.assignedSlot ?? node;
  }) as [Node, Node];
  // Of a place outside the file the two orders are the same.
  return shadow?.contains(from) &&
    shadow.contains(to) &&
    from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_PRECEDING
    ? { start: end, end: start }
    : { start, end };
}

/** Frames to wait for a line pierre has still to draw. */
const PATIENCE = 30;

export function sourcePassages({
  root,
  path,
  body,
  drawn,
  stage,
}: {
  /** Holds the one `diffs-container` of the file. */
  root: HTMLElement;
  path: string;
  /** The side new comments are on. */
  body: string;
  /** What pierre last drew it with, or null before it has. */
  drawn: () => PierreLines | null;
  stage: (range: { start: number; end: number; old: boolean }) => void;
}): PassageSurface {
  const bodyLines = body.replace(/\n$/, "").split("\n");

  const stops = (): PassageStop[] => {
    const shadow = root.querySelector("diffs-container")?.shadowRoot;
    const rows = shadow?.querySelectorAll<HTMLElement>(
      "[data-content] > [data-line], [data-content] > [data-separator][data-expand-index]",
    );
    return [...(rows ?? [])].map((row) => {
      if (row.dataset.line === undefined) {
        // The gutter's draws the bar, over the width of both columns.
        const el =
          shadow?.querySelector<HTMLElement>(
            `[data-gutter] > [data-expand-index="${row.dataset.expandIndex}"] > [data-separator-wrapper]`,
          ) ?? row;
        const button = el.querySelector("[data-expand-button]");
        const direction = button?.hasAttribute("data-expand-up")
          ? "up"
          : button?.hasAttribute("data-expand-down")
            ? "down"
            : "both";
        return {
          el,
          lines: null,
          open: () =>
            drawn()?.expandHunk?.(Number(row.dataset.expandIndex), direction),
        };
      }
      const line = Number(row.dataset.line);
      return {
        el: row,
        lines: { start: line, end: line },
        old: row.dataset.lineType === "change-deletion",
      };
    });
  };

  /**
   * A run with a line of the new side in it is on the new side: a comment is
   * on one version, and the new one is the one under review.
   */
  const target = (over: PassageStop[]): PassageTarget | null => {
    const held = over.filter((stop) => stop.lines !== null);
    const now = held.filter((stop) => stop.old !== true);
    const old = now.length === 0;
    const numbers = (old ? held : now).flatMap((stop) =>
      stop.lines === null ? [] : [stop.lines.start],
    );
    if (numbers.length === 0) return null;
    const start = Math.min(...numbers);
    const end = Math.max(...numbers);
    return {
      label: formatAnchorRange({ line_start: start, line_end: end }),
      stage: () => stage({ start, end, old }),
    };
  };

  const side = (stop: PassageStop) =>
    stop.old === true ? ("deletions" as const) : ("additions" as const);

  const paint = (over: PassageStop[]) => {
    const held = over.filter((stop) => stop.lines !== null);
    const first = held[0];
    const last = held.at(-1);
    drawn()?.setSelectedLines(
      first?.lines == null || last?.lines == null
        ? null
        : {
            start: first.lines.start,
            side: side(first),
            end: last.lines.start,
            endSide: side(last),
          },
      { notify: false },
    );
  };

  const stopAt = (line: number) =>
    stops().find((stop) => stop.lines?.start === line && stop.old !== true);

  const match = (start: number, end: number): PassageMatch => ({
    label: formatAnchorRange({ line_start: start, line_end: end }),
    stage: () => stage({ start, end, old: false }),
    stop: () => stopAt(start),
    show: () => {
      let frame = 0;
      let left = PATIENCE;
      drawn()?.revealLine?.(start);
      const draw = () => {
        const first = stopAt(start);
        if (first === undefined) {
          if (left-- > 0) frame = requestAnimationFrame(draw);
          return;
        }
        paint([first, stopAt(end) ?? first]);
        first.el.scrollIntoView({ block: "center", behavior: "instant" });
      };
      frame = requestAnimationFrame(draw);
      return () => {
        cancelAnimationFrame(frame);
        paint([]);
      };
    },
  });

  return {
    root,
    path,
    stops,
    wordCount: () => 0,
    target,
    paint,
    range: (over) => {
      const held = over.filter((stop) => stop.lines !== null);
      const first = held[0]?.el;
      const last = held.at(-1)?.el;
      if (first === undefined || last === undefined) return null;
      const end: [Node, number] = [last, last.childNodes.length];
      if (held.some(({ el }) => el.textContent?.trim() !== "")) {
        return { start: [first, 0], end };
      }
      // Nothing is selected in a line with nothing in it, and no button comes
      // up over that. The break between it and the line before is something.
      const all = stops().filter((stop) => stop.lines !== null);
      const at = all.findIndex((stop) => stop.el === first);
      const before = all[at - 1]?.el;
      if (before !== undefined) {
        return { start: [before, before.childNodes.length], end };
      }
      const after = all[at + held.length]?.el;
      return { start: [first, 0], end: after === undefined ? end : [after, 0] };
    },
    selected: () => {
      const shadow = root.querySelector("diffs-container")?.shadowRoot;
      const selection = window.getSelection();
      // `getRangeAt` stops at the shadow root's edge.
      const [over] =
        shadow && selection?.getComposedRanges
          ? selection.getComposedRanges({ shadowRoots: [shadow] })
          : [];
      if (over === undefined || over.collapsed) return null;
      const ends = asDrawn(shadow, {
        start: { node: over.startContainer, offset: over.startOffset },
        end: { node: over.endContainer, offset: over.endOffset },
      });
      // All of the page, for a drag that goes on past the file is on no one.
      // Of the file's own only its rows, which are in the shadow root, and not
      // the comments between them, where a drag may start or end as well, and
      // over which WebKit goes on from the line above.
      const { start, end } = pickedIn(document.body, ends, root) ?? ends;
      const all = stops();
      const from = all.findIndex(({ el }) => el.contains(start.node));
      const to = all.findIndex(({ el }) => el.contains(end.node));
      if (from < 0 || to < 0) return null;
      const found = target(all.slice(from, to + 1));
      return found === null ? null : { target: found, at: start.node };
    },
    find: (query) => {
      if (query.kind === "lines") {
        return query.start < 1 || query.start > bodyLines.length
          ? []
          : [match(query.start, Math.min(query.end, bodyLines.length))];
      }
      const wanted = query.text.toLowerCase();
      return bodyLines
        .flatMap((line, i) =>
          line.toLowerCase().includes(wanted) ? [match(i + 1, i + 1)] : [],
        )
        .slice(0, MOST_MATCHES);
    },
  };
}
