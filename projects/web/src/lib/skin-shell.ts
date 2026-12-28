import { useSyncExternalStore } from "react";
import { LUNA_SHELL } from "@/skins/luna-desk/shell.ts";

/**
 * What a look asks of the shell's layout (T-1075). Most of a look is its
 * stylesheet, but which panes stand where is worked out here from the
 * window's width (`layout.ts`), so these are numbers a stylesheet cannot give.
 */
export type SkinShell = {
  /** The sidebar's, in pixels. */
  sidebarWidth: number;
  /**
   * The widest a collection standing alone is drawn, padding included
   * (T-962). `Infinity` runs it to the window's edge.
   */
  contentMaxWidth: number;
  /**
   * The widest a page is drawn, padding included, as `todou-page-main--reading`
   * is in the look's stylesheet.
   */
  pageMaxWidth: number;
  /**
   * Whether the sidebar stays beside a card that has the window to itself,
   * where the card still gets the width it needs, and beside its spec, where
   * that still gets the most it takes (T-1186).
   */
  cardKeepsSidebar: boolean;
  /**
   * Whether the window, the sidebar and the collection keep the browser's own
   * scrollbars, for a look that draws those, rather than ones that show when
   * they are used.
   */
  nativeScrollbars: boolean;
  /**
   * Whether the header, where it has the room, stands in step with what is
   * under it (T-1201): the brand on the lines of the sidebar's rows, and the
   * project on the line of the page beside it.
   */
  headerInStep: boolean;
  /**
   * Whether the header's brand stands on a colour of its own, where the
   * instance's logo is put the way its admin chose (T-1203).
   */
  brandOnColor: boolean;
};

export const DEFAULT_SHELL: SkinShell = {
  sidebarWidth: 212,
  // As wide as a card opened on its own (`todou-page-main--reading`).
  contentMaxWidth: 1152,
  pageMaxWidth: 1152,
  // As the design it is drawn to has it (T-1085).
  cardKeepsSidebar: true,
  nativeScrollbars: false,
  headerInStep: true,
  brandOnColor: false,
};

/** By the name of a theme's skin, which orz writes on the root while it shows. */
const SHELLS: ReadonlyMap<string, SkinShell> = new Map([
  ["luna-desk", LUNA_SHELL],
]);

export function shellOf(skin: string | undefined): SkinShell {
  return SHELLS.get(skin ?? "") ?? DEFAULT_SHELL;
}

export function readSkinShell(): SkinShell {
  if (typeof document === "undefined") return DEFAULT_SHELL;
  return shellOf(document.documentElement.dataset.skin);
}

export function subscribeSkinShell(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-skin"],
  });
  return () => observer.disconnect();
}

export function useSkinShell(): SkinShell {
  return useSyncExternalStore(
    subscribeSkinShell,
    readSkinShell,
    () => DEFAULT_SHELL,
  );
}
