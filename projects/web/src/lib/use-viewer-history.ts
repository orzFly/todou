import {
  type AnyRouter,
  type HistoryLocation,
  type RouterHistory,
  useRouter,
} from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ATTACHMENT_PARAM,
  attachmentParamOf,
  isViewerStep,
  type ViewerMark,
  viewerMarkOf,
  withAttachmentParam,
  withViewerMark,
} from "@/lib/viewer-history.ts";

/**
 * What each viewer entry shows, for as long as the tab lives. Not the history
 * state itself: a viewer's sets carry functions (each file's `load`), which
 * the browser cannot clone into an entry. A reload empties this; an entry
 * whose address names a card file still reopens from the address, and the
 * others come back closed.
 */
const held = new Map<string, { scope: string; value: unknown }>();
/** Far more entries than a reader steps back through; only bounds a long session. */
const HELD_MAX = 200;

function hold(id: string, scope: string, value: unknown) {
  held.delete(id);
  held.set(id, { scope, value });
  if (held.size > HELD_MAX) {
    const oldest = held.keys().next().value;
    if (oldest !== undefined) held.delete(oldest);
  }
}

/**
 * Random rather than counted: marks outlive a reload in the history while
 * the memory above does not, and a counter restarting at 1 would hand an old
 * entry's mark to a new viewer.
 */
function newMarkId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

/** How a viewer's value and the `attachment` search parameter name each other. */
export type ViewerAddress<T> = {
  /** The name of the card file `value` shows, when the address can name it. */
  attachmentOf(value: T): string | undefined;
  /**
   * What the address's attachment shows; null while that cannot be told yet
   * or when it names nothing here. Keep one identity per answer: it is
   * remembered against the parameter and this function.
   */
  valueFor(attachment: string): T | null;
};

/**
 * A viewer's open state held by the browser history (T-807), following the
 * Overlays › Closing rule of `@orz/ui`'s guidelines: opening pushes an entry,
 * so the reader's back closes it; paging, or opening something else from
 * inside, replaces that entry; closing steps back over it, or, on an entry
 * reached by its address, replaces the address without the viewer.
 *
 * `scope` keeps nested viewers apart: each reads only what it opened itself.
 * With an `address`, a card file is also written into the URL, and an entry
 * whose URL names one opens on it.
 *
 * Outside a router there is no history to hold it, and the viewer keeps its
 * own state as before: the editor and its tray are mounted on their own in
 * component tests.
 */
export function useViewerHistory<T>(
  scope: string,
  address?: ViewerAddress<T>,
): readonly [T | null, (next: T | null) => void] {
  const router = useRouter({ warn: false }) as AnyRouter | null | undefined;
  const history: RouterHistory | undefined = router?.history;
  // The history rather than the router's state: it moves the moment an entry
  // is written or the browser steps, while the router's state waits for its
  // load to finish.
  const subscribe = useCallback(
    (onChange: () => void) => history?.subscribe(onChange) ?? (() => {}),
    [history],
  );
  const location = useSyncExternalStore(
    subscribe,
    () => history?.location ?? null,
  );
  const mark = location === null ? undefined : viewerMarkOf(location.state);
  const markId = mark?.id;
  const stacked = mark?.stacked ?? false;
  const index = location?.state.__TSR_index ?? 0;
  const attachment =
    location === null || router == null
      ? undefined
      : attachmentParamOf(
          router.options.parseSearch(location.search)[ATTACHMENT_PARAM],
        );
  // Re-reads the memory after this viewer's own writes. A page within a
  // comparison changes neither the address nor the mark, so the router sees
  // the same location and writes no entry that would re-render this.
  const [, reread] = useReducer((n: number) => n + 1, 0);
  const [local, setLocal] = useState<T | null>(null);

  const valueFor = address?.valueFor;
  const fromAddress = useMemo(
    () =>
      attachment === undefined || valueFor === undefined
        ? null
        : valueFor(attachment),
    [attachment, valueFor],
  );
  const mine = markId === undefined ? undefined : held.get(markId);
  const value =
    mine !== undefined && mine.scope === scope
      ? (mine.value as T | null)
      : fromAddress;

  const latest = useRef({ value, markId, stacked, index, address });
  latest.current = { value, markId, stacked, index, address };
  // The entry a close has already stepped back from: the library reports a
  // second close too (two quick Escapes), and stepping back twice would leave
  // the page.
  const leaving = useRef<number | null>(null);
  useEffect(
    () =>
      history?.subscribe(() => {
        leaving.current = null;
      }),
    [history],
  );
  useEffect(
    () => (router == null ? undefined : retainStillSteps(router)),
    [router],
  );

  const set = useCallback(
    (next: T | null) => {
      if (router == null) return;
      const current = latest.current;
      const here = router.history.location.state.__TSR_index;
      if (next === null) {
        if (current.value === null) return;
        // The history has moved since this render: what the reader asked to
        // close is already gone, and acting on it would close the wrong entry.
        if (here !== current.index || leaving.current === here) return;
        if (current.stacked) {
          leaving.current = here;
          router.history.back({ ignoreBlocker: true });
          return;
        }
        writeEntry(router, {
          replace: true,
          mark: undefined,
          attachment: current.address === undefined ? false : undefined,
        });
        latest.current = {
          ...current,
          value: null,
          markId: undefined,
          stacked: false,
        };
        reread();
        return;
      }
      const opening = current.value === null;
      const mark: ViewerMark = {
        id: opening ? newMarkId() : (current.markId ?? newMarkId()),
        stacked: opening ? true : current.stacked,
      };
      hold(mark.id, scope, next);
      writeEntry(router, {
        replace: !opening,
        mark,
        attachment:
          current.address === undefined
            ? false
            : current.address.attachmentOf(next),
      });
      // Until this hook renders the new entry, a second open (a double click)
      // must page this one rather than push another.
      latest.current = {
        ...current,
        value: next,
        markId: mark.id,
        stacked: mark.stacked,
        index: opening ? current.index + 1 : current.index,
      };
      reread();
    },
    [router, scope],
  );

  return router == null ? [local, setLocal] : [value, set];
}

/**
 * Write the entry. The scroll position stays where the reader left it — the
 * router otherwise scrolls to the top or to the hash after every navigation —
 * and the unsaved-work guard is not consulted: the page under the viewer
 * stays mounted, so nothing typed into it can be lost.
 *
 * `attachment: false` leaves the search alone (a viewer with no address).
 */
function writeEntry(
  router: AnyRouter,
  {
    replace,
    mark,
    attachment,
  }: {
    replace: boolean;
    mark: ViewerMark | undefined;
    attachment: string | undefined | false;
  },
) {
  void router.navigate({
    to: ".",
    search:
      attachment === false
        ? true
        : (prev: Record<string, unknown>) =>
            withAttachmentParam(prev, attachment),
    hash: true,
    state: (prev) => withViewerMark(prev, mark),
    replace,
    resetScroll: false,
    hashScrollIntoView: false,
    ignoreBlocker: true,
  });
}

let still: { router: AnyRouter; users: number; stop: () => void } | null = null;

/** Holds `keepStillOnViewerSteps` installed while any viewer is mounted. */
function retainStillSteps(router: AnyRouter): () => void {
  if (still?.router !== router) {
    still?.stop();
    still = { router, users: 0, stop: keepStillOnViewerSteps(router) };
  }
  const mine = still;
  mine.users += 1;
  return () => {
    mine.users -= 1;
    if (mine.users === 0 && still === mine) {
      mine.stop();
      still = null;
    }
  };
}

/**
 * Keep the page still when the reader steps back or forward across a viewer
 * entry, with the browser's back or the viewer's own close.
 *
 * The router treats every history event as a navigation, and once its render
 * lands it scrolls to the top, or to the address's hash (`scroll-restoration`,
 * the `onRendered` subscriber). The first is the `_scroll.next` flag a real
 * navigation sets through `commitLocation` and a step through the history
 * never does. The second does not consult that flag at all, so the position
 * taken before the step is put back after the router's own handler has run —
 * in the same emit, before anything paints.
 */
function keepStillOnViewerSteps(router: AnyRouter): () => void {
  const history: RouterHistory = router.history;
  let previous = history.location;
  return history.subscribe(({ location, action }) => {
    const from = previous;
    previous = location;
    if (action.type === "PUSH" || action.type === "REPLACE") return;
    const place = (at: HistoryLocation) => ({
      pathname: at.pathname,
      search: router.options.parseSearch(at.search),
      state: at.state,
    });
    if (!isViewerStep(place(from), place(location))) return;
    const x = window.scrollX;
    const y = window.scrollY;
    const key = location.state.__TSR_key;
    router._scroll.next = false;
    const stop = router.subscribe("onRendered", (event) => {
      stop();
      if (event.toLocation.state.__TSR_key !== key) return;
      if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
    });
  });
}
