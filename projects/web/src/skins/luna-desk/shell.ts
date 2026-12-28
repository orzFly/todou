import type { SkinShell } from "@/lib/skin-shell.ts";

/**
 * The task pane is the left side of the frame round every page, a card's too,
 * and a list is a window's worth of rows, not a column of them. A face stands
 * in the bar over what it wrote, never beside it.
 */
export const LUNA_SHELL: SkinShell = {
  sidebarWidth: 204,
  contentMaxWidth: Number.POSITIVE_INFINITY,
  cardKeepsSidebar: true,
  nativeScrollbars: true,
  cardGutter: false,
};
