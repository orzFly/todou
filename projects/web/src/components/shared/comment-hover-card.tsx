import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@orz/ui/components/hover-card";
import { isHidden, type TimelineComment } from "@todou/shared";
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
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
} from "@/components/shared/hover-preview.ts";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { useCommentImages } from "@/lib/external-content.ts";

export function CommentHoverCard({
  slug,
  issueNumber,
  comment,
  children,
}: {
  slug: string;
  issueNumber: number;
  comment: TimelineComment;
  /** The link the reader hovers. */
  children: ReactNode;
}) {
  const images = useCommentImages(slug, issueNumber, comment);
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
                <UserChip user={comment.author} />
                <AgentContextBadge
                  context={comment.agent_context}
                  className="self-center"
                />
              </CommentHeaderIdentity>
              <CommentHeaderMeta
                className="todou-comment-meta--at-end"
                slug={slug}
                issueNumber={issueNumber}
                commentId={comment.id}
                createdAt={comment.created_at}
              />
            </CommentHeaderLine>
          </div>
          {isHidden(comment) ? (
            <p className="todou-hover-card-note">This comment is hidden.</p>
          ) : (
            // No `issueNumber`: rich attachment references would fetch the
            // issue's attachment list, and a preview that costs a request is
            // one a reader can set off by sweeping the pointer across a
            // paragraph. Images keep rendering — a download URL serves the
            // bytes either way.
            <div className="max-h-64 overflow-y-auto overscroll-contain">
              <MarkdownView source={images} slug={slug}>
                {comment.body}
              </MarkdownView>
            </div>
          )}
        </HoverDepth.Provider>
      </HoverCardContent>
    </HoverCard>
  );
}
