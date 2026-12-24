import { Button } from "@orz/ui/components/button";
import { Separator } from "@orz/ui/components/separator";

/**
 * The folded-middle divider (T-30), GitHub-style: sits in the seam between
 * the rendered head and tail, names what is hidden, and expands one chunk
 * per click.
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
    <div className="todou-timeline-fold flex flex-col" data-testid="fold-block">
      <Separator />
      <div className="todou-timeline-fold-body flex flex-col items-center">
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
      <Separator />
    </div>
  );
}
