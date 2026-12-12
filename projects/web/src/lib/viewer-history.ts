import type { HistoryState } from "@tanstack/react-router";
import { type CardFrom, parseCardFrom } from "@/lib/card-from.ts";

/**
 * Where an open attachment viewer lives in the browser history (T-807): a
 * mark on the entry it occupies, and, for a file on the card, the address.
 *
 * The mark is what tells the entry apart from the page under it. A
 * comparison or a diagram has nothing the address could name, so without the
 * mark its entry would be indistinguishable from the one it was opened on,
 * and the unsaved-work guard would take stepping back from it for leaving the
 * page.
 */

/** The search parameter naming the card file the viewer shows. */
export const ATTACHMENT_PARAM = "attachment";

/** The history-state key the mark lives under; everything else is somebody else's. */
const MARK_KEY = "todouViewer";

export type ViewerMark = {
  /** Names what this entry shows in the tab's memory. */
  id: string;
  /**
   * The entry was pushed by opening the viewer, so closing steps back over
   * it. False on an entry the reader reached by its address, where stepping
   * back would leave the page.
   */
  stacked: boolean;
};

export function viewerMarkOf(state: unknown): ViewerMark | undefined {
  if (typeof state !== "object" || state === null) return undefined;
  const mark = (state as Record<string, unknown>)[MARK_KEY];
  if (typeof mark !== "object" || mark === null) return undefined;
  const { id, stacked } = mark as Record<string, unknown>;
  return typeof id === "string" && typeof stacked === "boolean"
    ? { id, stacked }
    : undefined;
}

/**
 * `HistoryState` is an empty interface until somebody augments it, and the
 * weak-type rule rejects an object with a field of its own; intersecting it
 * back in is what makes the value assignable (see `ReturnLinkState`).
 */
export function withViewerMark(
  state: HistoryState,
  mark: ViewerMark | undefined,
): HistoryState & { [MARK_KEY]?: ViewerMark } {
  const { [MARK_KEY]: _, ...rest } = state as Record<string, unknown>;
  return mark === undefined ? rest : { ...rest, [MARK_KEY]: mark };
}

/**
 * The filename the parameter carries. The router reads every search value as
 * JSON first, so a hand-typed `?attachment=123` arrives as a number; the
 * router's own writes quote such a name, and it comes back a string.
 */
export function attachmentParamOf(value: unknown): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

/**
 * Whether the address names this file. Names are unique on a card without
 * regard to case (T-269), so a case-folded match is still exactly one file,
 * and an address retyped in another case still finds it.
 */
export function namesAttachment(param: string, filename: string): boolean {
  return (
    param.normalize("NFC").toLowerCase() ===
    filename.normalize("NFC").toLowerCase()
  );
}

/**
 * The issue page's URL model: the card file open in the viewer, by name, and
 * the collection the card was opened from (T-936), which the spec page's
 * address carries as well.
 */
export function parseViewerSearch(search: Record<string, unknown>): {
  attachment?: string;
  from?: CardFrom;
} {
  return {
    attachment: attachmentParamOf(search[ATTACHMENT_PARAM]),
    from: parseCardFrom(search.from),
  };
}

export function withAttachmentParam(
  search: Record<string, unknown>,
  attachment: string | undefined,
): Record<string, unknown> {
  const { [ATTACHMENT_PARAM]: _, ...rest } = search;
  return attachment === undefined
    ? rest
    : { ...rest, [ATTACHMENT_PARAM]: attachment };
}

export type HistoryPlace = {
  pathname: string;
  search: Record<string, unknown>;
  state: unknown;
};

/**
 * Whether moving between two entries only opens, closes or pages a viewer:
 * the same page, the same search apart from the viewer's own parameter, and
 * a different viewer on screen. The page stays mounted across such a step,
 * so nothing typed into it is lost and nothing under the viewer should move.
 */
export function isViewerStep(from: HistoryPlace, to: HistoryPlace): boolean {
  if (from.pathname !== to.pathname) return false;
  const { [ATTACHMENT_PARAM]: fromAttachment, ...fromRest } = from.search;
  const { [ATTACHMENT_PARAM]: toAttachment, ...toRest } = to.search;
  if (canonical(fromRest) !== canonical(toRest)) return false;
  return (
    attachmentParamOf(fromAttachment) !== attachmentParamOf(toAttachment) ||
    viewerMarkOf(from.state)?.id !== viewerMarkOf(to.state)?.id
  );
}

function canonical(search: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(search)
      .filter((key) => search[key] !== undefined)
      .sort()
      .map((key) => [key, search[key]]),
  );
}
