/**
 * Whether the browser is one of an iPhone's or an iPad's. An iPad says it is a
 * Mac, and no Mac has a touch screen. `index.html` asks the same before any
 * module is loaded.
 */
export function isIos(): boolean {
  return (
    /iPhone|iPod|iPad/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}
