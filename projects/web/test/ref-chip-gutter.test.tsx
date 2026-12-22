import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { renderWithProviders } from "./render.tsx";

const GUTTER = "--ref-chip-gutter";

/** The gutter written on the document that holds `text`. */
async function gutterOf(ui: React.ReactElement, text: string) {
  const view = renderWithProviders(ui);
  const root = await waitFor(() => {
    const el = view.getByText(text).closest<HTMLElement>(".markdown-body");
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
  return root.style.getPropertyValue(GUTTER);
}

describe("the gutter a document starts from", () => {
  // The property is inherited: written on a whole document, it makes the
  // browser work out the style of everything in it a second time (T-1033).
  it("is not written on a document that stands alone", async () => {
    const ui = <MarkdownView source={null}>{"alone"}</MarkdownView>;
    expect(await gutterOf(ui, "alone")).toBe("");
  });

  it("is zero on one inside another, whose gutter it would inherit", async () => {
    const ui = (
      <div className="markdown-body" style={{ [GUTTER]: "5px" } as object}>
        <MarkdownView source={null}>{"embedded"}</MarkdownView>
      </div>
    );
    expect(await gutterOf(ui, "embedded")).toBe("0px");
  });
});
