import { type RefObject, useLayoutEffect } from "react";

/**
 * The top of the window's frame (orz's `Pane purpose="viewport"` reads it as
 * `--viewport-top`) for a header `height` pixels tall. The header's own `top`
 * plus its height: it rides the visual viewport (`--vv-top`) and slides away
 * on a phone (`--header-hide`), and the frame's top edge has to stay on its
 * foot through both without the shell rendering again.
 */
export function viewportTop(height: number): string {
  return `calc(${height}px + var(--vv-top, 0px) - var(--header-hide, 0px))`;
}

/**
 * Keep `--viewport-top` on `viewport` at the foot of `header`, whose height
 * changes at run time: a second row below `sm`, the connection notice. Written
 * on the element rather than rendered, so a header changing height does not
 * render the shell again, and before the first paint, so no frame is ever
 * drawn from the window's top.
 *
 * `framed` is whether the shell draws its frame at all: a chromeless page
 * has neither element, and coming back from one mounts both afresh.
 */
export function useViewportTop(
  viewport: RefObject<HTMLElement | null>,
  header: RefObject<HTMLElement | null>,
  framed: boolean,
): void {
  useLayoutEffect(() => {
    const frame = viewport.current;
    const bar = header.current;
    if (!framed || frame === null || bar === null) return;
    // The border box, the header's bottom border included: the frame starts
    // where the header's last pixel ends.
    const write = () =>
      frame.style.setProperty(
        "--viewport-top",
        viewportTop(bar.getBoundingClientRect().height),
      );
    write();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(write);
    observer?.observe(bar, { box: "border-box" });
    return () => observer?.disconnect();
  }, [viewport, header, framed]);
}
