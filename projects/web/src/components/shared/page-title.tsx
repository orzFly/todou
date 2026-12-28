import type { ReactNode } from "react";

/**
 * The page's title where a component draws the words in a `<p>` of its own,
 * in which an `h1` cannot stand: a page that is one notice, say.
 */
export function PageTitle({ children }: { children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a <p> closes before an h1.
    <span role="heading" aria-level={1}>
      {children}
    </span>
  );
}
