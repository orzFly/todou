import { MD_UP, SM_UP } from "@/lib/breakpoints.ts";
import { useWidthQuery } from "@/lib/content-width.tsx";

/**
 * How the spec page's toolbar stands: two rows from md up (`wide`) and on a
 * phone (`phone`), between the two one (`row`).
 */
export type SpecToolbarLayout = "wide" | "row" | "phone";

/** Asked by the page and by its placeholder, which have to agree. */
export function useSpecToolbarLayout(): SpecToolbarLayout {
  const md = useWidthQuery(MD_UP);
  const sm = useWidthQuery(SM_UP);
  if (md) return "wide";
  return sm ? "row" : "phone";
}
