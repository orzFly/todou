/**
 * Whether the `EmptyState` a title belongs to draws an icon. The icon is the
 * state's first child, ahead of the title, in either orientation (T-759).
 */
export function hasEmptyStateIcon(title: Element): boolean {
  const state = title.closest("[data-slot=empty-state]");
  return state?.firstElementChild?.tagName.toLowerCase() === "svg";
}
