import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { isPlainClick } from "@orz/ui/lib/link";
import { Link, useRouter } from "@tanstack/react-router";
import { formatRef } from "@todou/shared";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { Slot } from "radix-ui";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useCallback,
} from "react";
import type { IssueSearch } from "@/api/issues.ts";
import { useRefPlacement } from "@/api/prefs.ts";
import { useRefPrefix } from "@/api/references.ts";
import { CardLink } from "@/components/shared/card-link.tsx";
import {
  restoreLinkState,
  useInheritedOrigin,
  useReturnLinkState,
  useReturnOrigin,
} from "@/components/shared/return-context.tsx";
import {
  type InboxSearch,
  useCollectionSearch,
} from "@/lib/collection-view.ts";
import type { Collection } from "@/lib/layout.ts";
import {
  type ReturnTarget,
  type ReturnView,
  returnAccessibleName,
} from "@/lib/return-view.ts";
import { readOpenedFrom } from "@/lib/return-view-history.ts";

/**
 * The one back control, worn identically by the issue page and the spec page
 * (T-407). The customer's complaint was that the two pages disagreed about
 * whether going back was even possible; one component is what stops them
 * disagreeing again.
 *
 * It says where it goes with an arrow and nothing else (T-461). The word it
 * used to carry — `Issues`, `Board`, the name of a user — is still the
 * accessible name, because a bare arrow announces nothing; what the word was
 * doing on screen was repeating the title it sits beside.
 */

/**
 * Which title this control is standing next to, which is the whole of what
 * decides its size (T-461): the icon matches that title's font size and the
 * box its line height. There is no size of its own to pick — an arrow keeping
 * its toolbar size beside a `text-2xl` heading reads as a different control
 * that happens to point the same way, which is the complaint this answers.
 */
export type BackScale = "nav" | "heading" | "compact";

/** Which back control a route wears; the destination is resolved at render. */
export type BackControlKind = "issue" | "spec" | "project" | "projects";

const ARROW: Record<BackScale, string> = {
  nav: "size-4",
  heading: "size-6",
  compact: "size-4",
};

const BOX = { heading: "icon", compact: "icon-xs" } as const;

/**
 * The floating title bar reads a click on itself as "take me back to the top",
 * and going back to the collection is not a request to stay on this page. Same
 * remedy and same reason as the reveal eye that shares that bar — see
 * `reveal-all-eye.tsx`.
 */
const stopBubbling = (event: MouseEvent) => event.stopPropagation();

function BackButton({
  scale,
  slot,
  floating,
  mirrored,
  children,
}: {
  scale: BackScale;
  /** The spec toolbar addresses its controls by slot; the issue row does not. */
  slot?: string;
  /** Hang in the gutter outside the column rather than take room inside it. */
  floating?: boolean;
  /** This copy rides inside the floating title bar's click target. */
  mirrored?: boolean;
  children: ReactNode;
}) {
  const onClick = mirrored ? stopBubbling : undefined;
  // The tab strip dresses its own members, so this one wears their clothes
  // rather than a button's: among four text tabs, a ghost button reads as
  // something bolted onto the nav instead of one more thing in it.
  if (scale === "nav") {
    return (
      <Slot.Root
        data-toolbar-slot={slot}
        className="shrink-0 rounded-md px-1 py-1 text-muted-foreground hover:text-foreground"
        onClick={onClick}
      >
        {children}
      </Slot.Root>
    );
  }
  return (
    <Button
      asChild
      size={BOX[scale]}
      variant="ghost"
      className={cn(
        "pointer-events-auto shrink-0",
        floating && "absolute right-full mr-2",
      )}
      data-toolbar-slot={slot}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

type BackProps = {
  scale: BackScale;
  slot?: string;
  floating?: boolean;
  mirrored?: boolean;
};

/**
 * Back to wherever this card was opened from, or — for a card opened from a
 * permalink, a bookmark or another tab — to this project's list.
 *
 * The destination is resolved during render, so it is a real `href` a reader
 * can preview, middle-click and bookmark before deciding to follow it. The
 * snapshot rides the navigation as history state instead, which is why
 * opening this link in a new tab lands on the same filters with none of the
 * reading position: a second tab has a history of its own.
 */
export function IssueReturnLink({
  slug,
  collection = null,
  ...back
}: BackProps & {
  /** The project to fall back to, which is the card's own. */
  slug: string;
  /**
   * The collection the card's address says it was opened from, on a window
   * too narrow to show it (T-936): back is to there, as the ✕ goes there on
   * a wider one.
   */
  collection?: Collection | null;
}) {
  const origin = useReturnOrigin();
  const arrow = <ArrowLeftIcon className={ARROW[back.scale]} />;
  if (collection !== null) {
    return (
      <BackButton {...back}>
        <CollectionAnchor collection={collection} restore>
          {arrow}
        </CollectionAnchor>
      </BackButton>
    );
  }
  if (origin === undefined) {
    return (
      <BackButton {...back}>
        <Link
          to="/projects/$slug"
          params={{ slug }}
          aria-label="Back to Issues"
        >
          {arrow}
        </Link>
      </BackButton>
    );
  }
  return <CollectionLink view={origin} {...back} />;
}

function CollectionLink({ view, ...back }: BackProps & { view: ReturnView }) {
  const name = returnAccessibleName(view);
  // The snapshot travels as state on this navigation, which is what the
  // collection page reads to rebuild its pages and its reading position.
  const state = restoreLinkState(view);
  const body = <ArrowLeftIcon className={ARROW[back.scale]} />;
  // Slot props must reach the actual anchor, not stop at this component.
  const link = (() => {
    switch (view.target.kind) {
      case "list":
        return (
          <Link
            to="/projects/$slug"
            params={{ slug: view.target.slug }}
            search={view.target.search}
            state={state}
            aria-label={name}
          >
            {body}
          </Link>
        );
      case "board":
        return (
          <Link
            to="/projects/$slug/board"
            params={{ slug: view.target.slug }}
            state={state}
            aria-label={name}
          >
            {body}
          </Link>
        );
      case "search":
        return (
          <Link
            to="/projects/$slug/search"
            params={{ slug: view.target.slug }}
            search={view.target.search}
            state={state}
            aria-label={name}
          >
            {body}
          </Link>
        );
      case "inbox":
        return (
          <Link
            to="/"
            search={{ tab: view.tab === "all" ? undefined : view.tab }}
            state={state}
            aria-label={name}
          >
            {body}
          </Link>
        );
      case "user":
        return (
          <Link
            to="/users/$ref"
            params={{ ref: view.target.ref }}
            search={view.target.search}
            state={state}
            aria-label={name}
          >
            {body}
          </Link>
        );
    }
  })();
  return <BackButton {...back}>{link}</BackButton>;
}

/**
 * The spec page's back control, which always goes to the spec's own issue —
 * one step, even for a reader who arrived at the spec straight from a search
 * hit or a review badge. The card is where a spec is understood, and the
 * issue page carries the origin the rest of the way.
 *
 * This is the unmerged half of the pair: `SpecIssueReturnLink` is what the
 * toolbar wears where the card's ref sits right beside the arrow.
 */
export function SpecReturnLink({
  slug,
  number,
  ...back
}: BackProps & { slug: string; number: number }) {
  const state = useReturnLinkState();
  return (
    <BackButton {...back}>
      <CardLink
        slug={slug}
        number={number}
        state={state}
        aria-label="Back to Issue"
      >
        <ArrowLeftIcon className={ARROW[back.scale]} />
      </CardLink>
    </BackButton>
  );
}

/**
 * The spec toolbar's back control and the card's ref as one button (T-461):
 * the arrow hangs in the gutter, the ref stays at the pixel it would sit at
 * without the button, and the title beside it stays outside the hit area.
 *
 * Only where the ref leads. With the ref placed after the title the two
 * halves are not adjacent, and one button spanning them would swallow the
 * whole title — see the caller, which is where that choice is made.
 *
 * No resting background, because the ref not moving is the requirement. The
 * hover one is back (T-470): its padding is cancelled by an equal negative
 * margin, so the tint has room to sit in while the ref keeps the pixel it
 * would occupy without a button around it.
 *
 * One tint, whichever side of 1440 this is (T-484). In the gutter the arrow
 * is out of flow and the ref is in it, with the column's edge between them,
 * and the way across is the padding: it reaches back far enough to pass under
 * the arrow, so a single background spans the pair. Two boxes that lit up
 * together read as two buttons that happen to sit near each other, which is
 * the thing the merge exists to stop.
 */
export function SpecIssueReturnLink({
  slug,
  number,
  slot,
  floating,
}: {
  slug: string;
  number: number;
  slot?: string;
  floating?: boolean;
}) {
  const prefix = useRefPrefix(slug);
  const state = useReturnLinkState();
  const reference = formatRef(prefix, number);
  return (
    <CardLink
      slug={slug}
      number={number}
      state={state}
      // The visible label is the ref, so the accessible name has to carry it:
      // a name of "Back to Issue" over a control reading `T-1` leaves voice
      // control with nothing to say (WCAG 2.5.3).
      aria-label={`Back to ${reference}`}
      data-toolbar-slot={slot}
      className={cn(
        "-my-1 inline-flex shrink-0 items-center gap-2 rounded-md py-1 font-mono text-sm text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground",
        // 36px is the gutter the arrow was hung in, counted out: 12px from the
        // icon's right edge to the column, the 16px icon itself, and the 8px
        // of breathing room the in-row shape gives it on the other side of
        // 1440. Every one of those is the same number twice — change one and
        // the tint stops meeting the arrow.
        floating ? "-mr-2 -ml-9 pr-2 pl-9" : "-mx-2 px-2",
      )}
    >
      {/* The same 4px of slack the icon buttons give a `size-4` arrow, so the
          gutter offset is one number for every host that hangs one (T-470). */}
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center",
          floating && "absolute right-full mr-2 size-6",
        )}
      >
        <ArrowLeftIcon className="size-4" />
      </span>
      {reference}
    </CardLink>
  );
}

/**
 * Back to the card, on the page that has no spec to show yet.
 *
 * The one place the arrow keeps its words. Every other host sits beside a
 * title that says where back goes; a lone arrow centred under one sentence
 * says nothing, so this one names the card and wears a border to look like
 * the action it is (T-461).
 */
export function SpecEmptyReturnButton({
  slug,
  number,
}: {
  slug: string;
  number: number;
}) {
  const prefix = useRefPrefix(slug);
  const state = useReturnLinkState();
  return (
    <Button asChild size="sm" variant="outline">
      <CardLink slug={slug} number={number} state={state}>
        <ArrowLeftIcon />
        Back to <span className="font-mono">{formatRef(prefix, number)}</span>
      </CardLink>
    </Button>
  );
}

/** Back to this project's list, for the pages under it that are not tabs. */
export function ProjectReturnLink({
  slug,
  ...back
}: BackProps & { slug: string }) {
  return (
    <BackButton {...back}>
      <Link to="/projects/$slug" params={{ slug }} aria-label="Back to Issues">
        <ArrowLeftIcon className={ARROW[back.scale]} />
      </Link>
    </BackButton>
  );
}

/**
 * Back out of the project, which is where the four project tabs go: home,
 * where every project is listed (T-904).
 */
export function ProjectsReturnLink({ ...back }: BackProps) {
  return (
    <BackButton {...back}>
      <Link to="/" aria-label="Back to Home">
        <ArrowLeftIcon className={ARROW[back.scale]} />
      </Link>
    </BackButton>
  );
}

/** The collection as a T-407 target, which names it for a screen reader. */
function targetOf(
  collection: Collection,
  search: InboxSearch | IssueSearch,
): ReturnTarget {
  switch (collection.kind) {
    case "inbox":
      return { kind: "inbox" };
    case "list":
      return {
        kind: "list",
        slug: collection.slug,
        search: search as IssueSearch,
      };
    case "board":
      return { kind: "board", slug: collection.slug };
  }
}

/**
 * The way from a card back to the collection it was opened from (T-936): a
 * link to the collection's address, as it was last seen in this tab.
 *
 * A plain click steps back when the entry before this one is that
 * collection, opened from it in this tab; the collection is then where the
 * reader left it, and Forward opens the card again. Anywhere else (a new
 * tab, a pasted address, a card reached through another) it replaces the
 * card's entry with the collection's, so the next Back leaves rather than
 * reopening the card. A click with a modifier is the browser's.
 */
function CollectionAnchor({
  collection,
  restore,
  children,
  onClick,
  ...anchor
}: Omit<ComponentProps<"a">, "href"> & {
  collection: Collection;
  /**
   * The collection is drawn afresh, so it takes the view this entry's
   * origin froze to put back. Not where it stands in the pane still.
   */
  restore: boolean;
  children: ReactNode;
  "data-toolbar-slot"?: string;
}) {
  const router = useRouter();
  const search = useCollectionSearch(collection);
  const origin = useInheritedOrigin();
  const target = targetOf(collection, search);
  const name = returnAccessibleName({ target });
  const state =
    restore &&
    origin !== undefined &&
    JSON.stringify(origin.target) === JSON.stringify(target)
      ? restoreLinkState(origin)
      : undefined;
  const close = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (!isPlainClick(event)) return;
    if (opensBackward(router)) {
      event.preventDefault();
      router.history.back();
    }
  };
  const common = {
    ...anchor,
    replace: true,
    state,
    "aria-label": name,
    onClick: close,
  };
  switch (collection.kind) {
    case "inbox":
      return (
        <Link to="/" search={search as InboxSearch} {...common}>
          {children}
        </Link>
      );
    case "list":
      return (
        <Link
          to="/projects/$slug"
          params={{ slug: collection.slug }}
          search={search as IssueSearch}
          {...common}
        >
          {children}
        </Link>
      );
    case "board":
      return (
        <Link
          to="/projects/$slug/board"
          params={{ slug: collection.slug }}
          {...common}
        >
          {children}
        </Link>
      );
  }
}

/** Whether the entry before this one is the collection the card was opened from. */
function opensBackward(router: ReturnType<typeof useRouter>): boolean {
  const { state: entry } = router.history.location;
  const openedFrom = readOpenedFrom(entry);
  return openedFrom !== undefined && openedFrom + 1 === entry.__TSR_index;
}

/**
 * What a plain click on the ✕ does, for a card over its collection closed
 * without it: by Escape, or on the scrim around it (T-936). No collection,
 * nothing to do.
 */
export function useCollectionClose(collection: Collection | null): () => void {
  const router = useRouter();
  const search = useCollectionSearch(collection);
  return useCallback(() => {
    if (collection === null) return;
    if (opensBackward(router)) {
      router.history.back();
      return;
    }
    switch (collection.kind) {
      case "inbox":
        void router.navigate({
          to: "/",
          search: search as InboxSearch,
          replace: true,
        });
        return;
      case "list":
        void router.navigate({
          to: "/projects/$slug",
          params: { slug: collection.slug },
          search: search as IssueSearch,
          replace: true,
        });
        return;
      case "board":
        void router.navigate({
          to: "/projects/$slug/board",
          params: { slug: collection.slug },
          replace: true,
        });
        return;
    }
  }, [router, collection, search]);
}

/**
 * The ✕ of a card beside or over the collection it was opened from
 * (T-936), at the end of its title row and of the title's mirror.
 */
export function CollectionCloseLink({
  collection,
  mirrored = false,
  slot,
}: {
  collection: Collection;
  /** This copy rides inside the floating title bar's click target. */
  mirrored?: boolean;
  slot?: string;
}) {
  return (
    <Button asChild variant="ghost" size="icon-sm" className="shrink-0">
      <CollectionAnchor
        collection={collection}
        restore={false}
        onClick={mirrored ? stopBubbling : undefined}
        data-toolbar-slot={slot}
      >
        <XIcon />
      </CollectionAnchor>
    </Button>
  );
}

/**
 * The back control the header wears on a phone, where no page has a gutter or
 * a heading to hang one beside (T-461). The route says which kind; where the
 * kind is a card's, the destination is still resolved by the control itself,
 * from the origin frozen into this history entry, or from the collection the
 * card's address says it was opened from (T-936).
 */
export function NavBackControl({
  kind,
  slug,
  number,
  collection = null,
}: {
  kind: BackControlKind;
  slug: string;
  number?: string;
  /** The collection the card on screen was opened from. */
  collection?: Collection | null;
}) {
  if ((kind === "issue" || kind === "spec") && collection !== null) {
    return <IssueReturnLink slug={slug} collection={collection} scale="nav" />;
  }
  switch (kind) {
    case "issue":
      return <IssueReturnLink slug={slug} scale="nav" />;
    case "spec":
      return number === undefined ? null : (
        <SpecReturnLink slug={slug} number={Number(number)} scale="nav" />
      );
    case "project":
      return <ProjectReturnLink slug={slug} scale="nav" />;
    case "projects":
      return <ProjectsReturnLink scale="nav" />;
  }
}

/**
 * The card's number and title, small enough to sit on a toolbar row. Shared
 * so the issue page's sticky row and the spec page's toolbar read as one
 * design rather than two that happen to say the same words.
 *
 * The ref keeps its own box outside the truncating span, so no title length
 * can eat it, and it honours the reader's ref-placement preference — the same
 * two rules the full-size heading follows.
 */
export function CompactIssueIdentity({
  slug,
  number,
  title,
  untitled = false,
  slot,
  className,
  omitRef = false,
  ...span
}: Omit<ComponentProps<"span">, "title" | "children"> & {
  slug: string;
  number: number;
  title?: string;
  /** `title` is an untitled card's stand-in (T-785): muted. */
  untitled?: boolean;
  slot?: string;
  className?: string;
  /**
   * The ref is being drawn by the back control beside this one, which has
   * absorbed it into its hit area. Saying the number twice on one row is
   * worse than either place saying it alone.
   */
  omitRef?: boolean;
}) {
  const prefix = useRefPrefix(slug);
  const refLeads = useRefPlacement("detail") === "before";
  const reference = omitRef ? null : (
    <span className="shrink-0 font-mono text-sm text-muted-foreground tabular-nums">
      {formatRef(prefix, number)}
    </span>
  );
  return (
    <span
      {...span}
      data-toolbar-slot={slot}
      className={cn("inline-flex min-w-0 items-center gap-2", className)}
    >
      {refLeads && reference}
      <span
        className={cn(
          "min-w-0 truncate text-[0.9375rem] font-semibold",
          untitled && "text-muted-foreground",
        )}
        title={title}
      >
        {title}
      </span>
      {!refLeads && reference}
    </span>
  );
}
