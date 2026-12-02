import { Toolbar } from "@orz/ui/components/toolbar";
import { fireEvent, render, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StagedFileUploadButton } from "../src/components/issue/staged-files.tsx";

function pickedFile(name: string) {
  return new File(["content"], name, { type: "image/png" });
}

describe("StagedFileUploadButton", () => {
  it("forwards picked files and allows re-picking the same file", () => {
    const onFiles = vi.fn();
    const { container } = render(<StagedFileUploadButton onFiles={onFiles} />);
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    expect(input?.multiple).toBe(true);

    fireEvent.change(input as HTMLInputElement, {
      target: { files: [pickedFile("shot.png")] },
    });
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect([...onFiles.mock.calls[0][0]].map((f: File) => f.name)).toEqual([
      "shot.png",
    ]);
    // value reset after the pick: choosing the same file again must
    // fire change again instead of being swallowed as "unchanged".
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("is icon-only without a label and shows the label when given", () => {
    const iconOnly = render(<StagedFileUploadButton onFiles={() => {}} />);
    expect(
      within(iconOnly.container).getByRole("button", { name: "Attach files" })
        .textContent,
    ).toBe("");

    const labeled = render(
      <StagedFileUploadButton onFiles={() => {}} label="Attach files" />,
    );
    expect(
      within(labeled.container).getByRole("button", { name: "Attach files" })
        .textContent,
    ).toBe("Attach files");
  });

  // A toolbar hides the words only of a command whose words are its
  // ToolbarLabel; bare text would hold the row at full width (T-882).
  it("is a toolbar command, its words a label the bar may hide", () => {
    const click = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    try {
      const { container } = render(
        <Toolbar aria-label="Description tools">
          <StagedFileUploadButton onFiles={() => {}} label="Attach files" />
        </Toolbar>,
      );
      const toolbar = within(container).getByRole("toolbar", {
        name: "Description tools",
      });
      const button = within(toolbar).getByRole("button", {
        name: "Attach files",
      });
      expect(button.dataset.slot).toBe("toolbar-button");
      expect(
        button.querySelector('[data-slot="toolbar-label"]')?.textContent,
      ).toBe("Attach files");
      fireEvent.click(button);
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
    }
  });

  it("disables the button while an upload is in flight", () => {
    const { container } = render(
      <StagedFileUploadButton onFiles={() => {}} disabled />,
    );
    expect(
      within(container)
        .getByRole("button", { name: "Attach files" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});
