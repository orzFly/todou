import { type ComponentProps, useState } from "react";
import { MetadataSection } from "../src/components/issue/metadata-section.tsx";

/**
 * The block with a door that works on an empty card too. Since T-891 a card
 * with no entries draws no block, and the way into its dialog is the
 * sidebar's ⋯; tests about the dialog stand this button in for it.
 */
export function MetadataWithOpener(
  props: Omit<
    ComponentProps<typeof MetadataSection>,
    "open" | "onOpenChange" | "opener"
  >,
) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open metadata
      </button>
      <MetadataSection {...props} open={open} onOpenChange={setOpen} />
    </>
  );
}
