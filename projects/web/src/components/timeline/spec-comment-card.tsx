import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { formatTimestamp } from "@orz/ui/components/timestamp";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { formatAnchorRange, type SpecCommentComponent } from "@todou/shared";
import { CheckIcon, FileTextIcon } from "lucide-react";
import { useState } from "react";
import { api } from "@/api/queries.ts";
import { specFilesQuery } from "@/api/spec.ts";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import type { Target } from "@/components/timeline/comment-item.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";

const CONTEXT_LINES = 8;

/**
 * Anchor header of a spec comment in the timeline: file, lines, version,
 * the quoted source, and the resolution affordance. Renders ABOVE the
 * comment body (the anchor is the context the body talks about — GitHub
 * review-comment layout), unlike the questions card that follows it.
 */
export function SpecCommentAnchorCard({
  slug,
  issueNumber,
  commentId,
  component,
  resolvedAt,
  canResolve,
}: {
  slug: string;
  issueNumber: number;
  commentId: number;
  component: SpecCommentComponent;
  resolvedAt: string | null;
  canResolve: boolean;
}) {
  const anchor = component.anchor;
  // Click-to-expand context (T-23): widen the quote by a few lines either
  // side, anchored range highlighted.
  const [expanded, setExpanded] = useState(false);
  const target: Target = { slug, issueNumber, commentId };
  const queryClient = useQueryClient();
  const resolve = useMutation({
    mutationFn: (vars: Target) =>
      api.resolveSpecComments(vars.slug, vars.issueNumber, [vars.commentId]),
    onSuccess: (_result, vars) => {
      for (const key of [
        ["timeline", vars.slug, vars.issueNumber],
        ["spec", vars.slug, vars.issueNumber],
        ["issue", vars.slug, vars.issueNumber],
        ["issues", vars.slug],
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
    onError: (error) => toastFailure("Couldn't resolve the comment", error),
  });
  const returnState = useReturnLinkState();

  // Null lines = file-level comment (T-61): no quote and no line context.
  const fileLevel = anchor.line_start === null || anchor.line_end === null;
  const lines = formatAnchorRange(anchor);

  return (
    <div className="mb-2 overflow-hidden rounded-md border">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
        <FileTextIcon className="size-3.5 shrink-0" />
        <span className="truncate font-mono">{anchor.path}</span>
        <span className="shrink-0">
          {lines} · v{anchor.version}
        </span>
        {resolvedAt !== null && (
          <span
            className="shrink-0 rounded-full border px-1.5 border-success/40 bg-success/10 text-[color-mix(in_oklab,var(--success),var(--foreground)_65%)]"
            title={formatTimestamp(resolvedAt)}
          >
            resolved
          </span>
        )}
        <span className="ml-auto" />
        {resolvedAt === null && canResolve && (
          <Button
            size="sm"
            variant="ghost"
            className="h-5 px-1.5 text-xs"
            disabled={resolve.isPending}
            onClick={() => resolve.mutate(target)}
          >
            <CheckIcon className="size-3" />
            Resolve
          </Button>
        )}
        <Link
          to="/projects/$slug/issues/$number/spec"
          params={{ slug, number: String(issueNumber) }}
          search={{ file: anchor.path, v: anchor.version }}
          state={returnState}
          className="shrink-0 hover:underline"
        >
          view in doc →
        </Link>
      </div>
      {!fileLevel && anchor.line_start !== null && anchor.line_end !== null && (
        <button
          type="button"
          className="block w-full cursor-pointer text-left"
          title={expanded ? "collapse context" : "expand surrounding context"}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <ExpandedContext
              slug={slug}
              issueNumber={issueNumber}
              version={anchor.version}
              path={anchor.path}
              lineStart={anchor.line_start}
              lineEnd={anchor.line_end}
              quote={anchor.quote}
            />
          ) : (
            <AnchorQuote quote={anchor.quote} />
          )}
        </button>
      )}
    </div>
  );
}

function AnchorQuote({ quote }: { quote: string }) {
  return (
    <pre className="max-h-40 overflow-auto bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
      {quote}
    </pre>
  );
}

// The query lives here, mounted only once expanded, rather than disabled in
// the card (T-602): a disabled observer still re-renders on every state
// change of a query someone else fetches, and every card on a review shares
// the version's query with the spec sidebar — 31 cards rendered three times
// each on load.
function ExpandedContext({
  slug,
  issueNumber,
  version,
  path,
  lineStart,
  lineEnd,
  quote,
}: {
  slug: string;
  issueNumber: number;
  version: number;
  path: string;
  lineStart: number;
  lineEnd: number;
  quote: string;
}) {
  const context = useQuery(specFilesQuery(slug, issueNumber, version));
  if (!context.data) return <AnchorQuote quote={quote} />;
  const fileBody = context.data.files.find((f) => f.path === path)?.body;
  if (fileBody === undefined) {
    // The file vanished from that version snapshot (should not happen —
    // anchors are validated) — fall back to the stored quote.
    return (
      <pre className="bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
        {quote}
      </pre>
    );
  }
  const lines = fileBody.split("\n");
  const from = Math.max(1, lineStart - CONTEXT_LINES);
  const to = Math.min(lines.length, lineEnd + CONTEXT_LINES);
  return (
    <div className="max-h-96 overflow-auto bg-background px-3 py-2 font-mono text-xs">
      {lines.slice(from - 1, to).map((line, i) => {
        const number = from + i;
        const anchored = number >= lineStart && number <= lineEnd;
        return (
          <div
            key={number}
            className={cn(
              "flex whitespace-pre-wrap",
              anchored
                ? "bg-warning/10 text-foreground"
                : "text-muted-foreground",
            )}
          >
            <span className="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
              {number}
            </span>
            <span className="min-w-0 flex-1">{line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}
