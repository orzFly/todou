import { Card } from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { FieldDescription, FieldError } from "@orz/ui/components/field";
import { LinkCard } from "@orz/ui/components/link-card";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { Toggle } from "@orz/ui/components/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import {
  enumLookup,
  SEARCH_SCHEMA,
  type SearchDiagnostic,
  type SearchDomain,
  type SearchField,
  type SearchItem,
  type SearchQualifier,
  type UserRef,
} from "@todou/shared";
import { clsx } from "clsx";
import {
  ArrowRightIcon,
  ExternalLinkIcon,
  SearchIcon,
  SearchXIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useRefPlacement } from "@/api/prefs.ts";
import { type JumpRow, useJumpRows } from "@/api/ref-jump.ts";
import {
  correctedQuery,
  domainsOf,
  hasQualifier,
  type SearchPageSearch,
  searchQuery,
  withDomains,
} from "@/api/search.ts";
import { STATUS_ASIDE, StatusPill } from "@/components/issue/status-pill.tsx";
import { SearchResultsSkeleton } from "@/components/page-skeleton.tsx";
import {
  type Byline,
  BylineTime,
  HiddenMark,
  StackedByline,
} from "@/components/search/byline.tsx";
import { JumpRowBody } from "@/components/search/jump-row.tsx";
import { SearchBox } from "@/components/search-box.tsx";
import { SearchHighlight } from "@/components/search-highlight.tsx";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { CardLink, SpecLink } from "@/components/shared/card-link.tsx";
import { IssueRef } from "@/components/shared/issue-ref.tsx";
import { IssueTitle } from "@/components/shared/issue-title.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { PINNED_EDGE, PinnedEdge } from "@/components/shared/pinned-edge.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import {
  useRegisterReturnArea,
  useRegisterReturnLane,
  useReturnLinkState,
} from "@/components/shared/return-context.tsx";
import { displayNameOf, UserAvatar } from "@/components/shared/user-chip.tsx";
import { SM_UP } from "@/lib/breakpoints.ts";
import { usePageInsets } from "@/lib/low-window.ts";
import { WINDOW_REGION } from "@/lib/return-view.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { commentAnchor } from "@/lib/timeline-anchors.ts";
import { headerBottom, useHeaderHeight } from "@/lib/use-header-height.ts";
import { usePinnedEdges } from "@/lib/use-pinned-edges.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useReturnView } from "@/lib/use-return-view.ts";

const DOMAIN_LABELS: Array<{ value: SearchDomain; label: string }> = [
  { value: "issues", label: "Issues" },
  { value: "comments", label: "Comments" },
  { value: "specs", label: "Specs" },
];

/** What a hit is called in its row, and where reading it continues. */
function whereLabel(item: SearchItem): string {
  const field = enumLookup(
    { title: "title", body: "body", path: "path" } satisfies Record<
      SearchField,
      string
    >,
    item.field,
    () => "unknown",
    "SearchItem.field",
  );
  return enumLookup(
    {
      issue: field,
      comment:
        item.comment_id === null ? "comment" : `#comment-${item.comment_id}`,
      spec:
        typeof item.spec_version === "number"
          ? `${item.spec_path ?? "spec"} · v${item.spec_version}`
          : (item.spec_path ?? "spec"),
    } satisfies Record<SearchItem["kind"], string>,
    item.kind,
    () => "unknown",
    "SearchItem.kind",
  );
}

/**
 * Hits regrouped under their card, each group keeping its best hit's rank.
 * Exported for tests.
 */
export function groupByIssue(items: SearchItem[]): Array<{
  issue: SearchItem["issue"];
  hits: SearchItem[];
}> {
  const groups = new Map<
    number,
    { issue: SearchItem["issue"]; hits: SearchItem[] }
  >();
  for (const item of items) {
    const group = groups.get(item.issue.number);
    if (group) group.hits.push(item);
    else groups.set(item.issue.number, { issue: item.issue, hits: [item] });
  }
  return [...groups.values()];
}

/**
 * The rows a reading position is remembered against (T-407), read out of the
 * DOM: it is the laid-out element the sampler measures, not the hit. The rows
 * come back in document order, which is the order they are read in.
 */
function returnRows(
  root: HTMLElement | null,
): { id: string; element: HTMLElement }[] {
  if (root === null) return [];
  const found = root.querySelectorAll<HTMLElement>("[data-return-id]");
  return [...found].flatMap((element) => {
    const id = element.dataset.returnId;
    return id === undefined || id === "" ? [] : [{ id, element }];
  });
}

export function SearchPage() {
  const { slug } = useParams({ from: "/authed/projects/$slug" });
  const search = useSearch({ from: "/authed/projects/$slug/search" });
  // The snapshot is taken here rather than in the body, because
  // `useReturnView` needs the router and the body is mounted without one by
  // its tests. The body reports when its own rows are up (T-407).
  const [ready, setReady] = useState(false);
  // The route's search verbatim, `in` included. It has no control on this
  // page any more — the domain chips write `is:` into `q` — but an older
  // shared link still carries it, and a back link that dropped it would
  // return the reader to a wider set of results than they left.
  useReturnView({ target: { kind: "search", slug, search }, ready });
  return <SearchResults slug={slug} search={search} onReady={setReady} />;
}

/** The page proper, addressable without the router context. Exported for tests. */
export function SearchResults({
  slug,
  search,
  onReady,
}: {
  slug: string;
  search: SearchPageSearch;
  /** Whether the results are up; see `useReturnView`'s `ready`. */
  onReady?: (ready: boolean) => void;
}) {
  const q = (search.q ?? "").trim();
  const query = searchQuery(slug, search);
  const results = useQuery(query);
  const data = results.data;
  const hasContent = data !== undefined;
  const { replace, notice } = useReadFailure(
    [results.isError ? results.error : null],
    hasContent,
    query.queryKey,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRowRef = useRef<HTMLDivElement>(null);
  const headerHeight = useHeaderHeight();
  usePinnedEdges(rootRef);
  const diagnosticsId = useId();
  // Not for a query carrying a qualifier: following a jump that quietly drops
  // `label:bug` would go somewhere the reader did not ask for (T-262).
  const jumpRows = useJumpRows(slug, hasQualifier(q) ? "" : q);
  // Only what is drawn: a lookup still in flight draws nothing.
  const jumps = jumpRows.filter(
    (row) => row.kind !== "issue" || row.state === "ready",
  );

  // An empty box is ready with no rows at all: `searchQuery` is disabled for
  // an empty `q`, so waiting for it would wait forever. A failed read stays
  // not ready on purpose — the restore keeps waiting, so a reader who hits
  // Retry still lands where they left off (T-407).
  const rowsReady = q === "" || hasContent;
  useLayoutEffect(() => {
    onReady?.(rowsReady);
  }, [onReady, rowsReady]);

  // Declared rather than left out, so that this page having no Load more is a
  // decision and not an omission somebody restores by hand: every hit it will
  // ever show arrives in one read, and `has_more` only renders a `+`.
  useRegisterReturnLane(null);
  const header = useShellHeader();
  // What Tab brings up the page was hidden behind the bar (T-1200).
  const pinned = useMediaQuery(SM_UP);
  usePageInsets({
    top: pinned ? [header, { ref: boxRowRef, gap: PINNED_EDGE }] : [header],
  });
  // The shell header, plus the query box's row once it pins (T-454).
  // Measured when it is asked for rather than carried in state: an anchor
  // captured against an inset of 0 restores a whole strip out (T-407).
  useRegisterReturnArea({
    region: WINDOW_REGION,
    element: () => null,
    rows: () => returnRows(rootRef.current),
    inset: () =>
      resultsStickyTop(
        headerBottom(header.current),
        boxRowRef.current?.getBoundingClientRect().height ?? 0,
        // `SM_UP` is the same breakpoint the row's `sm:sticky` names.
        window.matchMedia(SM_UP).matches,
      ),
    axis: "y",
  });

  const diagnostics = hasContent && !replace ? data.diagnostics : [];
  const failed = diagnostics.some((d) => d.severity === "error");
  const hits = hasContent && !replace ? data.items.length : 0;

  return (
    <div ref={rootRef} className="space-y-4">
      <PageHead title="Search" />

      {/* The query stays on screen while the hits scroll past it (T-454). It
          pins from `sm` for the reason the list page's toolbar does: below
          that the header is two rows already, and a third pinned strip costs
          more of a short viewport than the reminder is worth. Its margins let
          the backdrop bleed into the shell's own horizontal padding. */}
      <div
        ref={boxRowRef}
        data-header-follow=""
        data-makes-room=""
        style={{ top: headerHeight }}
        className="todou-search-bar -mx-(--todou-page-side) sm:sticky sm:z-30"
      >
        <SearchBox
          slug={slug}
          query={search.q ?? ""}
          listAlign="start"
          className="w-full"
          invalid={failed}
          describedBy={diagnostics.length > 0 ? diagnosticsId : undefined}
        />
        <PinnedEdge className="max-sm:hidden" />
      </div>

      {diagnostics.length > 0 && (
        <Diagnostics
          id={diagnosticsId}
          items={diagnostics}
          slug={slug}
          search={search}
        />
      )}

      {q !== "" && (
        <div className="todou-search-filter flex flex-wrap items-center">
          <DomainFilter slug={slug} search={search} />
          {hits > 0 && (
            <p className="todou-search-count ml-auto">
              {hits}
              {data?.has_more ? "+" : ""} hit
              {hits === 1 && !data?.has_more ? "" : "s"}
            </p>
          )}
        </div>
      )}

      {jumps.length > 0 && <JumpBanner rows={jumps} />}

      {q === "" ? (
        <SyntaxHelp />
      ) : replace ? (
        <LoadFailure
          orientation="vertical"
          icon={SearchIcon}
          message="Couldn't load the results"
          detail={replace}
          onRetry={() => results.refetch()}
          retrying={results.isFetching}
          className="todou-search-message"
        />
      ) : !hasContent ? (
        <SearchResultsSkeleton />
      ) : (
        <>
          {notice && (
            <RefreshFailure
              what="these results"
              detail={notice}
              onRetry={() => results.refetch()}
              retrying={results.isFetching}
            />
          )}
          {data.items.length === 0 ? (
            // A query that names a card or a project already has its answer
            // on screen, in the jump above.
            jumps.length === 0 && (
              <EmptyState
                icon={SearchXIcon}
                title="Nothing matched"
                className="todou-search-message"
              >
                {/* With an error in the query, that is the reason, and it is
                    already said above. */}
                {failed
                  ? null
                  : "Trashed cards, and every spec version but the newest, are not searchable."}
              </EmptyState>
            )
          ) : (
            // A container, so a hit's byline switches layout on the width the
            // list actually has. Below 48rem the wide layout would leave the
            // snippet narrower than the byline beside it (T-815).
            <ul className="todou-search-results @container/hits">
              {groupByIssue(data.items).map((group) => (
                <li key={group.issue.number}>
                  <IssueHits slug={slug} group={group} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function hitKey(hit: SearchItem): string {
  return `${hit.kind}:${hit.comment_id ?? hit.spec_path ?? hit.field}`;
}

/**
 * Whether a title hit is the whole title. The server folds whitespace before
 * it cuts a snippet and only opens a window past 121 code points, so a
 * snippet equal to the folded title is all of it. Exported for tests.
 */
export function wholeTitle(hit: SearchItem): boolean {
  return (
    hit.kind === "issue" &&
    hit.field === "title" &&
    hit.snippet.text === hit.issue.title.replace(/\s+/g, " ").trim()
  );
}

/**
 * One card and its hits. The first row is the card; a title hit that is the
 * whole title is drawn there, marked, rather than repeating the title on a
 * row of its own. The group stands on the page's ground, so its rows go in an
 * orz `Card`: a framed `List` is a frame, which never stands there alone
 * (orz's Surfaces, T-884).
 */
function IssueHits({
  slug,
  group,
}: {
  slug: string;
  group: ReturnType<typeof groupByIssue>[number];
}) {
  const linkState = useReturnLinkState();
  const refLeads = useRefPlacement("list") === "before";
  const titled = group.hits.find(wholeTitle);
  const rest = group.hits.filter((hit) => hit !== titled);
  const byline = titled === undefined ? null : bylineOf(titled);
  const ref = (
    <IssueRef slug={slug} number={group.issue.number} className="shrink-0" />
  );
  const head = (
    <>
      {refLeads && ref}
      <span className="todou-search-group-title min-w-0 wrap-break-word">
        {titled === undefined ? (
          <IssueTitle item={group.issue} />
        ) : (
          <SearchHighlight snippet={titled.snippet} />
        )}
      </span>
      {!refLeads && ref}
      {byline !== null && (
        <span
          data-byline="wide"
          className="todou-byline ml-auto hidden shrink-0 items-baseline @3xl/hits:flex"
        >
          {/* Taller than the time, both are centred on it and take no more
              room than it has: the line stays as high as the title's. */}
          <span className="-my-1 flex self-center">
            <BylineAvatar author={byline.author} />
          </span>
          <AgentContextBadge
            context={byline.context}
            interactive={false}
            className="-my-1 self-center"
          />
          <BylineTime at={byline.at} />
        </span>
      )}
      {/* Pushed right by the wide byline where it shows, by itself where not. */}
      <span
        className={clsx(
          "ml-auto",
          STATUS_ASIDE,
          byline !== null && "@3xl/hits:ml-0",
        )}
      >
        <StatusPill status={group.issue.status} />
      </span>
    </>
  );
  const headLine = "todou-search-group-line flex items-baseline";
  return (
    <Card className="todou-search-hits">
      <List variant="collection">
        <ul>
          <ListItem
            asChild
            // The id the title hit's own row had, so a position remembered
            // against it still restores (T-407).
            {...(titled === undefined
              ? {}
              : {
                  "data-return-id": `${group.issue.number}:${hitKey(titled)}`,
                })}
          >
            <li>
              <CardLink
                slug={slug}
                number={group.issue.number}
                state={linkState}
                className={clsx(
                  "todou-search-group",
                  byline === null ? headLine : "block",
                )}
              >
                {byline === null ? (
                  head
                ) : (
                  <>
                    <span className={headLine}>{head}</span>
                    <StackedByline
                      data-byline="narrow"
                      byline={byline}
                      className="mt-1 @3xl/hits:hidden"
                    />
                  </>
                )}
              </CardLink>
            </li>
          </ListItem>
          {rest.map((hit) => {
            const key = hitKey(hit);
            return (
              // `hitKey` is unique only inside one card's group — a title hit
              // spells the same key on every card — so the identity a snapshot
              // remembers has to name the card too (T-407).
              <ListItem
                asChild
                key={key}
                data-return-id={`${group.issue.number}:${key}`}
              >
                <li>
                  <HitRow slug={slug} hit={hit} />
                </li>
              </ListItem>
            );
          })}
        </ul>
      </List>
    </Card>
  );
}

/**
 * Where a restored reading position has to stop: under the app header, plus
 * the query box's row wherever that row pins. Both are measured rather than
 * named in CSS — the header gains a row on narrow viewports. Exported for
 * tests.
 */
export function resultsStickyTop(
  headerHeight: number,
  boxRowHeight: number,
  boxRowPins: boolean,
): number {
  return headerHeight + (boxRowPins ? boxRowHeight : 0);
}

/**
 * What the server made of the query, under the box rather than instead of the
 * results. A label that has since been renamed turns a shared link into zero
 * hits; the reader needs to be told which word to change, and an error page
 * would tell them nothing.
 */
function Diagnostics({
  id,
  items,
  slug,
  search,
}: {
  id: string;
  items: SearchDiagnostic[];
  slug: string;
  search: SearchPageSearch;
}) {
  return (
    <div id={id} className="todou-search-diagnostics">
      {items.map((item) => {
        const Line = item.severity === "error" ? FieldError : FieldDescription;
        const corrected = correctedQuery(search.q ?? "", item);
        const suggestion = (
          <code className="todou-code">{item.suggestion}</code>
        );
        return (
          <Line key={`${item.key}:${item.value ?? ""}:${item.message}`}>
            {item.message}
            {item.suggestion !== null && (
              <>
                {" — did you mean "}
                {corrected === null ? (
                  suggestion
                ) : (
                  <Link
                    to="/projects/$slug/search"
                    params={{ slug }}
                    search={{ ...search, q: corrected }}
                    className="todou-search-diagnostics-fix"
                  >
                    {suggestion}
                  </Link>
                )}
                ?
              </>
            )}
          </Line>
        );
      })}
    </div>
  );
}

/**
 * Every key with one example and what it means. A record over the schema's
 * keys, so a key added there and not here does not compile. Exported for
 * tests, which parse every example.
 */
export const SYNTAX: Record<SearchQualifier, [string, string]> = {
  is: ["is:body,comment,spec", "which unit a hit is"],
  state: ["state:open", "the card's status category"],
  status: ['status:"In Progress"', "the card's status, by name"],
  label: ["label:kind:bug", "a label on the card"],
  assignee: ["assignee:@me", "who the card is assigned to"],
  harness: ["harness:codex", "which agent wrote the matched text"],
  session: ["session:<id>", "which agent session wrote it"],
  metadata: [
    "metadata:orch/phase=spec",
    "the card's metadata, by namespace, key or value",
  ],
};

/** With nothing asked yet, the only place the syntax is written out. */
function SyntaxHelp() {
  return (
    <div className="todou-search-syntax max-w-prose">
      <p>
        Terms are ANDed and each one matches anywhere inside the text, so{" "}
        <code>WordDiff</code> finds <code>coalescedWordDiff</code>. Quote a
        phrase to keep it together.
      </p>
      <dl className="todou-search-syntax-keys grid grid-cols-[auto_1fr]">
        {SEARCH_SCHEMA.keys.map((key) => {
          const [syntax, means] = SYNTAX[key];
          return (
            <div key={key} className="contents">
              <dt className="todou-search-syntax-key">{syntax}</dt>
              <dd>{means}</dd>
            </div>
          );
        })}
      </dl>
      <p>
        A comma is any-of and repeating a key is all-of, so{" "}
        <code>label:a,b</code> is either and <code>label:a label:b</code> is
        both; a leading <code>-</code> inverts one of them.{" "}
        <code>harness:</code> and <code>session:</code> follow the text that
        matched, not the card. A key todou does not know stays plain text —{" "}
        <code>area:web</code> is a label name here — so a known one is searched
        literally by quoting it: <code>"harness:"</code>. The same query means
        the same thing in <code>todou search</code>.
      </p>
    </div>
  );
}

/** A card's own column layout, turned into the row the box's panel draws. */
const JUMP_CARD = "todou-search-jump flex-row items-center";

/**
 * What the query names outright, if it names anything. A reader who pastes
 * a ref means that card, and search would only find it if some *text*
 * happened to spell the ref — so it is offered as a jump rather than left
 * to an accidental match. This is also where a shared `?q=T-141` link
 * lands, which is why the offer lives on the page and not only in the box.
 *
 * Nothing is drawn while the lookup is in flight: a box that appears
 * without a title, one line above the results, would push them down just
 * as they arrive.
 */
function JumpBanner({ rows }: { rows: JumpRow[] }) {
  const linkState = useReturnLinkState();
  return (
    <div className="space-y-2">
      {rows.map((row) => {
        if (row.kind === "external") {
          return (
            // A new tab: this one leaves todou, unlike an autolink clicked
            // mid-sentence, which the reader is following as they read.
            <LinkCard
              key={row.href}
              href={row.href}
              target="_blank"
              rel="noreferrer"
              className={JUMP_CARD}
            >
              <JumpRowBody
                icon={
                  <ExternalLinkIcon
                    className="todou-search-jump-icon shrink-0"
                    aria-hidden
                  />
                }
                spelled={row.text}
                identity={null}
                text={row.host}
                textClassName="todou-search-jump-host"
              />
            </LinkCard>
          );
        }
        if (row.kind === "project") {
          return (
            <LinkCard key={row.slug} asChild className={JUMP_CARD}>
              <Link to="/projects/$slug" params={{ slug: row.slug }}>
                <JumpRowBody
                  icon={
                    <ArrowRightIcon
                      className="todou-search-jump-icon shrink-0"
                      aria-hidden
                    />
                  }
                  spelled={row.spelled}
                  identity={null}
                  refClassName="todou-issue-ref"
                  lead={
                    <ProjectIcon
                      project={{
                        slug: row.slug,
                        name: row.name,
                        prefix: row.prefix,
                        icon_url: row.icon_url,
                      }}
                      className="todou-project-icon shrink-0"
                      aria-hidden
                    />
                  }
                  text={row.name}
                  textClassName="todou-search-jump-title"
                />
              </Link>
            </LinkCard>
          );
        }
        if (row.state !== "ready") return null;
        return (
          <LinkCard key={row.spelled} asChild className={JUMP_CARD}>
            <CardLink
              slug={row.slug}
              number={row.number}
              hash={
                row.commentId === undefined
                  ? undefined
                  : commentAnchor(row.commentId)
              }
              // The timeline owns anchor positioning; the router's own scroll
              // races it.
              hashScrollIntoView={false}
              state={linkState}
            >
              <JumpRowBody
                icon={
                  <ArrowRightIcon
                    className="todou-search-jump-icon shrink-0"
                    aria-hidden
                  />
                }
                spelled={row.spelled}
                identity={{
                  slug: row.slug,
                  prefix: row.prefix,
                  number: row.number,
                  ...(row.commentId === undefined
                    ? {}
                    : { commentId: row.commentId }),
                }}
                refClassName="todou-issue-ref"
                text={<IssueTitle item={row.item} />}
                textClassName="todou-search-jump-title"
                byline={row.commentBy}
                trailing={
                  <span className={STATUS_ASIDE}>
                    <StatusPill status={row.item.status} />
                  </span>
                }
              />
            </CardLink>
          </LinkCard>
        );
      })}
    </div>
  );
}

/** Null on a server predating T-815, whose hits carry neither field. */
function bylineOf(hit: SearchItem): Byline | null {
  if (!hit.author || !hit.created_at) return null;
  return {
    author: hit.author,
    context: hit.agent_context ?? null,
    at: hit.created_at,
  };
}

/**
 * The wide layout's author: an avatar alone, the name in its tooltip and,
 * for a screen reader, in text beside it.
 */
function BylineAvatar({ author }: { author: UserRef }) {
  const name = displayNameOf(author);
  return (
    <>
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <UserAvatar user={author} badge aria-hidden />
            </span>
          </TooltipTrigger>
          <TooltipContent>{name}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <span className="sr-only">{name}</span>
    </>
  );
}

/**
 * One hit, as a real link to the thing it found — comments carry their
 * permalink fragment, spec hits open the file they matched in.
 */
function HitRow({ slug, hit }: { slug: string; hit: SearchItem }) {
  const linkState = useReturnLinkState();
  const byline = bylineOf(hit);
  const where = (
    <span className="todou-search-hit-meta max-w-full wrap-anywhere">
      {whereLabel(hit)}
    </span>
  );
  const snippet = (
    <span className="todou-search-hit-snippet min-w-0 flex-1 basis-40 break-words">
      <SearchHighlight snippet={hit.snippet} />
    </span>
  );
  // Both layouts are drawn and a container query shows one, so neither the
  // badge nor `hidden` has to move between them; `display: none` keeps the
  // other out of the accessibility tree too.
  const body =
    byline === null ? (
      <>
        {where}
        {snippet}
        {hit.hidden && <HiddenMark />}
      </>
    ) : (
      <>
        <span data-byline="wide" className="hidden self-center @3xl/hits:flex">
          <BylineAvatar author={byline.author} />
        </span>
        {where}
        {snippet}
        <span
          data-byline="wide"
          className="todou-byline hidden items-baseline @3xl/hits:flex"
        >
          {hit.hidden && <HiddenMark />}
          <AgentContextBadge
            context={byline.context}
            interactive={false}
            className="-my-1 self-center"
          />
          <BylineTime at={byline.at} />
        </span>
        <StackedByline
          data-byline="narrow"
          byline={byline}
          hidden={hit.hidden}
          className="basis-full @3xl/hits:hidden"
        />
      </>
    );
  // Where it is found and the words found there stand side by side for as long
  // as the words have a column to stand in; else each has a line of its own. A
  // file under several folders left them the width of two letters (T-1181).
  const className = clsx(
    "todou-search-hit flex flex-wrap items-baseline",
    byline !== null &&
      "todou-search-hit--with-byline @3xl/hits:grid @3xl/hits:grid-cols-[auto_fit-content(40%)_minmax(0,1fr)_auto]",
  );

  if (hit.kind === "spec") {
    return (
      <SpecLink
        slug={slug}
        number={hit.issue.number}
        search={hit.spec_path === null ? {} : { file: hit.spec_path }}
        state={linkState}
        className={className}
      >
        {body}
      </SpecLink>
    );
  }
  return (
    <CardLink
      slug={slug}
      number={hit.issue.number}
      hash={hit.comment_id === null ? undefined : commentAnchor(hit.comment_id)}
      // The timeline owns anchor positioning; the router's own scroll races it.
      hashScrollIntoView={false}
      state={linkState}
      className={className}
    >
      {body}
    </CardLink>
  );
}

/**
 * Which kinds of hit to show. They rewrite this page's own search params,
 * which is the case `navigate()` is for — there is no destination until the
 * click.
 *
 * They write `is:` into the query rather than `?in=`, so the box above shows
 * what they did and the same string can be pasted into `todou search`. An
 * older link's `?in=` still presses them on arrival, and the first click
 * folds it into the query and drops it — one fact in one place from then on.
 * None pressed is all three.
 */
function DomainFilter({
  slug,
  search,
}: {
  slug: string;
  search: SearchPageSearch;
}) {
  const navigate = useNavigate();
  const selected = domainsOf(search);
  const toggle = (value: SearchDomain) => {
    const next = selected.includes(value)
      ? selected.filter((d) => d !== value)
      : [...selected, value];
    navigate({
      to: "/projects/$slug/search",
      params: { slug },
      search: {
        ...search,
        q: withDomains(search.q ?? "", next),
        in: undefined,
      },
    });
  };

  return (
    <fieldset
      aria-label="Search in"
      className="todou-search-domains flex flex-wrap"
    >
      {DOMAIN_LABELS.map((domain) => (
        <Toggle
          key={domain.value}
          pressed={selected.includes(domain.value)}
          onPressedChange={() => toggle(domain.value)}
        >
          {domain.label}
        </Toggle>
      ))}
    </fieldset>
  );
}
