import type { ReactNode } from "react";

/**
 * A page's title, and across from it what the page is there to do: one row, as
 * high with a button as without, so the title stands where it stood on the
 * page before (T-1182).
 */
export function PageHead({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="todou-page-head flex flex-wrap items-center justify-between">
      <h1 className="todou-page-title">{title}</h1>
      {children}
    </div>
  );
}
