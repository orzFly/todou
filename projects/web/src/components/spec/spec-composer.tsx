import { Button } from "@orz/ui/components/button";
import { Card, CardContent, CardHeader } from "@orz/ui/components/card";
import { formatAnchorRange } from "@todou/shared";
import { FileTextIcon, XIcon } from "lucide-react";
import { type RefObject, useState } from "react";
import { MarkdownEditor } from "@/components/shared/markdown-editor.tsx";
import { useRefCompletion } from "@/lib/editor/ref-completion.ts";

/** Longest quote preview before the rest folds into a "+N lines" note. */
const QUOTE_PREVIEW_LINES = 4;

export type ComposerStaging = {
  path: string;
  version: number;
  /** Null = file-level comment (T-61). */
  lineStart: number | null;
  lineEnd: number | null;
  /** Null = the whole lines, as every pre-T-142 anchor means. */
  colStart: number | null;
  colEnd: number | null;
  quote: string;
};

/**
 * Comment-composer-style bottom strip for staging a spec comment (T-61) —
 * a sticky in-flow panel like the issue page's composer, never a modal:
 * the document stays visible and scrollable while writing. Key it by the
 * composer session so re-aiming the anchor keeps the body (T-159).
 */
export function SpecComposer({
  slug,
  issueNumber,
  staging,
  initialBody,
  body: ownedBody,
  editing = false,
  hostRef,
  onCancel,
  onBodyChange,
  onStage,
}: {
  slug: string;
  /** The card the spec belongs to. */
  issueNumber: number;
  staging: ComposerStaging;
  /** Body to open with — the draft being edited (T-159). Read at mount. */
  initialBody?: string;
  /** Stable owner value; omitted only by standalone legacy consumers/tests. */
  body?: string;
  /** Rewriting a staged draft rather than staging a new one. */
  editing?: boolean;
  /** The sticky strip, for the page's scroll insets (T-299). */
  hostRef?: RefObject<HTMLDivElement | null>;
  onCancel: () => void;
  onBodyChange?: (body: string) => void;
  onStage: (body: string) => void;
}) {
  const [localBody, setLocalBody] = useState(initialBody ?? "");
  const body = ownedBody ?? localBody;
  const refCompletion = useRefCompletion(slug, issueNumber);
  const fileLevel = staging.lineStart === null;
  const lines = fileLevel
    ? "file comment"
    : formatAnchorRange({
        line_start: staging.lineStart,
        line_end: staging.lineEnd,
        col_start: staging.colStart,
        col_end: staging.colEnd,
      });
  const quoteLines = staging.quote === "" ? [] : staging.quote.split("\n");
  const shown = quoteLines.slice(0, QUOTE_PREVIEW_LINES);
  const hidden = quoteLines.length - shown.length;

  return (
    // z-20 like the compare stack's sticky file headers: the page renders
    // the composer after the stack, so it paints over a header scrolling by.
    // It stands on the window frame's foot, not the window's (T-974).
    <div
      ref={hostRef}
      data-testid="spec-composer"
      className="sticky bottom-(--viewport-gap) z-20 bg-background pt-2 pb-3"
    >
      {/* A reply box on the page's ground is a card (orz's Surfaces, T-883);
          the shadow is its own, as it floats over the stack scrolling by. */}
      <Card className="gap-0 py-0 shadow-overlay">
        <CardHeader className="flex-nowrap gap-2 py-1.5 text-xs text-muted-foreground">
          <FileTextIcon className="size-3.5 shrink-0" />
          <span className="truncate font-mono">{staging.path}</span>
          <span className="shrink-0">
            {lines} · v{staging.version}
          </span>
          <span className="ml-auto" />
          <Button
            size="icon-sm"
            variant="ghost"
            className="size-6"
            aria-label="cancel comment"
            onClick={onCancel}
          >
            <XIcon />
          </Button>
        </CardHeader>
        {shown.length > 0 && (
          <div className="border-b border-l-2 border-l-primary bg-muted/30 px-3 py-1.5 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
            {shown.join("\n")}
            {hidden > 0 && (
              <div className="pt-0.5 text-[11px] italic">
                … +{hidden} more line{hidden === 1 ? "" : "s"}
              </div>
            )}
          </div>
        )}
        <CardContent className="space-y-2 p-2">
          <MarkdownEditor
            autoFocus
            ariaLabel="Spec comment"
            className="min-h-16"
            initialValue={body}
            ownerManagedDirty={ownedBody !== undefined}
            onChange={(value) => {
              setLocalBody(value);
              onBodyChange?.(value);
            }}
            placeholder={
              fileLevel
                ? "Comment on this file (markdown)… staged locally until you finish the review"
                : "Comment (markdown)… staged locally until you finish the review"
            }
            onCancel={onCancel}
            extensions={refCompletion}
            onSubmit={(value) => {
              if (value.trim() !== "") onStage(value);
            }}
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              ⌘↵ to {editing ? "update" : "stage"} · esc to cancel
            </span>
            <span className="ml-auto" />
            <Button variant="ghost" size="sm" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={body.trim() === ""}
              onClick={() => onStage(body)}
            >
              {editing ? "Update draft" : "Stage comment"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
