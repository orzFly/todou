import { Button } from "@orz/ui/components/button";
import { Card, CardContent, CardHeader } from "@orz/ui/components/card";
import { formatAnchorRange } from "@todou/shared";
import { clsx } from "clsx";
import { FileTextIcon, XIcon } from "lucide-react";
import { type RefObject, useState } from "react";
import { MarkdownEditor } from "@/components/shared/markdown-editor.tsx";
import { useRefCompletion } from "@/lib/editor/ref-completion.ts";
import { focusBack } from "@/lib/focus-keeper.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";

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
    // Over the page's own bars while it suggests something, as a card's
    // comment box is (T-1252).
    <div
      ref={hostRef}
      data-testid="spec-composer"
      {...focusBack("spec-comment")}
      data-vv-follow=""
      data-makes-room="upright"
      // Over a phone's keyboard, as a card's comment box is: it was behind it
      // wherever Safari had not scrolled the page for it (T-1236).
      style={{ bottom: "var(--orz-vv-bottom, 0px)" }}
      className="todou-spec-composer sticky z-20 has-[.cm-tooltip-autocomplete]:z-45"
    >
      <Card className="todou-spec-composer-card">
        <CardHeader
          className={clsx(
            "todou-spec-composer-anchor flex-nowrap",
            // A phone held sideways has room for one line over the box: what
            // the comment is on, rather than where it is (T-1294).
            shown.length > 0 && "in-data-[low-window]:hidden",
          )}
        >
          <FileTextIcon className="todou-spec-composer-icon shrink-0" />
          <span className="todou-code truncate">{staging.path}</span>
          <span className="shrink-0">
            {lines} · v{staging.version}
          </span>
          <span className="ml-auto" />
          <Button
            size="icon-sm"
            variant="ghost"
            className="todou-spec-composer-close touch:size-field-touch"
            aria-label="cancel comment"
            onClick={onCancel}
          >
            <XIcon />
          </Button>
        </CardHeader>
        {shown.length > 0 && (
          <div className="todou-spec-composer-quote whitespace-pre-wrap in-data-[low-window]:truncate">
            {shown.join("\n")}
            {hidden > 0 && (
              <div className="todou-spec-composer-quote-more in-data-[low-window]:hidden">
                … +{hidden} more line{hidden === 1 ? "" : "s"}
              </div>
            )}
          </div>
        )}
        <CardContent className="todou-spec-composer-body in-data-[low-window=line]:flex in-data-[low-window=line]:items-center">
          <MarkdownEditor
            autoFocus
            ariaLabel="Spec comment"
            className="todou-spec-composer-input min-w-0 in-data-[low-window=line]:flex-1"
            initialValue={body}
            ownerManagedDirty={ownedBody !== undefined}
            onChange={(value) => {
              setLocalBody(value);
              onBodyChange?.(value);
            }}
            placeholder={
              fileLevel
                ? "Comment on this file (markdown)… kept as a draft until you finish the review"
                : "Comment (markdown)… kept as a draft until you finish the review"
            }
            onCancel={onCancel}
            extensions={refCompletion}
            onSubmit={(value) => {
              if (value.trim() !== "") onStage(value);
            }}
          />
          <div className="todou-spec-composer-actions flex items-center">
            <span className="todou-note todou-note--size-xs in-data-[low-window=line]:hidden">
              ⌘↵ to {editing ? "update" : "save"} · esc to cancel
            </span>
            <span className="ml-auto" />
            <Button variant="ghost" size="sm" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={body.trim() === ""}
              onClick={() => {
                if (!wordUnfinished()) onStage(body);
              }}
            >
              {editing ? "Update draft" : "Save draft"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
