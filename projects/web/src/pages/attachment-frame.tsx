import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type AttachmentDetail, formatRef, MovedError } from "@todou/shared";
import { LOGO_16 } from "@todou/shared/logo";
import { clsx } from "clsx";
import {
  DownloadIcon,
  FileIcon,
  FileQuestionIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect } from "react";
import { attachmentQuery, attachmentsQuery } from "@/api/attachments.ts";
import { issueQuery } from "@/api/issues.ts";
import { projectQuery, versionQuery } from "@/api/queries.ts";
import { useRefPrefix } from "@/api/references.ts";
import { PagePending } from "@/components/page-skeleton.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { IssueTitle } from "@/components/shared/issue-title.tsx";
import { NetworkToggle } from "@/components/shared/network-toggle.tsx";
import { PdfFrame } from "@/components/shared/pdf-frame.tsx";
import { SiteLogo } from "@/components/shared/site-logo.tsx";
import {
  isAudioOrVideo,
  isPdfType,
  parseAttachmentHref,
  variantHref,
} from "@/lib/attachment-refs.ts";
import { useSiteName } from "@/lib/branding.ts";
import { useHtmlNetwork, withNetwork } from "@/lib/external-content.ts";
import { statusOf } from "@/lib/http-status.ts";
import { NOT_CURRENT } from "@/lib/nav-current.ts";
import { frameSandbox } from "@/lib/usercontent.ts";
import { namesAttachment } from "@/lib/viewer-history.ts";

/**
 * Where the server sends a browser that opens an HTML, XML or SVG file's
 * `/view` as a page of its own (T-652), and where the user content site sends
 * one that opens any of a card's files (T-873): the file framed under a bar
 * todou draws, so a page made to look like todou's cannot pass for it.
 *
 * The frame is the embedding every todou page uses for these files, its
 * sandbox from `frameSandbox`: it can never navigate this page or open
 * windows, and without `allowfullscreen` it cannot cover the bar either.
 *
 * A PDF is in a `PdfFrame`, which has no sandbox, as the viewer's has none
 * (T-950): under either that `frameSandbox` gives, Chromium shows an error
 * page in place of its PDF viewer. What it then holds is that viewer's own
 * document, which cannot reach this page. `/view` answers by the stored type,
 * so a file framed that way is answered as a PDF.
 *
 * Audio and video are not framed but sent on to their `/view` (T-949). A tab
 * plays them in the browser's own media document, which can pass for nothing,
 * while Chromium's player never loads in a frame on an opaque origin — which
 * this one is on a deployment without the user content site.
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

  // `replace`: this address is no place to come back to. The `/view` of
  // audio or video never sends a tab back here — the server's
  // content-type tests hold it to that, or the two would bounce forever.
  const tabHref =
    attachment.data !== undefined &&
    isAudioOrVideo(attachment.data.content_type)
      ? variantHref(attachment.data.url, "view")
      : null;
  useEffect(() => {
    if (tabHref !== null) window.location.replace(tabHref);
  }, [tabHref]);

  // A file that moved with its card answers from where it lives now, and the
  // address follows it; `replace`, as the old one is no place to come back to.
  // Audio and video skip the hop: their `url` already says where they live.
  const moved =
    attachment.data && tabHref === null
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
    return <FileLoadFailure query={attachment} />;
  }
  // Nothing framed before the answer: the frame would show whatever the
  // address returned, an error's JSON included.
  if (attachment.data === undefined || tabHref !== null || moved !== null) {
    return <PagePending />;
  }
  return <FramedFile slug={slug} attachment={attachment.data} />;
}

/**
 * Where the user content site sends a tab that opened one of a card's files
 * by its name (T-873): the name is found on the card, and this address gives
 * way to the file's shell page above. The site cannot look the name up
 * itself — the tab carries no cookie there — and must not, or a stranger
 * could ask it which names a card holds.
 */
export function AttachmentByNamePage() {
  const { slug, number, name } = useParams({
    from: "/authed/projects/$slug/issues/$number/attachments/$name",
  });
  const issueNumber = Number(number);
  const valid = Number.isInteger(issueNumber) && issueNumber > 0;
  const list = useQuery({
    ...attachmentsQuery(slug, issueNumber),
    enabled: valid,
    // A card that moved is an answer to follow, not a failure to retry.
    retry: (count, error) => {
      if (error instanceof MovedError) return false;
      const status = statusOf(error);
      return (status === undefined || status >= 500) && count < 2;
    },
  });
  const navigate = useNavigate();

  const file = list.data?.find((item) => namesAttachment(name, item.filename));
  const ref = file === undefined ? null : parseAttachmentHref(file.url);
  // The list spells its addresses as it was asked: by the project's id when
  // the site sent the tab here by id.
  const fileSlug = ref?.project.kind === "slug" ? ref.project.slug : slug;
  const fileId = ref?.id;
  const card = list.error instanceof MovedError ? list.error.movedTo : null;
  const cardSlug = card?.slug;
  const cardNumber = card?.number;
  useEffect(() => {
    // `replace` both ways: this address only ever stands in for another.
    if (fileId !== undefined) {
      navigate({
        to: "/projects/$slug/attachments/$id",
        params: { slug: fileSlug, id: String(fileId) },
        replace: true,
      });
    } else if (cardSlug !== undefined && cardNumber !== undefined) {
      navigate({
        to: "/projects/$slug/issues/$number/attachments/$name",
        params: { slug: cardSlug, number: String(cardNumber), name },
        replace: true,
      });
    }
  }, [fileSlug, fileId, cardSlug, cardNumber, name, navigate]);

  const status = statusOf(list.error);
  if (
    !valid ||
    status === 404 ||
    status === 410 ||
    (list.data !== undefined && file === undefined)
  ) {
    return <MissingFile />;
  }
  if (list.data === undefined && list.isError && card === null) {
    return <FileLoadFailure query={list} />;
  }
  return <PagePending />;
}

export function FileLoadFailure({
  query,
}: {
  query: { error: Error | null; isFetching: boolean; refetch: () => unknown };
}) {
  return (
    <div className="p-4 pt-10">
      <LoadFailure
        orientation="vertical"
        icon={FileIcon}
        message="Couldn't load this file"
        detail={query.error?.message}
        onRetry={() => query.refetch()}
        retrying={query.isFetching}
      />
    </div>
  );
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

const CRUMB =
  "todou-attachment-frame-crumb relative whitespace-nowrap touch:hit-area";

function Separator() {
  return (
    <span aria-hidden className="todou-attachment-frame-separator shrink-0">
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
  const version = useQuery(versionQuery);
  const src = variantHref(attachment.url, "view");
  const page = !isPdfType(attachment.content_type);
  const siteName = useSiteName();
  const network = useHtmlNetwork(page ? attachment.url : undefined);
  const open = network?.on ?? false;
  return (
    <>
      {/* Below `md` the path takes the first line whole and the sentence
      and then the commands wrap under it; nothing is hidden at any width, and only
      the card's title and, after it, the file name give up room. The site's
      name and the project's have a most they take (T-1260). */}
      <header className="todou-attachment-frame-bar flex flex-wrap items-center">
        <nav
          aria-label="Breadcrumb"
          className="todou-attachment-frame-path flex min-w-0 flex-1 items-center max-md:basis-full"
        >
          <Link
            to="/"
            activeOptions={NOT_CURRENT}
            className={clsx(
              CRUMB,
              "todou-attachment-frame-brand flex max-w-1/4 shrink-0 items-center",
            )}
          >
            <span aria-hidden>
              <SiteLogo coarse={LOGO_16} />
            </span>
            <span className="min-w-0 truncate">{siteName}</span>
          </Link>
          <Separator />
          <Link
            to="/projects/$slug"
            params={{ slug }}
            activeOptions={NOT_CURRENT}
            className={clsx(CRUMB, "max-w-2/5 shrink-0 truncate")}
          >
            {project.data?.name ?? slug}
          </Link>
          {issueNumber !== null && (
            <>
              <Separator />
              <CardLink
                slug={slug}
                number={issueNumber}
                activeOptions={NOT_CURRENT}
                // The title has the room the file's name leaves it, and never
                // less than the ref: shrinking both, however unevenly, takes a
                // hair off the name, and a hair is an ellipsis.
                className={clsx(CRUMB, "min-w-16 max-w-max flex-1 truncate")}
              >
                {formatRef(prefix, issueNumber)}
                {issue.data && (
                  <>
                    {" "}
                    <IssueTitle item={issue.data} />
                  </>
                )}
              </CardLink>
            </>
          )}
          <Separator />
          <h1
            aria-current="page"
            className="todou-attachment-frame-name min-w-0 truncate whitespace-nowrap"
          >
            {attachment.filename}
          </h1>
        </nav>
        {/* The bar is todou's own, which the page cannot cover. */}
        <p className="todou-attachment-frame-warning flex items-center whitespace-nowrap">
          <TriangleAlertIcon
            aria-hidden
            className="todou-attachment-frame-warning-icon shrink-0"
          />
          The page below isn't part of todou.
        </p>
        <div className="todou-attachment-frame-actions flex items-center">
          {network !== null && (
            <NetworkToggle on={open} onToggle={network.toggle} />
          )}
          <Button asChild variant="ghost" size="xs">
            <a href={attachment.url}>
              <DownloadIcon aria-hidden />
              Download
            </a>
          </Button>
        </div>
      </header>
      <main className="flex min-h-0 flex-1">
        {/* Not before the deployment says whether it has a user content
        site: framed under `allow-scripts` and then sent there, the page
        would run on an opaque origin and be refused every file it loads.
        A frame of its own for each side of Network: one whose `src` changed
        would take the browser's Back for itself. */}
        {page ? (
          !version.isPending &&
          network?.settled !== false && (
            <iframe
              key={open ? "open" : "closed"}
              src={open ? withNetwork(src) : src}
              sandbox={frameSandbox(
                src,
                version.data?.usercontent_origin !== undefined,
              )}
              title={attachment.filename}
              className="todou-attachment-frame block min-h-0 w-full flex-1"
            />
          )
        ) : (
          <PdfFrame src={src} title={attachment.filename} />
        )}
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
        title="This file does not exist, or you do not have access to it"
        action={
          <Button asChild size="sm">
            <Link to="/projects" activeOptions={NOT_CURRENT}>
              All projects
            </Link>
          </Button>
        }
      />
    </div>
  );
}
