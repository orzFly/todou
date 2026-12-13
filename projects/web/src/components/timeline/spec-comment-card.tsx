import { cn } from "@orz/ui";
import { Badge } from "@orz/ui/components/badge";
import { formatTimestamp } from "@orz/ui/components/timestamp";
import {
  ToolbarButton,
  ToolbarGroup,
  ToolbarLabel,
} from "@orz/ui/components/toolbar";
import {
  ContentCollapse,
  ContentCollapseBody,
  ContentFrame,
  ContentHeader,
  ContentName,
} from "@orz/ui-content/attachment";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { formatAnchorRange, type SpecCommentComponent } from "@todou/shared";
import { CheckIcon, FileTextIcon, UnfoldVerticalIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/api/queries.ts";
import { specFilesQuery } from "@/api/spec.ts";
import { SPEC_ROUTE, useCardSearch } from "@/components/shared/card-link.tsx";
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
  // Context (T-23): widen the quote by a few lines either side, anchored
  // range highlighted.
  const [expanded, setExpanded] = useState(false);
  const [contextLines, setContextLines] = useState<number | null>(null);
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
  const router = useRouter();
  const returnState = useReturnLinkState();
  const cardSearch = useCardSearch();
  const doc = {
    to: SPEC_ROUTE,
    params: { slug, number: String(issueNumber) },
    search: { file: anchor.path, v: anchor.version },
  } as const;
  // `from` only on the click, never in the `href` (T-963), as `SpecLink`.
  const docHref = router.buildLocation(doc).href;

  // Null lines = file-level comment (T-61): no quote and no line context.
  const lineStart = anchor.line_start;
  const lineEnd = anchor.line_end;
  const hasLines = lineStart !== null && lineEnd !== null;

  return (
    <ContentFrame className="mb-2">
      <ContentCollapse
        collapse="measure"
        lines={
          expanded && contextLines !== null
            ? contextLines
            : anchor.quote.split("\n").length
        }
      >
        <ContentHeader
          icon={<FileTextIcon />}
          name={
            <ContentName
              href={docHref}
              onOpen={() =>
                void router.navigate({
                  ...doc,
                  search: { ...doc.search, ...cardSearch(slug) },
                  state: returnState,
                })
              }
            >
              {anchor.path}
            </ContentName>
          }
          meta={
            <>
              {formatAnchorRange(anchor)} · v{anchor.version}
              {resolvedAt !== null && (
                <Badge
                  intent="success"
                  className="ms-1.5 align-middle"
                  title={formatTimestamp(resolvedAt)}
                >
                  resolved
                </Badge>
              )}
            </>
          }
        >
          {hasLines && (
            // A group of one so the toggle draws held down while the context
            // shows: a lone aria-pressed button looks the same either way.
            <ToolbarGroup
              selection="multiple"
              value={expanded ? ["context"] : []}
              onValueChange={(value) => setExpanded(value.includes("context"))}
              active={false}
              priority={1}
            >
              <ToolbarButton value="context">
                <UnfoldVerticalIcon />
                <ToolbarLabel>Context</ToolbarLabel>
              </ToolbarButton>
            </ToolbarGroup>
          )}
          {resolvedAt === null && canResolve && (
            <ToolbarButton
              priority={2}
              disabled={resolve.isPending}
              onClick={() => resolve.mutate(target)}
            >
              <CheckIcon />
              <ToolbarLabel>Resolve</ToolbarLabel>
            </ToolbarButton>
          )}
        </ContentHeader>
        {hasLines && (
          <ContentCollapseBody>
            {expanded ? (
              <ExpandedContext
                slug={slug}
                issueNumber={issueNumber}
                version={anchor.version}
                path={anchor.path}
                lineStart={lineStart}
                lineEnd={lineEnd}
                quote={anchor.quote}
                onLines={setContextLines}
              />
            ) : (
              <AnchorQuote quote={anchor.quote} />
            )}
          </ContentCollapseBody>
        )}
      </ContentCollapse>
    </ContentFrame>
  );
}

function AnchorQuote({ quote }: { quote: string }) {
  return (
    <pre className="bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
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
  onLines,
}: {
  slug: string;
  issueNumber: number;
  version: number;
  path: string;
  lineStart: number;
  lineEnd: number;
  quote: string;
  /** How many lines show once the file is in, or null while the quote does. */
  onLines: (lines: number | null) => void;
}) {
  const context = useQuery(specFilesQuery(slug, issueNumber, version));
  // The file vanished from that version snapshot (should not happen —
  // anchors are validated) — fall back to the stored quote.
  const fileBody = context.data?.files.find((f) => f.path === path)?.body;
  const lines = fileBody?.split("\n");
  const from = Math.max(1, lineStart - CONTEXT_LINES);
  const to = lines ? Math.min(lines.length, lineEnd + CONTEXT_LINES) : 0;
  const shown = lines ? to - from + 1 : null;
  useEffect(() => onLines(shown), [onLines, shown]);
  if (!lines) return <AnchorQuote quote={quote} />;
  return (
    <div className="bg-background px-3 py-2 font-mono text-xs">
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
