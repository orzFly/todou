import { Sheet, SheetContent, SheetTitle } from "@orz/ui/components/sheet";
import { ToolbarButton } from "@orz/ui/components/toolbar";
import { isPlainClick } from "@orz/ui/lib/link";
import { PanelLeftIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";
import { CreateProjectDialog } from "@/components/create-project-dialog.tsx";
import { HomeSidebar } from "@/components/home/home-sidebar.tsx";
import { InboxPanel } from "@/components/inbox/inbox-panel.tsx";
import { useDockContext } from "@/lib/content-width.tsx";

/**
 * Home (T-904). Beside the dock it draws nothing: the inbox and the places
 * are the dock's, and the column they leave is where a card opens. On a
 * window too narrow for the dock it is the inbox, with the places a sheet
 * away.
 */
export function HomePage() {
  const docked = useDockContext();
  return (
    <>
      {!docked && <InboxPanel lead={<PlacesSheet />} />}
      <CreateProjectDialog />
    </>
  );
}

function PlacesSheet() {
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
            variant="full"
            inboxCurrent
            onNavigate={close}
            className="min-h-0 flex-1 overflow-y-auto px-2 pt-12 pb-4"
          />
        </SheetContent>
      </Sheet>
    </>
  );
}
