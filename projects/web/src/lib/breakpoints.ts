/** Tailwind's `lg`, `md` and `sm`. The one place these breakpoints are written outside CSS. */
export const LG_UP = "(min-width: 1024px)";
export const MD_UP = "(min-width: 768px)";
export const SM_UP = "(min-width: 640px)";

/**
 * `sm` as Tailwind asks it, for a part whose other halves are `max-sm:`
 * classes: with the browser's text made larger the two are not one width.
 */
export const TAILWIND_SM_UP = "(min-width: 40rem)";

/**
 * Where the centred column leaves a gutter wide enough to hang a control in
 * (T-461). `<main>` is `max-w-6xl`, so from 1152px up the column stops growing
 * and every pixel of viewport past it becomes margin: 24px each side at
 * 1200px, 144px at 1440px, 384px at 1920px. A container query cannot ask this
 * — the column, and therefore every box inside it, measures the same at all
 * three — which is why the question is a viewport one however much the rest
 * of a component's responsiveness is not.
 */
export const XL_UP = "(min-width: 1440px)";

/**
 * Where the header has room for the site's name beside a project's (T-1201):
 * at 1100px the sidebar's width, a name of ten letters, every tab, the search
 * and the account are all in the row. Under it the name of the project, and
 * its tabs, are what the row is for.
 */
export const SITE_NAME_UP = "(min-width: 1100px)";

/**
 * Where the header has room for some of the account's name (T-1249). Under it
 * what is left after the project's comes to a letter or two, and the avatar
 * stands alone, as it does on a phone.
 */
export const ACCOUNT_NAME_UP = "(min-width: 800px)";

/**
 * Tailwind's own `xl`, which is not `XL_UP` above: that one asks whether the
 * centred column leaves a gutter, this one whether the home page's left
 * column has room for its words (T-904). Below it, down to `LG_UP`, the
 * column folds to a strip of icons.
 */
export const TAILWIND_XL_UP = "(min-width: 1280px)";
