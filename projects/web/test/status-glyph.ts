/**
 * What a status's glyph says (T-1222), read off the drawing itself: how full
 * its cup is, that the lid is on, or that it is neither open nor closed.
 */
export function glyphOf(root: Element | null | undefined) {
  const svg = root?.matches(".todou-status-glyph")
    ? (root as SVGElement)
    : root?.querySelector<SVGElement>(".todou-status-glyph");
  if (!svg) return null;
  const water = [...svg.querySelectorAll("path:not([opacity], [stroke])")];
  const lid = svg.hasAttribute("data-closed");
  const at = /^M1 ([\d.]+)H11V13H1z$/.exec(water[0]?.getAttribute("d") ?? "");
  return {
    colour: svg.style.getPropertyValue("--todou-status"),
    says: lid
      ? "closed"
      : svg.querySelector("rect")
        ? "unknown"
        : at
          ? Math.round((12 - Number(at[1])) * 100) / 1000
          : 0,
  };
}
