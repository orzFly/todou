import { CreateProjectDialog } from "@/components/create-project-dialog.tsx";
import { PlacesSheet } from "@/components/home/places-sheet.tsx";
import { InboxPanel } from "@/components/inbox/inbox-panel.tsx";
import { useLayoutContext } from "@/lib/content-width.tsx";

/**
 * Home (T-904). Where the shell's pane holds the inbox it draws nothing; on
 * a window too narrow for the pane it is the inbox, with the places a sheet
 * away.
 */
export function HomePage() {
  const inPane = useLayoutContext().collection !== null;
  return (
    <>
      {!inPane && <InboxPanel lead={<PlacesSheet />} />}
      <CreateProjectDialog />
    </>
  );
}
