/**
 * How a scroll the page makes by itself gets there: at a glide, or at once for
 * a reader who has asked for less motion. The browser asks nobody when a
 * script says `"smooth"` (T-1167).
 */
export const smoothly = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
