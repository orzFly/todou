import { Badge, type BadgeIntent } from "@orz/ui/components/badge";
import { LinkCard, LinkCardTitle } from "@orz/ui/components/link-card";
import { List, ListItem } from "@orz/ui/components/list";
import { useQuery } from "@tanstack/react-query";
import { enumLookup, type SpecReviewStatus } from "@todou/shared";
import { ArrowDownIcon, BookOpenTextIcon, FileTextIcon } from "lucide-react";
import { useCanIfLoaded } from "@/api/queries.ts";
import { specVersionStatsQuery, useIssueSpec } from "@/api/spec.ts";
import { SidebarSection } from "@/components/issue/sidebar-section.tsx";
import { CardLink, SpecLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import {
  DiffstatBar,
  StatNumbers,
} from "@/components/timeline/spec-version-card.tsx";
import { eventAnchor } from "@/lib/timeline-anchors.ts";

type BadgeLook = { intent: BadgeIntent } | { variant: "outline" };

/**
 * Each review state as one of orz's badges: a verdict or a pending review in
 * its intent, a withdrawn spec quiet. The name is the one the enum guard's
 * census pins this mapping by (`enum-fallback-baseline.json`).
 */
const STATUS_STYLE: Record<SpecReviewStatus, BadgeLook> = {
  unreviewed: { intent: "warning" },
  approved: { intent: "success" },
  changes_requested: { intent: "danger" },
  withdrawn: { variant: "outline" },
};

const STATUS_LABEL: Record<SpecReviewStatus, string> = {
  unreviewed: "awaiting review",
  approved: "approved",
  changes_requested: "changes requested",
  withdrawn: "withdrawn · reworking",
};

const UNKNOWN_STATUS_STYLE: BadgeLook = { variant: "outline" };

export function specStatusVariant(status: string): BadgeLook {
  return enumLookup(
    STATUS_STYLE,
    status,
    () => UNKNOWN_STATUS_STYLE,
    "review_status",
  );
}

export function specStatusLabel(status: string): string {
  return enumLookup(
    STATUS_LABEL,
    status,
    (value) => `unknown status: ${value}`,
    "review_status",
  );
}

export function SpecStatusBadge({
  status,
  className,
}: {
  status: SpecReviewStatus;
  className?: string;
}) {
  return (
    <Badge {...specStatusVariant(status)} className={className}>
      {specStatusLabel(status)}
    </Badge>
  );
}

/**
 * The lightweight spec entry under the issue body (T-63): one row —
 * version, review state, file count, total ± — whose click anchor-scrolls
 * to the latest spec_pushed event, where the T-59 version card sits
 * expanded. The T-38 anchor machinery does the scrolling/flashing and
 * loads older timeline pages when the push has scrolled out.
 */
export function SpecEntryRow({
  slug,
  issueNumber,
}: {
  slug: string;
  issueNumber: number;
}) {
  const { spec, latest } = useIssueSpec(slug, issueNumber);
  const stats = useQuery({
    ...specVersionStatsQuery(
      slug,
      issueNumber,
      latest.data?.payload ?? {
        version: 1,
        message: null,
        added: [],
        changed: [],
        removed: [],
      },
    ),
    enabled: latest.data != null,
  });
  const returnState = useReturnLinkState();
  if (!spec.data) return null;

  const totals = (stats.data ?? []).reduce(
    (acc, s) => ({ plus: acc.plus + s.plus, minus: acc.minus + s.minus }),
    { plus: 0, minus: 0 },
  );

  // A link standing on the page's ground is a card (orz's Surfaces, T-883),
  // in the app's UI text, its row laid out across rather than down.
  return (
    <LinkCard
      asChild
      size="sm"
      className="todou-spec-entry flex-row flex-wrap items-center"
    >
      <CardLink
        slug={slug}
        number={issueNumber}
        hash={latest.data ? eventAnchor(latest.data.eventId) : undefined}
        hashScrollIntoView={false}
        state={returnState}
        downPage
        data-testid="spec-entry"
      >
        <BookOpenTextIcon className="todou-spec-entry-icon shrink-0" />
        <LinkCardTitle className="todou-spec-entry-title whitespace-nowrap">
          Spec v{spec.data.current_version}
        </LinkCardTitle>
        <SpecStatusBadge status={spec.data.review_status} />
        <span className="todou-spec-entry-count whitespace-nowrap">
          {spec.data.files.length} file{spec.data.files.length === 1 ? "" : "s"}
        </span>
        {stats.data && (totals.plus > 0 || totals.minus > 0) && (
          <span className="todou-spec-entry-stat">
            {totals.plus > 0 && (
              <span className="diff-addition-text">+{totals.plus}</span>
            )}
            {totals.minus > 0 && (
              <span className="diff-deletion-text">−{totals.minus}</span>
            )}
          </span>
        )}
        <span className="todou-spec-entry-jump ml-auto inline-flex shrink-0 items-center">
          <ArrowDownIcon />
          latest push
        </span>
      </CardLink>
    </LinkCard>
  );
}

/**
 * "Latest spec" sidebar section (T-63): review state and file links with
 * the push's ± stats. Deliberately verdict-free — approving belongs to
 * the review view. Renders nothing while the issue has no spec.
 */
export function SpecSidebarSection({
  slug,
  issueNumber,
}: {
  slug: string;
  issueNumber: number;
}) {
  const { spec, latest } = useIssueSpec(slug, issueNumber);
  const stats = useQuery({
    ...specVersionStatsQuery(
      slug,
      issueNumber,
      latest.data?.payload ?? {
        version: 1,
        message: null,
        added: [],
        changed: [],
        removed: [],
      },
    ),
    enabled: latest.data != null,
  });
  const returnState = useReturnLinkState();
  const canReview = useCanIfLoaded(slug, "spec.review");
  if (!spec.data) return null;
  const byPath = new Map(stats.data?.map((s) => [s.path, s]) ?? []);
  const params = { slug, number: String(issueNumber) };
  const heading = (
    <>
      Latest spec{" "}
      <span className="todou-sidebar-section-version">
        v{spec.data.current_version}
      </span>
    </>
  );

  return (
    <SidebarSection
      name="spec"
      testId="spec-sidebar"
      title={
        latest.data ? (
          <CardLink
            slug={params.slug}
            number={params.number}
            hash={eventAnchor(latest.data.eventId)}
            hashScrollIntoView={false}
            state={returnState}
            title="jump to the latest push"
          >
            {heading}
          </CardLink>
        ) : (
          // No push to land on yet, so the title is text — the same reason the
          // badge below drops its link.
          heading
        )
      }
    >
      {latest.data ? (
        <CardLink
          slug={params.slug}
          number={params.number}
          hash={eventAnchor(latest.data.eventId)}
          hashScrollIntoView={false}
          state={returnState}
          title="jump to the latest push"
        >
          <SpecStatusBadge status={spec.data.review_status} />
        </CardLink>
      ) : (
        <SpecStatusBadge status={spec.data.review_status} />
      )}
      <List variant="collection">
        <ul>
          {spec.data.files.map((file) => {
            const stat = byPath.get(file.path);
            return (
              <ListItem asChild key={file.path}>
                <li>
                  <SpecLink
                    slug={params.slug}
                    number={params.number}
                    search={{ file: file.path }}
                    state={returnState}
                    className="todou-sidebar-file flex items-center"
                  >
                    <FileTextIcon className="todou-quiet-icon shrink-0" />
                    <span className="todou-sidebar-file-name todou-code truncate">
                      {file.path}
                    </span>
                    {stat && (
                      <span className="todou-sidebar-file-stat ml-auto inline-flex shrink-0 items-center">
                        <StatNumbers stat={stat} />
                        <DiffstatBar stat={stat} />
                      </span>
                    )}
                  </SpecLink>
                </li>
              </ListItem>
            );
          })}
        </ul>
      </List>
      <SpecLink
        slug={params.slug}
        number={params.number}
        state={returnState}
        className="todou-note todou-note--size-ui-sm todou-plain-link"
      >
        {canReview &&
        spec.data.review_status !== "withdrawn" &&
        spec.data.review_status !== "approved"
          ? "Read & review →"
          : "Read →"}
      </SpecLink>
    </SidebarSection>
  );
}
