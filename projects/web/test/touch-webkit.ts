import { vi } from "vitest";

/**
 * Has orz's `isTouchWebKit` take the browser for Safari on an iPhone or an
 * iPad, until `vi.unstubAllGlobals()`.
 */
export function asTouchWebKit(): void {
  const css = Object.create(globalThis.CSS ?? null);
  css.supports = (property: string, value?: string) =>
    property === "-webkit-touch-callout" && value === "none";
  vi.stubGlobal("CSS", css);
}
