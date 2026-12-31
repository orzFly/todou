import { Button } from "@orz/ui/components/button";
import {
  SelectionAction,
  type TextSelection,
} from "@orz/ui/components/selection-action";
import { TextQuoteIcon } from "lucide-react";
import {
  type QuoteRegion,
  useQuoteReply,
} from "@/components/timeline/quote-reply.tsx";
import { quotedMarkdown, type SourceSpan } from "@/lib/quote-cut.ts";
import { isAllIn, spanBetween } from "@/lib/quote-selection.ts";

/** By the start of each selection, which is the same object while it stands. */
const spans = new WeakMap<object, SourceSpan | null>();

/**
 * Which part of the entry is selected, worked out once, as soon as it is. A
 * code block may be drawn anew before the press, and an end that was in it is
 * nowhere then; and a selection is drawn again at every frame of a scroll.
 */
function spanOf({ start, end, value, region }: TextSelection<QuoteRegion>) {
  let span = spans.get(start);
  if (span === undefined) {
    const body = value.element();
    // An action's region is its whole row, so a selection that reaches the
    // name beside the sentence is turned away here.
    span =
      body !== null && isAllIn(body, region, { start, end })
        ? spanBetween(body, value.body, { start, end })
        : null;
    spans.set(start, span);
  }
  return span;
}

/**
 * The floating Quote reply (T-723): select text inside one entry's body and
 * the entry's own Quote reply comes to the selection, without the `…`, and
 * quotes what is selected (T-1299).
 */
export function SelectionQuote() {
  const { available, quote } = useQuoteReply();
  return (
    <SelectionAction<QuoteRegion>>
      {(selection) => {
        // There all the same: it is what has three clicks take a paragraph
        // whole (T-1313).
        if (!available) return null;
        const { value, dismiss } = selection;
        const span = spanOf(selection);
        if (span === null) return null;
        return (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              // First: it drops the selection, which is the comment box's
              // caret by the time the quote is in it.
              dismiss();
              quote(quotedMarkdown(value.body, span));
            }}
          >
            <TextQuoteIcon />
            Quote reply
          </Button>
        );
      }}
    </SelectionAction>
  );
}
