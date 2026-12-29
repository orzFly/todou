import { Button } from "@orz/ui/components/button";
import { SelectionAction } from "@orz/ui/components/selection-action";
import { TextQuoteIcon } from "lucide-react";
import {
  type QuoteRegion,
  useQuoteReply,
} from "@/components/timeline/quote-reply.tsx";
import { quotedMarkdown } from "@/lib/quote-cut.ts";
import { holds, spanBetween } from "@/lib/quote-selection.ts";

/**
 * The floating Quote reply (T-723): select text inside one entry's body and
 * the entry's own Quote reply comes to the selection, without the `…`, and
 * quotes what is selected (T-1299).
 */
export function SelectionQuote() {
  const { available, quote } = useQuoteReply();
  if (!available) return null;
  return (
    <SelectionAction<QuoteRegion>>
      {({ start, end, value, dismiss }) => {
        // An action's region is its whole row, so a selection that reaches
        // the name beside the sentence is turned away here.
        const body = value.element();
        if (body === null || !holds(body, start.node) || !holds(body, end.node))
          return null;
        return (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              // Worked out on the press alone: this is drawn again at every
              // frame of a scroll.
              const span = spanBetween(body, value.body, { start, end });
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
