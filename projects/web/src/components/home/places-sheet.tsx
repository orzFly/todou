import { Sheet, SheetContent, SheetTitle } from "@orz/ui/components/sheet";
import { ToolbarButton } from "@orz/ui/components/toolbar";
import { isPlainClick } from "@orz/ui/lib/link";
import { PanelLeftIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";
import { HomeSidebar } from "@/components/home/home-sidebar.tsx";

/**
 * The sidebar a sheet away, first on a collection's bar where the sidebar is
 * not on screen: home on a narrow window (T-904), and the inbox or a list
 * once a card beside it has taken the sidebar's room (T-936).
 */
export function PlacesSheet() {
  const [open, setOpen] = useState(false);
  // A modified click opens a tab behind the sheet; the reader is still
  // choosing here, so it stays.
  const close = (event: MouseEvent<HTMLAnchorElement>) => {
    if (isPlainClick(event)) setOpen(false);
  };
  return (
    <>
      {/* Pinned: it is the only way to the places on this screen. No
      `aria-haspopup`, which the bar would read as a surface of its own. */}
      <ToolbarButton
        priority="pin"
        aria-label="Projects"
        onClick={() => setOpen(true)}
      >
        <PanelLeftIcon />
      </ToolbarButton>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" aria-describedby={undefined}>
          <SheetTitle className="sr-only">Projects</SheetTitle>
          <HomeSidebar
            onNavigate={close}
            className="todou-home-sidebar-places todou-home-sidebar-places--host-sheet min-h-0 flex-1 overflow-y-auto"
          />
        </SheetContent>
      </Sheet>
    </>
  );
}
