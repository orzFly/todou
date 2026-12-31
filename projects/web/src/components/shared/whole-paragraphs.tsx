import {
  SelectionAction,
  SelectionActionProvider,
  useSelectionRegion,
} from "@orz/ui/components/selection-action";
import type { ComponentProps, ReactNode } from "react";

/**
 * Around text that is there to be read and nothing more. Chromium and WebKit
 * end three clicks at a file or a person in the paragraph; orz takes it whole,
 * but only in the regions of a `SelectionAction` (T-1313), so this has one
 * that never comes up.
 *
 * One for a list, not one for each entry: each hears every change of the
 * selection there is. It has regions of its own, so a card moved to a window
 * of its own (T-530) does not take the page's `SelectionAction` along, which
 * goes by the window its first region is in.
 */
export function WholeParagraphs({ children }: { children: ReactNode }) {
  return (
    <SelectionActionProvider>
      {children}
      <SelectionAction>{() => null}</SelectionAction>
    </SelectionActionProvider>
  );
}

/** The ref of a block of text in `WholeParagraphs`. */
export function useWholeParagraphs() {
  return useSelectionRegion(null);
}

function Region(props: ComponentProps<"div">) {
  return <div {...props} ref={useWholeParagraphs()} />;
}

/** `WholeParagraphs` around one block, and the block. */
export function WholeParagraphsBlock(props: ComponentProps<"div">) {
  return (
    <WholeParagraphs>
      <Region {...props} />
    </WholeParagraphs>
  );
}
