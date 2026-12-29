import { Button } from "@orz/ui/components/button";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import type { ReactNode } from "react";

/**
 * What `SelectionAction` brings to selected text. The box that floats there is
 * the block already: a button with a ground of its own is a second one in it
 * (T-1277).
 */
export function SelectionButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  const pointerFine = useMediaQuery(POINTER_FINE);
  return (
    <Button
      variant="ghost"
      size={pointerFine ? "sm" : "lg"}
      className="todou-selection-button"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
