import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@orz/ui/components/hover-card";
import type { BlockRef } from "@todou/shared";
import type { ReactNode } from "react";
import {
  CLOSE_DELAY_MS,
  HoverDepth,
  OPEN_DELAY_MS,
  useCanHoverPreview,
} from "@/components/shared/hover-preview.ts";
import { IssueLink } from "@/components/shared/issue-link.tsx";
import { TrashedBlocker } from "@/components/shared/trashed-blocker.tsx";

/**
 * The badge and this list receive the same edges, the ones still holding
 * (T-423). `direction` says which end of them this card stands on (T-886):
 * the list names the card at the other end either way.
 */
export function BlockedHoverCard({
  slug,
  refs,
  direction = "blocked_by",
  children,
}: {
  slug: string;
  refs: BlockRef[];
  direction?: "blocked_by" | "blocks";
  children: ReactNode;
}) {
  const canHover = useCanHoverPreview();
  if (!canHover) return <>{children}</>;

  return (
    <HoverCard openDelay={OPEN_DELAY_MS} closeDelay={CLOSE_DELAY_MS}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        // Board cards are draggable. Portal events still bubble through the
        // React tree; selecting a preview's text must not drag its owner.
        onPointerDown={(event) => event.stopPropagation()}
      >
        <HoverDepth.Provider value={1}>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            {direction === "blocked_by" ? "Blocked by" : "Blocks"}
          </p>
          {/* Mount links only on open: their existing batcher/cache supplies
              titles without a request behind every badge on the page. */}
          <ul className="max-h-64 space-y-1 overflow-y-auto overscroll-contain text-sm wrap-anywhere">
            {refs.map((ref) => {
              // `blocker_deleted` is about the blocker, which on `blocks` is
              // this card: its own trash state is not news about the far end.
              const trashed = direction === "blocked_by" && ref.blocker_deleted;
              return (
                // Hang wrapped titles past the status glyph, as the sidebar does.
                <li key={ref.edge_id} className="pl-4 -indent-4">
                  {ref.hidden || ref.project === null || ref.number === null ? (
                    <span className="text-muted-foreground italic">
                      a card you cannot see
                    </span>
                  ) : trashed ? (
                    <TrashedBlocker
                      slug={ref.project}
                      number={ref.number}
                      spelling={ref.ref}
                      pageSlug={slug}
                    />
                  ) : (
                    <IssueLink
                      slug={ref.project}
                      number={ref.number}
                      pageSlug={slug}
                    />
                  )}
                  {trashed && (
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      (in the trash)
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </HoverDepth.Provider>
      </HoverCardContent>
    </HoverCard>
  );
}
