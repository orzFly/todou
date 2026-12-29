import { useQuery } from "@tanstack/react-query";
import { clsx } from "clsx";
import { issueQuery } from "@/api/issues.ts";
import { useRefPlacement } from "@/api/prefs.ts";
import { StatusGlyph } from "@/components/issue/status-pill.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { RICH_CHIP_SKIN } from "@/components/shared/rich-chip.ts";

/**
 * A blocker in the trash, laid out like the IssueLink beside it. The normal
 * reference batch excludes trash, so the title comes from the detail
 * endpoint, which applies trash read permissions and shares its cache with
 * the issue page.
 */
export function TrashedBlocker({
  slug,
  number,
  spelling,
  pageSlug,
}: {
  slug: string;
  number: number;
  /** The edge's own spelling, already in the blocker project's format. */
  spelling: string | null;
  pageSlug: string;
}) {
  const issue = useQuery({ ...issueQuery(slug, number), staleTime: 60_000 });
  const refLeads = useRefPlacement("reference") === "before";
  const returnState = useReturnLinkState();
  const spelled = `${slug === pageSlug ? "" : `${slug}/`}${spelling ?? `#${number}`}`;
  if (!issue.data) return <span className="todou-code">{spelled}</span>;
  const { title, status } = issue.data;
  return (
    <CardLink
      slug={slug}
      number={number}
      state={returnState}
      data-issue-link={number}
      data-issue-project={slug === pageSlug ? undefined : slug}
      className={clsx("todou-trashed-blocker", RICH_CHIP_SKIN)}
      title={
        refLeads
          ? `${spelled} ${title} (${status.name})`
          : `${title} ${spelled} (${status.name})`
      }
    >
      <StatusGlyph status={status} className="todou-issue-link-icon inline" />
      {/* Spaces outside the ref, as in IssueLink. */}
      {refLeads && (
        <>
          <span className="todou-trashed-blocker-ref">{spelled}</span>{" "}
        </>
      )}
      {title}
      {!refLeads && (
        <>
          {" "}
          <span className="todou-trashed-blocker-ref">{spelled}</span>
        </>
      )}
    </CardLink>
  );
}
