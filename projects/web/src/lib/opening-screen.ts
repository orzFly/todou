/**
 * Takes the opening screen away (`vite/opening.ts`) once `root` holds something
 * to see in its place, before that is painted. React's first commit holds
 * nothing: the app comes 0.1 s after it on a desk and half a second on a slow
 * phone, and the window stood empty for as long (T-1216).
 */
export function closeOpeningScreen(root: Element): void {
  const opening = document.querySelector(".opening");
  if (opening === null) return;
  new MutationObserver((_, watch) => {
    if (root.childElementCount === 0) return;
    watch.disconnect();
    opening.remove();
  }).observe(root, { childList: true });
}
