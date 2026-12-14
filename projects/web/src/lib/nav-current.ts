import { useMatchRoute } from "@tanstack/react-router";

export type NavCurrent = "page" | "location" | false;

export interface NavPlace {
  to: string;
  params?: Record<string, string>;
  /** Current only on its own address, never on the pages beneath it. */
  exact: boolean;
}

/**
 * Which of a nav's places the reader is in: `"page"` on the place's own
 * address, `"location"` on a page beneath it, `false` elsewhere. The project
 * tabs and the settings categories both ask this one question.
 *
 * Computed here rather than read off `Link`'s own matching, because `Link`
 * sets `aria-current="page"` on every fuzzy match and merges it last, over
 * whatever the caller passed. Callers' links therefore match exactly
 * (`activeOptions={{ exact: true, includeSearch: false }}`), which agrees
 * with `"page"` here and leaves `"location"` standing on the pages below.
 * Search params never count: a filtered list is still the list (T-79).
 */
export function useNavCurrent(): (place: NavPlace) => NavCurrent {
  const matchRoute = useMatchRoute();
  return ({ to, params, exact }) => {
    const match = (fuzzy: boolean) =>
      matchRoute({ to, params, fuzzy, includeSearch: false } as Parameters<
        typeof matchRoute
      >[0]) !== false;
    if (match(false)) return "page";
    if (!exact && match(true)) return "location";
    return false;
  };
}

/**
 * `activeOptions` for a link that leads off the page it sits on: a way back,
 * a ✕, a breadcrumb. By default the router counts every address above this
 * one as the current page, so a card's way back to its list (`/projects/a`
 * above `/projects/a/issues/1`) is announced as the page the reader is on,
 * and a ghost button tints it as one (T-980). `Link` writes that
 * `aria-current` after the caller's props, so the matching rule is the only
 * place it can be switched off.
 */
export const NOT_CURRENT = { exact: true, includeSearch: false } as const;
