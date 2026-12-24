import { Button } from "@orz/ui/components/button";
import { Card, CardFooter, CardHeader } from "@orz/ui/components/card";
import { FileStatusMark } from "@orz/ui/components/file-tree";
import { List, ListItem } from "@orz/ui/components/list";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useQuery } from "@tanstack/react-query";
import { SpecPushedPayload } from "@todou/shared";
import { clsx } from "clsx";
import {
  BookOpenTextIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileCheck2Icon,
  UnfoldHorizontalIcon,
} from "lucide-react";
import { useState } from "react";
import {
  specCommentsQuery,
  specQuery,
  specVersionStatsQuery,
  useIsVersionPusher,
} from "@/api/spec.ts";
import { SpecLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { diffstatCells, type SpecFileStat } from "@/lib/spec-version-stats.ts";

// Each change as the spec page's file tree marks it (T-910). The mark is
// hidden from a screen reader, so the row says the status in words, in orz
// FileTree's own.
const CHANGE_MARK: Record<
  SpecFileStat["change"],
  { status: "added" | "modified" | "deleted" | "renamed"; label: string }
> = {
  added: { status: "added", label: "Added" },
  modified: { status: "modified", label: "Modified" },
  removed: { status: "deleted", label: "Deleted" },
  renamed: { status: "renamed", label: "Renamed" },
};

// The mark's slot is the header chevron's footprint: its icon-sm width, and
// on touch the room orz sets beside that button, so the mark centres under it.
const BADGE_SLOT = "inline-flex w-6 shrink-0 justify-center touch:mx-hit-sm";
// As wide as DiffstatBar (five 6px cells 1.5px apart): ↔ stands in it so the
// header's total ends where each row's numbers do.
const BAR_SLOT = "flex w-9 shrink-0 justify-end";

/**
 * Version card under a spec_pushed event (T-59): the pushed version's file
 * list with git-stats-style changes. Click contract — file name opens that
 * file at that (historical) version, the ± numbers open the per-file diff,
 * the title opens the whole version, ↔ the whole diff. Expanded by
 * default; the chevron collapses to the header line.
 */
export function SpecVersionCard({
  slug,
  issueNumber,
  payload,
}: {
  slug: string;
  issueNumber: number;
  payload: Record<string, unknown>;
}) {
  const parsed = SpecPushedPayload.safeParse(payload);
  if (!parsed.success) return null;
  return (
    <SpecVersionCardBody
      slug={slug}
      issueNumber={issueNumber}
      payload={parsed.data}
    />
  );
}

function SpecVersionCardBody({
  slug,
  issueNumber,
  payload,
}: {
  slug: string;
  issueNumber: number;
  payload: SpecPushedPayload;
}) {
  const [expanded, setExpanded] = useState(true);
  const version = payload.version;
  const params = { slug, number: String(issueNumber) };
  const returnState = useReturnLinkState();

  const stats = useQuery(specVersionStatsQuery(slug, issueNumber, payload));
  const byPath = new Map(stats.data?.map((s) => [s.path, s]) ?? []);
  const totals = (stats.data ?? []).reduce(
    (acc, s) => ({ plus: acc.plus + s.plus, minus: acc.minus + s.minus }),
    { plus: 0, minus: 0 },
  );

  // Annotation footprint: review comments anchored at exactly this version.
  const comments = useQuery(specCommentsQuery(slug, issueNumber));
  const anchoredHere =
    comments.data?.items.filter((i) => i.anchor.version === version) ?? [];
  const outdatedHere = anchoredHere.filter((i) => i.outdated);

  // Review call to action (T-103). The card exists because a push happened,
  // so the spec provably exists — no 404 probe to gate here.
  const info = useQuery(specQuery(slug, issueNumber)).data;
  const withdrawal = info?.versions.find(
    (v) => v.number === version,
  )?.withdrawal;
  const currentlyWithdrawn =
    info?.current_version === version && info.review_status === "withdrawn";
  // The account that pushed a version can never sign it off (the server
  // answers 403), so its own view gets the state without the button.
  const isPusher = useIsVersionPusher(slug, issueNumber, version);
  const awaitingReview =
    info?.current_version === version &&
    info.review_status === "unreviewed" &&
    !isPusher;

  // A rename exists only once both snapshots are in hand, and the payload is
  // added/removed all the way down — so the two rows merge into one when the
  // stats land, rather than the event carrying a pairing it cannot make.
  const rows: Array<{
    path: string;
    change: SpecFileStat["change"];
    from?: string;
  }> = stats.data ?? [
    ...payload.added.map((path) => ({ path, change: "added" as const })),
    ...payload.changed.map((path) => ({ path, change: "modified" as const })),
    ...payload.removed.map((path) => ({ path, change: "removed" as const })),
  ];

  return (
    // The same orz Card a comment is, so the indent and the narrower width
    // are what mark it as its push's attachment rather than another comment
    // (T-887). The indent is where the event's actor starts: the row's pl-1
    // and 14px icon, then gap-2 from sm up, and below sm a 13px space. A
    // version waiting on the reader's review is orz's warning card (T-910).
    <Card
      intent={awaitingReview ? "warning" : undefined}
      className="mt-1 mb-2 ml-6.5 max-w-xl gap-0 py-0 max-sm:ml-5.5"
    >
      <CardHeader
        className={clsx(
          "flex-nowrap gap-2 px-2 py-1 text-ui",
          !expanded && "border-b-0",
        )}
      >
        <Button
          size="icon-sm"
          variant="ghost"
          className="size-6 text-muted-foreground hover:text-foreground aria-expanded:text-foreground touch:size-field-touch"
          aria-label={expanded ? "collapse file list" : "expand file list"}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
        <BookOpenTextIcon className="size-4 shrink-0 text-muted-foreground" />
        <SpecLink
          slug={params.slug}
          number={params.number}
          search={{ v: version }}
          state={returnState}
          className="shrink-0 font-medium hover:underline"
        >
          Spec v{version}
        </SpecLink>
        {(currentlyWithdrawn || withdrawal) && (
          <span className="text-ui-sm text-muted-foreground">
            {currentlyWithdrawn
              ? "withdrawn · reworking"
              : "previously withdrawn"}
          </span>
        )}
        {payload.message !== null && (
          <span className="truncate text-ui-sm text-muted-foreground">
            {payload.message}
          </span>
        )}
        <span className="ml-auto shrink-0 space-x-1 font-mono text-ui-sm">
          {stats.data ? (
            <>
              {totals.plus > 0 && (
                <span className="diff-addition-text font-semibold">
                  +{totals.plus}
                </span>
              )}
              {totals.minus > 0 && (
                <span className="diff-deletion-text font-semibold">
                  −{totals.minus}
                </span>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">…</span>
          )}
        </span>
        {version > 1 && (
          <span className={BAR_SLOT}>
            <Button
              asChild
              size="icon-sm"
              variant="ghost"
              className="size-6 text-muted-foreground hover:text-foreground aria-expanded:text-foreground touch:size-field-touch"
            >
              <SpecLink
                slug={params.slug}
                number={params.number}
                search={{ v: version, compare: version - 1 }}
                state={returnState}
                aria-label={`diff v${version - 1} to v${version}`}
                title={`diff v${version - 1}…v${version}`}
              >
                <UnfoldHorizontalIcon />
              </SpecLink>
            </Button>
          </span>
        )}
      </CardHeader>

      {expanded && (
        <List variant="collection">
          <ul>
            {rows.map((row) => {
              const stat = byPath.get(row.path);
              const mark = CHANGE_MARK[row.change];
              const removed = row.change === "removed";
              // A deleted file has nothing to open at vN; both its name and
              // numbers lead to the diff. v1 has no diff side at all.
              const diffSearch =
                version > 1
                  ? { file: row.path, v: version, compare: version - 1 }
                  : undefined;
              const nameSearch = removed
                ? diffSearch
                : { file: row.path, v: version };
              return (
                <ListItem asChild key={row.path}>
                  <li className="flex items-center gap-2 px-2 py-1 text-ui-sm hover:bg-muted/40">
                    <span className={BADGE_SLOT}>
                      <FileStatusMark status={mark.status} />
                    </span>
                    {row.from !== undefined && (
                      <>
                        <span className="truncate font-mono text-muted-foreground">
                          {row.from}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          →
                        </span>
                      </>
                    )}
                    {nameSearch ? (
                      <SpecLink
                        slug={params.slug}
                        number={params.number}
                        search={nameSearch}
                        state={returnState}
                        className={clsx(
                          "truncate font-mono hover:underline",
                          removed && "text-muted-foreground line-through",
                        )}
                      >
                        {row.path}
                      </SpecLink>
                    ) : (
                      <span
                        className={clsx(
                          "truncate font-mono",
                          removed && "text-muted-foreground line-through",
                        )}
                      >
                        {row.path}
                      </span>
                    )}
                    <span className="sr-only">, {mark.label}</span>
                    <span className="ml-auto shrink-0">
                      {stat &&
                        (diffSearch ? (
                          <SpecLink
                            slug={params.slug}
                            number={params.number}
                            search={diffSearch}
                            state={returnState}
                            className="group inline-flex items-center gap-2"
                            title={`diff v${version - 1}…v${version} · ${row.path}`}
                          >
                            <StatNumbers stat={stat} />
                            <span className={BAR_SLOT}>
                              <DiffstatBar stat={stat} />
                            </span>
                          </SpecLink>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <StatNumbers stat={stat} />
                          </span>
                        ))}
                    </span>
                  </li>
                </ListItem>
              );
            })}
          </ul>
        </List>
      )}

      {expanded && anchoredHere.length > 0 && (
        // On a phone the two do not fit side by side (T-885): the row breaks
        // between them, because a pill broken across lines is an ellipse.
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t bg-muted/30 px-2.5 py-1 text-ui-sm text-muted-foreground">
          <SpecLink
            slug={params.slug}
            number={params.number}
            search={{ v: version }}
            state={returnState}
            className="hover:underline"
          >
            {anchoredHere.length} review comment
            {anchoredHere.length === 1 ? "" : "s"} anchored at v{version}
          </SpecLink>
          {outdatedHere.length > 0 && (
            <span className="rounded-full border px-1.5 whitespace-nowrap">
              {outdatedHere.length} outdated by later pushes
            </span>
          )}
        </div>
      )}
      {withdrawal && (
        <div className="flex items-center gap-2 border-t bg-muted/30 px-2.5 py-1 text-ui-sm text-muted-foreground">
          <span>
            {"Withdrawn by "}
            <UserChip user={withdrawal.actor} nameClassName="text-ui-sm" />
            {" · "}
            <Timestamp value={withdrawal.created_at} />
            {withdrawal.reason !== null && (
              <>
                {" — "}
                {withdrawal.reason}
              </>
            )}
          </span>
        </div>
      )}

      {awaitingReview && (
        <ReviewCallToAction params={params} version={version} />
      )}
    </Card>
  );
}

/**
 * The review prompt under the newest still-unreviewed version (T-103) —
 * modelled on GitHub's merge box: a footer that outlives the file list's
 * collapse, because the ask is the point of the card. The card's warning
 * intent tints it (T-910). Older versions and settled verdicts never grow
 * one.
 */
function ReviewCallToAction({
  params,
  version,
}: {
  params: { slug: string; number: string };
  version: number;
}) {
  const returnState = useReturnLinkState();
  return (
    <CardFooter
      className="flex-wrap gap-x-3 gap-y-2 px-2.5 py-2"
      data-testid="spec-review-cta"
    >
      <p className="min-w-0 flex-1 font-medium text-ui">Awaiting your review</p>
      <Button asChild>
        <SpecLink
          slug={params.slug}
          number={params.number}
          search={{ v: version }}
          state={returnState}
        >
          <FileCheck2Icon />
          Read &amp; review →
        </SpecLink>
      </Button>
    </CardFooter>
  );
}

export function StatNumbers({ stat }: { stat: SpecFileStat }) {
  return (
    <span className="font-mono group-hover:underline">
      {stat.plus > 0 && (
        <span className="diff-addition-text">+{stat.plus}</span>
      )}
      {stat.plus > 0 && stat.minus > 0 && " "}
      {stat.minus > 0 && (
        <span className="diff-deletion-text">−{stat.minus}</span>
      )}
      {stat.plus === 0 && stat.minus === 0 && (
        <span className="text-muted-foreground">±0</span>
      )}
    </span>
  );
}

export function DiffstatBar({ stat }: { stat: SpecFileStat }) {
  return (
    <span className="inline-flex gap-[1.5px]" aria-hidden>
      {diffstatCells(stat.plus, stat.minus).map((cell, i) => (
        <i
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length decorative cells
          key={i}
          className={clsx(
            "size-1.5 rounded-[1.5px]",
            cell === "plus" && "diff-addition-cell",
            cell === "minus" && "diff-deletion-cell",
            cell === "none" && "bg-border",
          )}
        />
      ))}
    </span>
  );
}
