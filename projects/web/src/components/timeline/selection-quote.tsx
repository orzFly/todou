import { Button } from "@orz/ui/components/button";
import { SelectionAction } from "@orz/ui/components/selection-action";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { TextQuoteIcon } from "lucide-react";
import {
  type QuoteRegion,
  useQuoteReply,
} from "@/components/timeline/quote-reply.tsx";
import { sourceLines } from "@/lib/quote-markdown.ts";
import { sourceRangeOf } from "@/lib/quote-selection.ts";

/**
 * The floating Quote reply (T-723): select text inside one entry's body and
 * the entry's own Quote reply comes to the selection, without the `…`.
 */
export function SelectionQuote() {
  const { available, quote } = useQuoteReply();
  const pointerFine = useMediaQuery(POINTER_FINE);
  if (!available) return null;
  return (
    <SelectionAction<QuoteRegion>>
      {({ range, value, dismiss }) => {
        // An action's region is its whole row, so a selection that reaches
        // the name beside the sentence is turned away here.
        const body = value.element();
        const lines = body === null ? null : sourceRangeOf(body, range);
        const markdown =
          lines === null ? "" : sourceLines(value.body, lines.start, lines.end);
        if (markdown === "") return null;
        return (
          <Button
            size={pointerFine ? "sm" : "lg"}
            onClick={() => {
              quote(markdown);
              dismiss();
            }}
          >
            <TextQuoteIcon className="size-3.5" />
            Quote reply
          </Button>
        );
      }}
    </SelectionAction>
  );
}
