import { Button } from "@orz/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { copyToClipboard } from "@orz/ui/lib/clipboard";
import { isModifiedClick } from "@orz/ui/lib/link";
import { rehypeSourceLines } from "@orz/ui-markdown/lib/rehype-source-lines";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Project } from "@todou/shared";
import { can } from "@todou/shared";
import { clsx } from "clsx";
import {
  CircleDotIcon,
  CopyIcon,
  EllipsisIcon,
  HashIcon,
  LinkIcon,
  PencilIcon,
  TextQuoteIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { projectQuery, projectsQuery, useCanIfLoaded } from "@/api/queries.ts";
import { useProjectOrder } from "@/api/useProjectOrder.ts";
import {
  COMMENT_HEADER_ACTION,
  COMMENT_HEADER_WORDS,
} from "@/components/shared/comment-header-meta.tsx";
import type { MarkdownHost } from "@/components/shared/markdown-view.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { ProjectRow } from "@/components/shared/project-row.tsx";
import { useQuoteReply } from "@/components/timeline/quote-reply.tsx";
import { TAILWIND_SM_UP } from "@/lib/breakpoints.ts";
import { focusHome } from "@/lib/focus-keeper.ts";
import { raiseKeyboard, typesOnScreen } from "@/lib/on-screen-keyboard.ts";
import { matchProject } from "@/lib/project-match.ts";
import { quotedMarkdown, type SourceSpan } from "@/lib/quote-cut.ts";
import { selectedSpan } from "@/lib/quote-selection.ts";
import { rehypeSourceSpan } from "@/lib/rehype-source-span.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";

/**
 * What stamps a rendered body with where in the source it was written, which
 * Quote reply maps a selection back to: the body's own, never an embedded
 * file's. Module-level because a fresh plugin reparses the document (T-60).
 */
export const QUOTE_HOST: MarkdownHost = {
  passes: {
    name: "quote-source",
    inherited: false,
    // The lines as well: a code block keeps those and no other attribute.
    rehypePlugins: [rehypeSourceLines, rehypeSourceSpan],
  },
};

/** Whether an entry's time opens its menu, in place of the `…` (T-1275). */
export const useTimeOpensMenu = (): boolean => !useMediaQuery(TAILWIND_SM_UP);

/**
 * An entry's buttons in its header, before its time: icons on the line's
 * middle, the menu last of them. A menu that the time opens is words, and
 * stands on their baseline beside whatever icon is left.
 */
export function EntryHeaderActions({
  className,
  mark,
  pencil,
  menu,
}: {
  className: string;
  /** What stays on a narrow screen as well. */
  mark?: ReactNode;
  pencil: ReactNode;
  menu: ReactNode;
}) {
  const timeOpensMenu = useTimeOpensMenu();
  const box = clsx(className, COMMENT_HEADER_ACTION);
  if (!timeOpensMenu)
    return (
      <span className={box}>
        {mark}
        {pencil}
        {menu}
      </span>
    );
  return (
    <>
      {mark && <span className={box}>{mark}</span>}
      {menu}
    </>
  );
}

/** Where the quote comes from, whichever project the new card is filed in. */
type QuoteSource = {
  quote_project: string;
  quote_issue: number;
  /** Absent for the issue body, whose permalink is the card itself. */
  quote_comment?: number;
  /** Absent for all of it. */
  quote_part?: string;
};

/** Closes the menu, then runs `into`, which gives a field the focus. */
type LeaveFor = (into: () => void) => void;
const LeaveForContext = createContext<LeaveFor>((into) => into());

/**
 * An entry of a caller's own that goes on in a field: `into` draws the field
 * and gives it the focus.
 */
export function EntryActionsFieldItem({
  into,
  children,
}: {
  into: () => void;
  children: ReactNode;
}) {
  const leaveFor = useContext(LeaveForContext);
  return (
    <DropdownMenuItem onSelect={() => leaveFor(into)}>
      {children}
    </DropdownMenuItem>
  );
}

/**
 * The `…` on a comment and on an issue body: what the reader may do with the
 * entry, then whatever the caller's capabilities add below a rule.
 *
 * On a narrow screen the entry's `time` is what opens it: beside a time that
 * ends where every other does, a button was one more thing in a head with no
 * room for it (T-1275). Its link is in the menu, as Copy link.
 *
 * Nothing here asks for a capability: a timeline holds one of these menus per
 * comment, and each would subscribe to the project for it. Quote reply comes
 * with a comment box to quote into, and Reference in a new issue asks for
 * itself, being mounted only while the menu is open (T-1092).
 */
export function EntryActionsMenu({
  slug,
  issueNumber,
  commentId,
  body,
  bodyRef,
  label,
  time,
  triggerRef,
  triggerClassName,
  edit,
  children,
}: {
  slug: string;
  issueNumber: number;
  /** Absent for the issue body, whose permalink is the card itself. */
  commentId?: number;
  /** The stored markdown, which is what gets copied and quoted. */
  body: string;
  /** The rendered body, for reading what in it the reader selected. */
  bodyRef: RefObject<HTMLElement | null>;
  label: string;
  /** When the entry was written, where `useTimeOpensMenu` says so. */
  time?: ReactNode;
  /** For callers whose own dialogs have to hand focus back here on close. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  triggerClassName?: string;
  /**
   * The header's pencil, repeated here for narrow screens, where the header
   * hides it to keep the author and the time on one line (T-696). Omit it
   * for a reader who may not edit. `open` draws the editor and gives it the
   * focus, all of it at once. `always` for an entry with no pencil in
   * sight to repeat: in a run it comes out only under a pointer (T-1161).
   * `name` is what the editor says it is to give the focus back to.
   */
  edit?: {
    open: () => void;
    always?: boolean;
    name: string;
  };
  /** Capability-gated entries; omit them and the rule goes too. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { available, quote } = useQuoteReply();
  /** What was selected as the menu opened, all through that it is open. */
  const [part, setPart] = useState<SourceSpan | null>(null);
  // Memoized because it is a dependency of the submenu's own memo, and a
  // fresh literal per render would rebuild every row on every keystroke.
  const quoteSource = useMemo<QuoteSource>(
    () => ({
      quote_project: slug,
      quote_issue: issueNumber,
      quote_comment: commentId,
      ...(part === null ? {} : { quote_part: `${part.from}-${part.to}` }),
    }),
    [slug, issueNumber, commentId, part],
  );
  // Read on pointerdown and kept here: the press's own default action
  // collapses the selection, and `markdown-view.tsx` warns that re-rendering
  // the document clears it silently (T-60). Reading before either happens
  // means never having to argue about which of them opening a menu performs.
  const selected = useRef<SourceSpan | null>(null);
  /** Set as an entry goes on in a field, which has the focus from then on. */
  const typing = useRef(false);

  // All of it inside the tap, as iOS raises the keyboard only for a focus that
  // the tap itself gives (T-1286). The menu is closed first: while it is open,
  // it takes the focus back from anything outside it.
  const leaveFor = useCallback<LeaveFor>((into) => {
    typing.current = true;
    flushSync(() => setOpen(false));
    into();
  }, []);

  const readSelection = (): SourceSpan | null => {
    const container = bodyRef.current;
    return container === null ? null : selectedSpan(container, body);
  };

  const permalink = `${window.location.origin}/projects/${slug}/issues/${issueNumber}${
    commentId === undefined ? "" : `#${commentAnchor(commentId)}`
  }`;

  // Nothing to copy and nothing to quote: writing "" to the clipboard would
  // replace whatever the reader had there and still report success, and
  // `blockquote("")` is a lone `>` that lights up the composer's send button.
  // The same test the body block uses to say `No description.`.
  const hasBody = body.trim() !== "";

  const quoteSelected = () => quote(quotedMarkdown(body, part));

  const trigger = {
    ref: triggerRef,
    variant: "ghost",
    ...(edit ? focusHome(edit.name) : {}),
    onPointerDown: () => {
      selected.current = readSelection();
    },
  } as const;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Opening with the keyboard fires no pointerdown, so nothing was
        // captured and the live selection is still the one to read.
        if (next) setPart(selected.current ?? readSelection());
        selected.current = null;
      }}
    >
      {time ? (
        <span className={clsx(COMMENT_HEADER_WORDS, triggerClassName)}>
          <DropdownMenuTrigger asChild>
            <Button
              {...trigger}
              size="sm"
              className="todou-entry-time relative whitespace-nowrap"
            >
              {/* The time has to be in the name: it is what a reader who
                  speaks to the phone sees, and says. */}
              <span className="sr-only">{label}</span> {time}
            </Button>
          </DropdownMenuTrigger>
        </span>
      ) : (
        <DropdownMenuTrigger asChild>
          <Button
            {...trigger}
            size="icon-sm"
            aria-label={label}
            className={triggerClassName}
          >
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
      )}
      {/* The entries need more room than the trigger's 28px. */}
      <DropdownMenuContent
        // On a phone the title over it, which would be the trigger's name with
        // the time in it.
        aria-label={time ? label : undefined}
        className="w-auto"
        align="end"
        onCloseAutoFocus={(event) => {
          if (!typing.current) return;
          typing.current = false;
          event.preventDefault();
        }}
      >
        {edit && (
          <DropdownMenuItem
            className={edit.always ? undefined : "sm:hidden"}
            onSelect={() => leaveFor(edit.open)}
          >
            <PencilIcon />
            Edit
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => void copyToClipboard(permalink, "Link copied")}
        >
          <LinkIcon />
          Copy link
        </DropdownMenuItem>
        {/* What the header's id would have copied, for the reader who
            cannot point at the comment to bring the id out (T-696). */}
        {commentId !== undefined && (
          <DropdownMenuItem
            onSelect={() =>
              void copyToClipboard(
                `#${commentAnchor(commentId)}`,
                "Reference copied",
              )
            }
          >
            <HashIcon />
            Copy reference
          </DropdownMenuItem>
        )}
        {hasBody && (
          <DropdownMenuItem
            onSelect={() => void copyToClipboard(body, "Markdown copied")}
          >
            <CopyIcon />
            Copy Markdown
          </DropdownMenuItem>
        )}
        {available && hasBody && (
          <DropdownMenuItem onSelect={() => leaveFor(quoteSelected)}>
            <TextQuoteIcon />
            Quote reply
          </DropdownMenuItem>
        )}
        <LeaveForContext value={leaveFor}>
          <ReferenceInNewIssue
            slug={slug}
            quoteSource={quoteSource}
            onLeave={() => setOpen(false)}
          />
          {children != null && (
            <>
              <DropdownMenuSeparator />
              {children}
            </>
          )}
        </LeaveForContext>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The projects other than `slug` that take an issue from this reader. */
const elsewhere = <P extends Project>(projects: readonly P[], slug: string) =>
  projects.filter(
    (project) =>
      project.slug !== slug && can(project.viewer_role ?? null, "issue.create"),
  );

/** What the row reads, whichever element it is drawn on. */
const REFERENCE_ROW = (
  <>
    <CircleDotIcon />
    Reference in a new issue
  </>
);

/**
 * The menu's way to a new issue that quotes the entry: a row that files it in
 * this project, over a submenu for filing it somewhere else. A reader this
 * project takes no issue from is left the submenu, and nothing at all where
 * no other project takes one either (T-1092).
 *
 * Its own component because the menu's content is mounted only while the menu
 * is open: the role it asks for is then read by one open menu, not by every
 * comment on the card.
 */
function ReferenceInNewIssue({
  slug,
  quoteSource,
  onLeave,
}: {
  slug: string;
  quoteSource: QuoteSource;
  /** The page is about to change, so the whole menu closes. */
  onLeave: () => void;
}) {
  const here = useCanIfLoaded(slug, "issue.create");
  // Read already for the header's project switcher. Asked for here only where
  // it decides whether there is a row.
  const projects = useQuery({ ...projectsQuery, enabled: !here });
  // Controlled, because two of the three gestures below have to open or
  // withhold the submenu by hand.
  const [targets, setTargets] = useState(false);
  /** Which device is making the click under way; the click cannot say. */
  const pointer = useRef<string | null>(null);
  /** Drops the one submenu-open Radix runs behind a modified click. */
  const suppressOpen = useRef(false);
  const [isSheet, setSheet] = useState(false);
  const row = useCallback((el: HTMLElement | null) => {
    if (el) setSheet(el.closest("[data-form=sheet]") !== null);
  }, []);

  const list = <QuoteTargets slug={slug} quoteSource={quoteSource} />;
  // Beside the menu, the list is portalled out of it, which scrolls and clips
  // what is in it. On a phone the menu is a sheet and the list takes its place,
  // from inside: only what is in there rises with it over the keyboard (T-1289).
  const submenu = isSheet ? (
    list
  ) : (
    <DropdownMenuPortal>{list}</DropdownMenuPortal>
  );

  if (!here) {
    if (elsewhere(projects.data ?? [], slug).length === 0) return null;
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger ref={row}>
          {REFERENCE_ROW}
        </DropdownMenuSubTrigger>
        {submenu}
      </DropdownMenuSub>
    );
  }
  return (
    <DropdownMenuSub
      open={targets}
      onOpenChange={(next) => {
        if (next && suppressOpen.current) {
          suppressOpen.current = false;
          return;
        }
        setTargets(next);
      }}
    >
      {/* This row files the card here; the submenu is for filing it
          somewhere else. Hovering, `→` and a tap all still open it. */}
      <DropdownMenuSubTrigger
        ref={row}
        asChild
        onPointerDown={(e) => {
          pointer.current = e.pointerType;
        }}
        onClickCapture={(e) => {
          // A mouse has already opened the submenu by hovering, so its
          // click carries nothing and can be spent on filing the card.
          // Touch has no hover — Radix opens a submenu on pointermove and
          // only for a mouse — so the tap is the only gesture that can
          // reach the other projects, and it stays theirs.
          if (pointer.current !== null && pointer.current !== "mouse") {
            e.preventDefault();
            pointer.current = null;
            setTargets(true);
          }
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          // `→` is APG's key for opening a submenu and stays Radix's.
          if (e.key !== "Enter" && e.key !== " ") return;
          pointer.current = null;
          e.currentTarget.click();
          // Radix reads Enter and Space as "open the submenu" too, and
          // composeEventHandlers skips its half once this is set.
          e.preventDefault();
        }}
      >
        <Link
          to="/projects/$slug/issues/new"
          params={{ slug }}
          search={quoteSource}
          onClick={(e) => {
            // The capture handler above already spent this one on opening
            // the submenu.
            if (e.defaultPrevented) return;
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
              // The browser is opening a tab in the background, so leave
              // the menu standing — and keep Radix from taking this click
              // as "open the submenu", which would pull focus into its
              // search box out from under the reader.
              suppressOpen.current = true;
              // Radix only opens what is not open already, so after a
              // hover has opened the list this click consumes nothing.
              // Cleared once the click is fully dispatched — anything
              // later is a new gesture, and a flag left standing would
              // eat that reader's next legitimate open.
              queueMicrotask(() => {
                suppressOpen.current = false;
              });
              return;
            }
            onLeave();
          }}
        >
          {REFERENCE_ROW}
        </Link>
      </DropdownMenuSubTrigger>
      {submenu}
    </DropdownMenuSub>
  );
}

/**
 * Where to file the new card: this project first where it takes one, then
 * everywhere else the reader may open one. Each is a link to that project's
 * new-issue page, so a plain click goes there and closes the menu, and a
 * modified one opens a tab with the menu left standing (`DropdownMenuItem`).
 *
 * Its own component because Radix mounts a submenu's content only while it is
 * open, so the frecency order's `storage` subscription and `meQuery` underneath
 * it exist once the reader asks for them rather than for every menu opened.
 * The parent item's href needs none of it — only the slug it already has.
 */
function QuoteTargets({
  slug,
  quoteSource,
}: {
  slug: string;
  quoteSource: QuoteSource;
}) {
  const leaveFor = useContext(LeaveForContext);
  const [query, setQuery] = useState("");
  // The project this entry lives in, read from its own query rather than
  // looked up in the list: the pinned row then does not wait on the list, and
  // survives a server that does not return this project in it.
  const current = useQuery(projectQuery(slug));
  const here = can(current.data?.viewer_role ?? null, "issue.create");
  const projects = useQuery(projectsQuery);
  const ordered = useProjectOrder(projects.data ?? []);

  const targets = useMemo(() => {
    const rest = elsewhere(
      ordered.map((item) => item.project),
      slug,
    );
    return [
      ...(here && current.data !== undefined ? [current.data] : []),
      ...rest,
    ];
  }, [here, current.data, ordered, slug]);
  const refs = useProjectRefs(targets);

  const q = query.trim();
  const rows = targets.flatMap((project) => {
    const prefix = refs.get(project.slug)?.prefix ?? null;
    const match =
      q === ""
        ? null
        : matchProject({ name: project.name, slug: project.slug, prefix }, q);
    return q !== "" && match === null ? [] : [{ project, prefix, match }];
  });

  return (
    <DropdownMenuSubContent
      className="w-64"
      query={query}
      onQueryChange={setQuery}
      placeholder="Search projects…"
      inputLabel="Search projects"
      empty={() => "No matching projects"}
    >
      {rows.map(({ project, prefix, match }) => (
        <DropdownMenuItem
          key={project.slug}
          asChild
          onClick={(event) => {
            // With a keyboard at hand the trigger has the focus back, in case
            // the reader stays on this page after all.
            if (typesOnScreen() && !isModifiedClick(event))
              leaveFor(() => raiseKeyboard("Title"));
          }}
        >
          <Link
            to="/projects/$slug/issues/new"
            params={{ slug: project.slug }}
            search={quoteSource}
          >
            <ProjectRow
              project={{ name: project.name, slug: project.slug, prefix }}
              match={match}
              note={
                project.slug === slug ? (
                  <span className="todou-note todou-note--size-xs shrink-0">
                    (current)
                  </span>
                ) : undefined
              }
              icon={
                <ProjectIcon
                  aria-hidden="true"
                  project={{
                    slug: project.slug,
                    name: project.name,
                    prefix,
                    icon_url: project.icon_url,
                  }}
                  className="todou-project-icon"
                />
              }
            />
          </Link>
        </DropdownMenuItem>
      ))}
    </DropdownMenuSubContent>
  );
}
