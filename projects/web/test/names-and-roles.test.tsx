import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActionFailure } from "../src/components/shared/action-failure.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { PageTitle } from "../src/components/shared/page-title.tsx";
import { RevisionHistory } from "../src/components/shared/revision-history.tsx";
import { renderWithProviders } from "./render.tsx";

// What a screen reader is told and the screen does not show (T-1165). What
// only a browser's own accessibility tree can say is in
// scripts/keyboard-smoke.mjs.

describe("headings", () => {
  const level = (n: number, name: string) =>
    screen.getByRole("heading", { level: n, name });

  it("says a message's headings under the page's title, and draws them as before", async () => {
    const { container } = renderWithProviders(
      <MarkdownView source={null}>
        {"# One\n\n## Two\n\n###### Six"}
      </MarkdownView>,
    );
    await screen.findByText("One");
    // The tag is what orz sizes a heading by.
    expect(level(2, "One").tagName).toBe("H1");
    expect(level(3, "Two").tagName).toBe("H2");
    expect(level(6, "Six").tagName).toBe("H6");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });

  it("leaves a document's own title the page's", async () => {
    renderWithProviders(
      <MarkdownView source={null} document>
        {"# Design"}
      </MarkdownView>,
    );
    await screen.findByText("Design");
    expect(level(1, "Design").getAttribute("aria-level")).toBeNull();
  });

  it("makes a title of words drawn in a paragraph", () => {
    render(
      <p>
        <PageTitle>It is not here</PageTitle>
      </p>,
    );
    expect(level(1, "It is not here")).toBeTruthy();
  });
});

describe("what appears after a press", () => {
  it("says an action that failed, detail and all", () => {
    render(
      <ActionFailure message="Couldn't save." detail={new Error("Not you.")} />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Couldn't save.");
    expect(alert.textContent).toContain("Not you.");
  });

  it("names the popover of a text's edits", async () => {
    renderWithProviders(
      <RevisionHistory
        queryKey={["revisions", 1]}
        fetchRevisions={() => new Promise(() => {})}
        editedAt="2026-12-28T00:00:00.000Z"
        label="comment"
        filename="comment.md"
      />,
    );
    fireEvent.click(await screen.findByText("(edited)"));
    const popover = await screen.findByRole("dialog", { name: "Edit history" });
    expect(within(popover).getByRole("status")).toBeTruthy();
  });
});
