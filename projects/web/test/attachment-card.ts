import { fireEvent, waitFor } from "@testing-library/react";
import { expect } from "vitest";

/**
 * The body's attachment card, closed on every visit. Closed, orz still renders
 * its rows inside a `hidden` body, so a row count has to skip those: counting
 * every `li` would read the same whether the card is open or not.
 *
 * Each helper takes a container holding the card, or the card itself.
 */

function cardIn(root: ParentNode): Element | null {
  return root instanceof Element && root.id === "attachments"
    ? root
    : root.querySelector("#attachments");
}

/** The card's toggle: the first `aria-expanded` in it, ahead of the header's commands. */
export function attachmentCardToggle(root: ParentNode): HTMLElement {
  const toggle = cardIn(root)?.querySelector<HTMLElement>("[aria-expanded]");
  expect(toggle).toBeTruthy();
  return toggle as HTMLElement;
}

/** The rows the reader can see in the card. */
export function shownAttachmentRows(root: ParentNode): HTMLLIElement[] {
  const card = cardIn(root);
  if (card === null) return [];
  return [...card.querySelectorAll<HTMLLIElement>("li")].filter(
    (li) => li.closest("[hidden]") === null,
  );
}

/** Opens the card and waits for its rows. */
export async function openAttachmentCard(root: HTMLElement): Promise<void> {
  const toggle = await waitFor(() => {
    const el = attachmentCardToggle(root);
    expect(el.getAttribute("aria-expanded")).toBe("false");
    return el;
  });
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(shownAttachmentRows(root).length).toBeGreaterThan(0),
  );
}
