import { Button } from "@orz/ui/components/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@orz/ui/components/card";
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
import { useCanIfLoaded } from "@/api/queries.ts";
import { refConfigFor, referenceConfigQuery } from "@/api/references.ts";
import {
  specCommentsQuery,
  specQuery,
  specVersionStatsQuery,
  useIsVersionPusher,
} from "@/api/spec.ts";
import { SpecLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { linkifyIssueRefs } from "@/components/timeline/event-row.tsx";
import { UNDER_SENTENCE } from "@/components/timeline/timeline-run.tsx";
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
  const canReview = useCanIfLoaded(slug, "spec.review");
  const refConfig = refConfigFor(useQuery(referenceConfigQuery(slug)).data);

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
    // (T-887). A version waiting on the reader's review is orz's warning card
    // (T-910); one waiting on somebody else's is not (T-1092).
    <Card
      intent={awaitingReview && canReview ? "warning" : undefined}
      className={clsx("todou-spec-version-card mt-1 max-w-xl", UNDER_SENTENCE)}
    >
      <CardHeader
        data-collapsed={expanded ? undefined : ""}
        className="todou-spec-version-card-head sm:flex-nowrap"
      >
        <Button
          size="icon-sm"
          variant="ghost"
          className="todou-quiet-button todou-spec-version-card-button touch:size-field-touch"
          aria-label={expanded ? "collapse file list" : "expand file list"}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
        <BookOpenTextIcon className="todou-spec-version-card-icon shrink-0" />
        <SpecLink
          slug={params.slug}
          number={params.number}
          search={{ v: version }}
          state={returnState}
          className="todou-spec-version-card-title shrink-0"
        >
          Spec v{version}
        </SpecLink>
        {(currentlyWithdrawn || withdrawal) && (
          <span className="todou-note todou-note--size-ui-sm max-sm:min-w-0 max-sm:flex-1">
            {currentlyWithdrawn
              ? "withdrawn · reworking"
              : "previously withdrawn"}
          </span>
        )}
        {payload.message !== null && (
          // On a phone what is beside it leaves it no room for two words, so it
          // has the line under them.
          <span
            className="todou-note todou-note--size-ui-sm line-clamp-2 min-w-0 wrap-anywhere max-sm:order-last max-sm:basis-full"
            title={payload.message}
          >
            {linkifyIssueRefs(payload.message, slug, refConfig)}
          </span>
        )}
        <span className="todou-spec-version-card-totals ml-auto shrink-0">
          {stats.data ? (
            <>
              {totals.plus > 0 && (
                <span className="todou-spec-version-card-total diff-addition-text">
                  +{totals.plus}
                </span>
              )}
              {totals.minus > 0 && (
                <span className="todou-spec-version-card-total diff-deletion-text">
                  −{totals.minus}
                </span>
              )}
            </>
          ) : (
            <span className="todou-note">…</span>
          )}
        </span>
        {version > 1 && (
          <span className={BAR_SLOT}>
            <Button
              asChild
              size="icon-sm"
              variant="ghost"
              className="todou-quiet-button todou-spec-version-card-button touch:size-field-touch"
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
        <CardContent className="todou-spec-version-card-files">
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
                    <li className="todou-spec-version-card-file flex items-center">
                      <span className={BADGE_SLOT}>
                        <FileStatusMark status={mark.status} />
                      </span>
                      {row.from !== undefined && (
                        <>
                          <span className="todou-spec-version-card-from truncate">
                            {row.from}
                          </span>
                          <span className="todou-note shrink-0">→</span>
                        </>
                      )}
                      {nameSearch ? (
                        <SpecLink
                          slug={params.slug}
                          number={params.number}
                          search={nameSearch}
                          state={returnState}
                          data-deleted={removed ? "" : undefined}
                          className="todou-spec-version-card-path truncate"
                        >
                          {row.path}
                        </SpecLink>
                      ) : (
                        <span
                          data-deleted={removed ? "" : undefined}
                          className="todou-spec-version-card-path truncate"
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
                              className="todou-spec-version-card-stat inline-flex items-center"
                              title={`diff v${version - 1}…v${version} · ${row.path}`}
                            >
                              <StatNumbers stat={stat} />
                              <span className={BAR_SLOT}>
                                <DiffstatBar stat={stat} />
                              </span>
                            </SpecLink>
                          ) : (
                            <span className="todou-spec-version-card-stat inline-flex items-center">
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
        </CardContent>
      )}

      {expanded && anchoredHere.length > 0 && (
        // On a phone the two do not fit side by side (T-885): the row breaks
        // between them, because a pill broken across lines is an ellipse.
        <div className="todou-spec-version-card-verdicts flex flex-wrap items-center">
          <SpecLink
            slug={params.slug}
            number={params.number}
            search={{ v: version }}
            state={returnState}
            className="todou-plain-link"
          >
            {anchoredHere.length} review comment
            {anchoredHere.length === 1 ? "" : "s"} anchored at v{version}
          </SpecLink>
          {outdatedHere.length > 0 && (
            <span className="todou-spec-version-card-outdated whitespace-nowrap">
              {outdatedHere.length} outdated by later pushes
            </span>
          )}
        </div>
      )}
      {withdrawal && (
        <div className="todou-spec-version-card-withdrawal flex items-center">
          <span>
            {"Withdrawn by "}
            <UserChip
              user={withdrawal.actor}
              nameClassName="todou-spec-version-card-actor"
            />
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
        <ReviewCallToAction
          params={params}
          version={version}
          canReview={canReview}
        />
      )}
    </Card>
  );
}

/**
 * The review prompt under the newest still-unreviewed version (T-103) —
 * modelled on GitHub's merge box: a footer that outlives the file list's
 * collapse, because the ask is the point of the card. The card's warning
 * intent tints it (T-910). Older versions and settled verdicts never grow
 * one. A reader who may not review is told what the version waits for and
 * offered it to read (T-1092).
 */
function ReviewCallToAction({
  params,
  version,
  canReview,
}: {
  params: { slug: string; number: string };
  version: number;
  canReview: boolean;
}) {
  const returnState = useReturnLinkState();
  return (
    <CardFooter
      className="todou-spec-version-card-review flex-wrap"
      data-testid="spec-review-cta"
    >
      <p className="todou-spec-version-card-review-title min-w-0 flex-1">
        {canReview ? "Awaiting your review" : "Awaiting review"}
      </p>
      <Button asChild variant={canReview ? "default" : "outline"}>
        <SpecLink
          slug={params.slug}
          number={params.number}
          search={{ v: version }}
          state={returnState}
        >
          {canReview ? <FileCheck2Icon /> : <BookOpenTextIcon />}
          {canReview ? "Read & review →" : "Read spec →"}
        </SpecLink>
      </Button>
    </CardFooter>
  );
}

export function StatNumbers({ stat }: { stat: SpecFileStat }) {
  return (
    <span className="todou-spec-version-card-counts">
      {stat.plus > 0 && (
        <span className="diff-addition-text">+{stat.plus}</span>
      )}
      {stat.plus > 0 && stat.minus > 0 && " "}
      {stat.minus > 0 && (
        <span className="diff-deletion-text">−{stat.minus}</span>
      )}
      {stat.plus === 0 && stat.minus === 0 && (
        <span className="todou-note">±0</span>
      )}
    </span>
  );
}

export function DiffstatBar({ stat }: { stat: SpecFileStat }) {
  return (
    <span className="todou-spec-version-card-bar inline-flex" aria-hidden>
      {diffstatCells(stat.plus, stat.minus).map((cell, i) => (
        <i
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length decorative cells
          key={i}
          className={clsx(
            "todou-spec-version-card-bar-cell",
            cell === "plus" && "diff-addition-cell",
            cell === "minus" && "diff-deletion-cell",
            cell === "none" && "todou-spec-version-card-bar-cell--kind-none",
          )}
        />
      ))}
    </span>
  );
}
