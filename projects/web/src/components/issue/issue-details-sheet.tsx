import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@orz/ui/components/sheet";
import type { ReactNode } from "react";

/**
 * The card's details below `lg`, where there is no column beside the
 * timeline for them (T-800): the whole sidebar, in the same order, drawn
 * from the bottom edge. Pickers and menus opened inside it stack above it.
 *
 * Its state is the page's and not the URL's: Back does not close it, as it
 * does not close the attachment viewer either (T-807).
 */
export function IssueDetailsSheet({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[85dvh]">
        <SheetHeader>
          <SheetTitle>Details</SheetTitle>
        </SheetHeader>
        {/* Room above the first row's focus ring, which the body's own
            scrolling would clip; orz gives the sides theirs. */}
        <SheetBody className="pt-1">{children}</SheetBody>
      </SheetContent>
    </Sheet>
  );
}
