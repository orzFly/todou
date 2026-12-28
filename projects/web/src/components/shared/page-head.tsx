import type { ReactNode } from "react";

/**
 * A page's title, and across from it what the page is there to do: one row, as
 * high with a button as without, so the title stands where it stood on the
 * page before (T-1182). `back` is the way to the page it belongs under, ahead
 * of the title as a card's is.
 */
export function PageHead({
  title,
  back,
  children,
}: {
  title: string;
  back?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="todou-page-head flex flex-wrap items-center justify-between">
      {back === undefined ? (
        <h1 className="todou-page-title">{title}</h1>
      ) : (
        <div className="todou-page-head-back flex items-center">
          {back}
          <h1 className="todou-page-title">{title}</h1>
        </div>
      )}
      {children}
    </div>
  );
}
