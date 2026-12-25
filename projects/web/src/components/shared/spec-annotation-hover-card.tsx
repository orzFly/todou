import { Frame } from "@orz/ui/components/frame";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@orz/ui/components/hover-card";
import {
  formatAnchorRange,
  isHidden,
  type SpecCommentItem,
} from "@todou/shared";
import { clsx } from "clsx";
import { FileTextIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  COMMENT_HEADER_ROW,
  COMMENT_SURFACE,
  CommentHeaderIdentity,
  CommentHeaderLine,
  CommentHeaderMeta,
} from "@/components/shared/comment-header-meta.tsx";
import {
  CLOSE_DELAY_MS,
  HoverDepth,
  OPEN_DELAY_MS,
  useCanHoverPreview,
} from "@/components/shared/hover-preview.ts";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { useCommentImages } from "@/lib/external-content.ts";

/**
 * A spec annotation, previewed off the row that names it (T-406). What a
 * reader wants here is not a comment body on its own but the anchored source
 * beside what the reviewer said about it, so this is its own card rather
 * than CommentHoverCard fed different data.
 *
 * The depth guard lives here because the row that mounts this is built by a
 * plain function, which cannot ask.
 */
export function SpecAnnotationHoverCard({
  slug,
  issueNumber,
  annotation,
  children,
}: {
  slug: string;
  issueNumber: number;
  annotation: SpecCommentItem;
  /** The link the reader hovers. */
  children: ReactNode;
}) {
  const canHover = useCanHoverPreview();
  const images = useCommentImages(slug, issueNumber, {
    id: annotation.comment_id,
    external_images: annotation.external_images,
  });
  if (!canHover) return <>{children}</>;

  const anchor = annotation.anchor;
  return (
    <HoverCard openDelay={OPEN_DELAY_MS} closeDelay={CLOSE_DELAY_MS}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent className={COMMENT_SURFACE}>
        <HoverDepth.Provider value={1}>
          <div
            className={clsx(
              "todou-hover-card-head todou-hover-card-head--kind-comment mb-2 flex flex-wrap items-baseline",
              COMMENT_HEADER_ROW,
            )}
          >
            <CommentHeaderLine>
              <CommentHeaderIdentity>
                <UserChip user={annotation.author} />
              </CommentHeaderIdentity>
              <CommentHeaderMeta
                className="todou-comment-meta--at-end"
                slug={slug}
                issueNumber={issueNumber}
                commentId={annotation.comment_id}
                createdAt={annotation.created_at}
              />
            </CommentHeaderLine>
          </div>
          <div className="todou-annotation-card-anchor mb-2 flex items-center">
            <FileTextIcon className="todou-annotation-card-icon shrink-0" />
            <span className="todou-annotation-card-path truncate">
              {anchor.path}
            </span>
            <span className="shrink-0">
              {formatAnchorRange(anchor)} · v{anchor.version}
            </span>
          </div>
          {anchor.quote !== "" && (
            <Frame inset asChild>
              <pre className="todou-annotation-card-quote mb-2 max-h-32 overflow-auto whitespace-pre-wrap">
                {anchor.quote}
              </pre>
            </Frame>
          )}
          {isHidden(annotation) ? (
            <p className="todou-hover-card-note">This comment is hidden.</p>
          ) : (
            // No `issueNumber`, as CommentHoverCard does: rich attachment
            // references would fetch the issue's attachment list, and a
            // preview a pointer sets off in passing must spend no request.
            <div className="max-h-64 overflow-y-auto overscroll-contain">
              <MarkdownView source={images} slug={slug}>
                {annotation.body}
              </MarkdownView>
            </div>
          )}
        </HoverDepth.Provider>
      </HoverCardContent>
    </HoverCard>
  );
}
