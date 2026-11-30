import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type AttachmentDetail, formatRef } from "@todou/shared";
import {
  DownloadIcon,
  FileIcon,
  FileQuestionIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect } from "react";
import { attachmentQuery } from "@/api/attachments.ts";
import { issueQuery } from "@/api/issues.ts";
import { projectQuery } from "@/api/queries.ts";
import { useRefPrefix } from "@/api/references.ts";
import { PagePending } from "@/components/page-skeleton.tsx";
import { IssueTitle } from "@/components/shared/issue-title.tsx";
import {
  parseAttachmentHref,
  viewHrefFromDownload,
} from "@/lib/attachment-refs.ts";
import { statusOf } from "@/lib/http-status.ts";

/**
 * Where the server sends a browser that opens an HTML, XML or SVG file's
 * `/view` as a page of its own (T-652): the file framed under a bar todou
 * draws, so a page made to look like todou's cannot pass for it.
 *
 * The frame is the embedding every todou page uses for these files: only
 * `allow-scripts`, so the file runs in an opaque origin, and can neither
 * navigate this page nor open windows or dialogs; without `allowfullscreen`
 * it cannot cover the bar either.
 */
export function AttachmentFramePage() {
  const { slug, id } = useParams({
    from: "/authed/projects/$slug/attachments/$id",
  });
  const attachmentId = Number(id);
  const valid = Number.isInteger(attachmentId) && attachmentId > 0;
  const attachment = useQuery({
    ...attachmentQuery(slug, attachmentId),
    enabled: valid,
  });
  const navigate = useNavigate();

  // A file that moved with its card answers from where it lives now, and the
  // address follows it; `replace`, as the old one is no place to come back to.
  const moved = attachment.data
    ? movedTo(attachment.data, slug, attachmentId)
    : null;
  const movedSlug = moved?.slug;
  const movedId = moved?.id;
  useEffect(() => {
    if (movedSlug === undefined || movedId === undefined) return;
    navigate({
      to: "/projects/$slug/attachments/$id",
      params: { slug: movedSlug, id: String(movedId) },
      replace: true,
    });
  }, [movedSlug, movedId, navigate]);

  const status = statusOf(attachment.error);
  if (!valid || status === 404 || status === 410) return <MissingFile />;
  if (attachment.data === undefined && attachment.isError) {
    return (
      <LoadFailure
        orientation="vertical"
        icon={FileIcon}
        message="Couldn't load this file"
        detail={attachment.error?.message}
        onRetry={() => attachment.refetch()}
        retrying={attachment.isFetching}
        className="p-4 pt-10"
      />
    );
  }
  // Nothing framed before the answer: the frame would show whatever the
  // address returned, an error's JSON included.
  if (attachment.data === undefined || moved !== null) return <PagePending />;
  return <FramedFile slug={slug} attachment={attachment.data} />;
}

/** Where the answer says the file lives, when that is not where it was asked. */
function movedTo(
  attachment: AttachmentDetail,
  slug: string,
  id: number,
): { slug: string; id: number } | null {
  const ref = parseAttachmentHref(attachment.url);
  if (ref === null || ref.project.kind !== "slug") return null;
  if (ref.project.slug === slug && ref.id === id) return null;
  return { slug: ref.project.slug, id: ref.id };
}

/** Never current: each crumb points somewhere this page is not. */
const NOT_CURRENT = { exact: true, includeSearch: false } as const;
const CRUMB = "relative whitespace-nowrap hover:underline touch:hit-area";

function Separator() {
  return (
    <span aria-hidden className="shrink-0 text-muted-foreground/50">
      /
    </span>
  );
}

function FramedFile({
  slug,
  attachment,
}: {
  slug: string;
  attachment: AttachmentDetail;
}) {
  const project = useQuery(projectQuery(slug));
  const issueNumber = attachment.issue_number;
  const issue = useQuery({
    ...issueQuery(slug, issueNumber ?? 0),
    enabled: issueNumber !== null,
  });
  const prefix = useRefPrefix(slug);
  return (
    <>
      {/* Below `sm` the path takes the first line whole and the sentence
      and Download wrap under it; nothing is hidden at any width, and only
      the card's title and the file name give up room. */}
      <header className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5 border-[color-mix(in_oklab,var(--warning)_35%,var(--border))] border-b bg-warning/10 px-4 py-1.5 text-ui">
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full"
        >
          <Link
            to="/projects"
            activeOptions={NOT_CURRENT}
            className={cn(
              CRUMB,
              "flex shrink-0 items-center gap-1.5 font-semibold",
            )}
          >
            <span aria-hidden>🥔</span>todou
          </Link>
          <Separator />
          <Link
            to="/projects/$slug"
            params={{ slug }}
            activeOptions={NOT_CURRENT}
            className={cn(CRUMB, "shrink-0")}
          >
            {project.data?.name ?? slug}
          </Link>
          {issueNumber !== null && (
            <>
              <Separator />
              <Link
                to="/projects/$slug/issues/$number"
                params={{ slug, number: String(issueNumber) }}
                activeOptions={NOT_CURRENT}
                className={cn(CRUMB, "min-w-0 truncate")}
              >
                {formatRef(prefix, issueNumber)}
                {issue.data && (
                  <>
                    {" "}
                    <IssueTitle item={issue.data} />
                  </>
                )}
              </Link>
            </>
          )}
          <Separator />
          <span
            aria-current="page"
            className="min-w-0 truncate whitespace-nowrap text-muted-foreground"
          >
            {attachment.filename}
          </span>
        </nav>
        {/* orz's warning-on-its-tint mix is 65% foreground; Catppuccin
        Latte's pale yellow needs 75% to hold this sentence at 4.5:1. */}
        <p className="flex items-center gap-2 whitespace-nowrap font-medium text-[color-mix(in_oklab,var(--warning),var(--foreground)_75%)]">
          <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
          The page below isn't part of todou.
        </p>
        <Button asChild variant="ghost" size="xs">
          <a href={attachment.url}>
            <DownloadIcon aria-hidden />
            Download
          </a>
        </Button>
      </header>
      <main className="flex min-h-0 flex-1">
        <iframe
          src={viewHrefFromDownload(attachment.url)}
          sandbox="allow-scripts"
          title={attachment.filename}
          className="block min-h-0 w-full flex-1 border-0 bg-white"
        />
      </main>
    </>
  );
}

function MissingFile() {
  return (
    <div className="p-4 pt-10">
      <EmptyState
        orientation="vertical"
        icon={FileQuestionIcon}
        title="This file does not exist, or you do not have access to it."
        action={
          <Button asChild size="sm">
            <Link to="/projects">All projects</Link>
          </Button>
        }
      />
    </div>
  );
}
