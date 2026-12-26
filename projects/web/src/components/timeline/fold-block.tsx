import { Button } from "@orz/ui/components/button";

/**
 * The folded-middle divider (T-30), GitHub-style: sits in the seam between
 * the rendered head and tail, names what is hidden, and expands one chunk
 * per click. A groove, as the lines folded out of a spec's document are
 * (T-1085).
 */
export function FoldBlock({
  remaining,
  loading,
  onLoadMore,
}: {
  remaining: number;
  loading: boolean;
  onLoadMore: () => void;
}) {
  return (
    <div
      className="todou-timeline-fold todou-card-gutter flex items-center justify-center"
      data-testid="fold-block"
    >
      <span className="todou-timeline-fold-count">
        {remaining} remaining item{remaining === 1 ? "" : "s"}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={loading}
        onClick={onLoadMore}
      >
        {loading ? "Loading…" : "Load more"}
      </Button>
    </div>
  );
}
