import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { Card, CardHeader } from "@orz/ui/components/card";
import { List, ListItem } from "@orz/ui/components/list";
import { Pane } from "@orz/ui/components/pane";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SpecPushedPayload } from "@todou/shared";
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
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { diffstatCells, type SpecFileStat } from "@/lib/spec-version-stats.ts";

const CHANGE_BADGE: Record<
  SpecFileStat["change"],
  { glyph: string; className: string }
> = {
  added: { glyph: "A", className: "diff-addition-badge" },
  modified: {
    glyph: "M",
    className:
      "bg-warning/20 text-[color-mix(in_oklab,var(--warning),var(--foreground)_65%)]",
  },
  removed: { glyph: "D", className: "diff-deletion-badge" },
  renamed: {
    glyph: "R",
    className:
      "bg-primary/15 text-[color-mix(in_oklab,var(--primary),var(--foreground)_65%)]",
  },
};

// The badge's slot is the header chevron's footprint: its icon-sm width, and
// on touch the room orz sets beside that button, so the badge centres under it.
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
    // and 14px icon, then gap-2 from sm up, and below sm a 13px space.
    <Card className="mt-1 mb-2 ml-6.5 max-w-xl gap-0 py-0 max-sm:ml-5.5">
      <CardHeader
        className={cn(
          "flex-nowrap gap-2 px-2 py-1 text-ui",
          !expanded && "border-b-0",
        )}
      >
        <Button
          size="icon-sm"
          variant="ghost"
          className="size-6 text-muted-foreground"
          aria-label={expanded ? "collapse file list" : "expand file list"}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
        <BookOpenTextIcon className="size-4 shrink-0 text-muted-foreground" />
        <Link
          to="/projects/$slug/issues/$number/spec"
          params={params}
          search={{ v: version }}
          state={returnState}
          className="shrink-0 font-medium hover:underline"
        >
          Spec v{version}
        </Link>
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
              className="size-6 text-muted-foreground"
            >
              <Link
                to="/projects/$slug/issues/$number/spec"
                params={params}
                search={{ v: version, compare: version - 1 }}
                state={returnState}
                aria-label={`diff v${version - 1} to v${version}`}
                title={`diff v${version - 1}…v${version}`}
              >
                <UnfoldHorizontalIcon />
              </Link>
            </Button>
          </span>
        )}
      </CardHeader>

      {expanded && (
        <List purpose="collection">
          <ul>
            {rows.map((row) => {
              const stat = byPath.get(row.path);
              const badge = CHANGE_BADGE[row.change];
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
                      <span
                        className={cn(
                          "inline-flex size-4 items-center justify-center rounded font-bold text-ui-xs",
                          badge.className,
                        )}
                      >
                        {badge.glyph}
                      </span>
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
                      <Link
                        to="/projects/$slug/issues/$number/spec"
                        params={params}
                        search={nameSearch}
                        state={returnState}
                        className={cn(
                          "truncate font-mono hover:underline",
                          removed && "text-muted-foreground line-through",
                        )}
                      >
                        {row.path}
                      </Link>
                    ) : (
                      <span
                        className={cn(
                          "truncate font-mono",
                          removed && "text-muted-foreground line-through",
                        )}
                      >
                        {row.path}
                      </span>
                    )}
                    <span className="ml-auto shrink-0">
                      {stat &&
                        (diffSearch ? (
                          <Link
                            to="/projects/$slug/issues/$number/spec"
                            params={params}
                            search={diffSearch}
                            state={returnState}
                            className="group inline-flex items-center gap-2"
                            title={`diff v${version - 1}…v${version} · ${row.path}`}
                          >
                            <StatNumbers stat={stat} />
                            <span className={BAR_SLOT}>
                              <DiffstatBar stat={stat} />
                            </span>
                          </Link>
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
          <Link
            to="/projects/$slug/issues/$number/spec"
            params={params}
            search={{ v: version }}
            state={returnState}
            className="hover:underline"
          >
            {anchoredHere.length} review comment
            {anchoredHere.length === 1 ? "" : "s"} anchored at v{version}
          </Link>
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
 * modelled on GitHub's merge box: a tinted footer that outlives the file
 * list's collapse, because the ask is the point of the card. Older
 * versions and settled verdicts never grow one.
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
    <Pane
      purpose="toolbar"
      edge="top"
      // Badge's warning tokens, so the ask reads as the same state the
      // sidebar's "awaiting review" badge names.
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-warning/35 bg-warning/10 px-2.5 py-2 dark:bg-warning/20"
      data-testid="spec-review-cta"
    >
      <p className="min-w-0 flex-1 font-medium text-ui text-[color-mix(in_oklab,var(--warning),var(--foreground)_65%)]">
        Awaiting your review
      </p>
      <Button asChild>
        <Link
          to="/projects/$slug/issues/$number/spec"
          params={params}
          search={{ v: version }}
          state={returnState}
        >
          <FileCheck2Icon />
          Read &amp; review →
        </Link>
      </Button>
    </Pane>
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
          className={cn(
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
