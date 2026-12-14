/**
 * What the router writes on a link it judges to be the current page:
 * `aria-current`, which a screen reader announces, and `data-status`. The
 * text rides along so a failure names the link rather than only its marks.
 */
export function currentMarks(link: Element) {
  return [
    link.textContent,
    link.getAttribute("aria-current"),
    link.getAttribute("data-status"),
  ];
}
