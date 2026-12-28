import { useRouterState } from "@tanstack/react-router";
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  boardSearchSchema,
  type IssueSearch,
  issueSearchSchema,
} from "@/api/issues.ts";
import {
  useInheritedOrigin,
  useReturnViewer,
} from "@/components/shared/return-context.tsx";
import {
  BOARD_ROUTE,
  type Collection,
  HOME_ROUTE,
  LIST_ROUTE,
} from "@/lib/layout.ts";
import {
  INBOX_TABS,
  type InboxTab,
  type ReturnView,
} from "@/lib/return-view.ts";
import { readUnclaimedOrigin } from "@/lib/return-view-history.ts";

/**
 * Which view of a collection stands beside a card (T-936): its filters, the
 * inbox's tab. A card's address does not say, so the collection's own route
 * is the only place that does; everywhere else the view is remembered.
 */

/** The inbox's search as its address spells it: All stays out. */
export type InboxSearch = { tab?: InboxTab };

/**
 * The view each collection was last seen with in this tab, by collection.
 * Held by the shell, above the pane and the card alike: the pane draws the
 * collection with it, and the card's close control links back to it.
 */
const Memory = createContext<Map<string, string> | null>(null);

export function CollectionMemoryProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [memory] = useState(() => new Map<string, string>());
  return createElement(Memory.Provider, { value: memory }, children);
}

function keyOf(collection: Collection): string {
  return collection.kind === "inbox"
    ? "inbox"
    : `${collection.kind}:${collection.slug}`;
}

const inboxSearch = (tab: unknown): InboxSearch => {
  const found = INBOX_TABS.find((key) => key === tab);
  return found === undefined || found === "all" ? {} : { tab: found };
};

const listSearch = (search: unknown): IssueSearch => {
  const parsed = issueSearchSchema.safeParse(search ?? {});
  return parsed.success ? parsed.data : {};
};

const boardSearch = (search: unknown): IssueSearch => {
  const parsed = boardSearchSchema.safeParse(search ?? {});
  return parsed.success ? parsed.data : {};
};

/** The collection's search as its own address has it, if it is on screen. */
function useOwnSearch(collection: Collection): string | null {
  const slug = collection.kind === "inbox" ? undefined : collection.slug;
  return useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined) return null;
      const search = deepest.search as Record<string, unknown>;
      const params = deepest.params as { slug?: string };
      switch (collection.kind) {
        case "inbox":
          return deepest.routeId === HOME_ROUTE
            ? JSON.stringify(inboxSearch(search.tab))
            : null;
        case "list":
          return deepest.routeId === LIST_ROUTE && params.slug === slug
            ? JSON.stringify(listSearch(search))
            : null;
        case "board":
          return deepest.routeId === BOARD_ROUTE && params.slug === slug
            ? JSON.stringify(boardSearch(search))
            : null;
      }
    },
  });
}

/** What the origin T-407 froze into this entry says about `collection`. */
function fromOrigin(
  collection: Collection,
  origin: Pick<ReturnView, "target" | "tab"> | null | undefined,
): string | null {
  if (origin == null) return null;
  const { target } = origin;
  if (collection.kind === "inbox") {
    return target.kind === "inbox"
      ? JSON.stringify(inboxSearch(origin.tab))
      : null;
  }
  if (collection.kind === "list") {
    return target.kind === "list" && target.slug === collection.slug
      ? JSON.stringify(listSearch(target.search))
      : null;
  }
  return target.kind === "board" && target.slug === collection.slug
    ? JSON.stringify(boardSearch(target.search))
    : null;
}

/**
 * The view to draw `collection` with, as the search its own address would
 * carry: from that address when it is on screen; beside a card, the one
 * this tab last saw; after a reload, the origin the card's entry was opened
 * from; and otherwise the collection's default.
 */
export function useCollectionSearch(
  collection: Collection,
): InboxSearch | IssueSearch {
  const spelled = useSpelledSearch(collection) ?? "{}";
  return useMemo(() => JSON.parse(spelled), [spelled]);
}

/** That search as JSON; `null` where only the default is left. */
function useSpelledSearch(collection: Collection): string | null {
  const memory = useContext(Memory);
  const key = keyOf(collection);
  const own = useOwnSearch(collection);
  const origin = useInheritedOrigin();
  const spelled = own ?? memory?.get(key) ?? fromOrigin(collection, origin);
  // The origin's too: stepping back, the entry changes before the page does,
  // and until then neither the card's origin nor the list's address says it.
  useEffect(() => {
    if (spelled !== null) memory?.set(key, spelled);
  }, [memory, key, spelled]);
  return spelled;
}

export function useInboxTab(): InboxTab {
  const search = useCollectionSearch({ kind: "inbox" }) as InboxSearch;
  return search.tab ?? "all";
}

export function useListSearch(slug: string): IssueSearch {
  return useCollectionSearch({ kind: "list", slug }) as IssueSearch;
}

export function useBoardSearch(slug: string): IssueSearch {
  return useCollectionSearch({ kind: "board", slug }) as IssueSearch;
}

/**
 * The search the list is about to be drawn with, for its placeholder. After a
 * reload beside a card only the entry's origin has it, and that is read for
 * the account it belongs to, which the placeholder is there before.
 */
export function useWaitingListSearch(slug: string): IssueSearch {
  const collection: Collection = { kind: "list", slug };
  const viewer = useReturnViewer();
  const unclaimed = useRouterState({
    select: (state) =>
      viewer === undefined
        ? fromOrigin(collection, readUnclaimedOrigin(state.location.state))
        : null,
  });
  return JSON.parse(useSpelledSearch(collection) ?? unclaimed ?? "{}");
}
