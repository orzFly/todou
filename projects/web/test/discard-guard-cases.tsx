import { completionStatus } from "@codemirror/autocomplete";
import {
  act,
  fireEvent,
  type RenderResult,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  cmDropFiles,
  cmGetValue,
  cmPressKey,
  cmSetValue,
  cmView,
} from "./cm.ts";
import { trayTitled } from "./staging.tsx";

/**
 * T-805's "ask before discarding an edit", the same for every editor that
 * opens over something already written: the comment editor and the issue
 * body's. `open` mounts the entry with its editor open on `original`.
 */
export function discardGuardCases({
  open,
  pencil,
  original,
}: {
  open: () => Promise<RenderResult>;
  /** The pencil's name, which opens the editor and, pressed again, closes it. */
  pencil: string;
  original: string;
}) {
  type Way = "Escape" | "Cancel" | "the pencil";
  const WAYS: Way[] = ["Escape", "Cancel", "the pencil"];

  /**
   * Escape, once no completion panel is open or about to: typing starts one,
   * and the first Escape goes to it, as it should.
   */
  async function pressEscape(view: RenderResult) {
    await waitFor(() =>
      expect(completionStatus(cmView(view.container).state)).toBeNull(),
    );
    cmPressKey(view.container, "Escape");
  }

  async function close(view: RenderResult, way: Way) {
    if (way === "Escape") await pressEscape(view);
    else if (way === "Cancel") fireEvent.click(view.getByText("Cancel"));
    else fireEvent.click(view.getByLabelText(pencil));
  }

  const editorOpen = (view: RenderResult) =>
    view.container.querySelector('[data-slot="markdown-editor"]') !== null;
  const dialog = () => screen.queryByRole("dialog");

  for (const way of WAYS) {
    it(`asks before ${way} discards a changed text`, async () => {
      const view = await open();
      cmSetValue(view.container, `${original}, changed`);
      await close(view, way);

      const asked = await screen.findByRole("dialog");
      expect(within(asked).getByRole("heading").textContent).toBe(
        "Discard changes?",
      );
      expect(
        within(asked)
          .getAllByRole("button")
          .map((b) => b.getAttribute("aria-label") ?? b.textContent)
          .filter((text) => text !== "Close"),
      ).toEqual(["Keep editing", "Discard"]);
      // No sentence under the title: the two buttons say it all.
      expect(
        asked.querySelector('[data-slot="dialog-description"]'),
      ).toBeNull();
      expect(asked.querySelector("p")).toBeNull();
      expect(editorOpen(view)).toBe(true);
    });

    it(`closes on ${way} at once when nothing changed`, async () => {
      const view = await open();
      await close(view, way);
      await waitFor(() => expect(editorOpen(view)).toBe(false));
      expect(dialog()).toBeNull();
    });
  }

  it("keeps the text and the focus in the editor on Keep editing", async () => {
    const view = await open();
    cmSetValue(view.container, `${original}, changed`);
    fireEvent.click(view.getByText("Cancel"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Keep editing"),
    );

    await waitFor(() => expect(dialog()).toBeNull());
    expect(cmGetValue(view.container)).toBe(`${original}, changed`);
    await waitFor(() =>
      expect(
        document.activeElement?.closest('[data-slot="markdown-editor"]'),
      ).not.toBeNull(),
    );
  });

  it("keeps editing on Escape in the dialog", async () => {
    const view = await open();
    cmSetValue(view.container, `${original}, changed`);
    await pressEscape(view);
    const asked = await screen.findByRole("dialog");
    fireEvent.keyDown(asked, { key: "Escape", code: "Escape" });

    await waitFor(() => expect(dialog()).toBeNull());
    expect(editorOpen(view)).toBe(true);
    expect(cmGetValue(view.container)).toBe(`${original}, changed`);
  });

  it("closes and withdraws the staged files on Discard", async () => {
    const view = await open();
    cmSetValue(view.container, `${original}, changed`);
    act(() => {
      cmDropFiles(view.container, [
        new File(["x"], "shot.png", { type: "image/png" }),
      ]);
    });
    expect(trayTitled("shot.png", view.container)).toHaveLength(1);
    fireEvent.click(view.getByText("Cancel"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Discard"),
    );

    await waitFor(() => expect(editorOpen(view)).toBe(false));
    expect(trayTitled("shot.png", view.container)).toEqual([]);
    // Opened again, the editor starts from what was there, with no files.
    fireEvent.click(view.getByLabelText(pencil));
    await waitFor(() => expect(cmGetValue(view.container)).toBe(original));
    expect(trayTitled("shot.png", view.container)).toEqual([]);
  });

  it("deletes a file a failed save got up, on Discard", async () => {
    const uploaded = {
      id: 77,
      filename: "shot.png",
      content_type: "image/png",
      size: 1,
      url: "/x/shot.png",
      uploader: {
        id: 1,
        login: "user",
        display_name: "User",
        kind: "human" as const,
        avatar_url: null,
        owner: null,
      },
      created_at: "2026-01-01T00:00:00Z",
      aliases: [],
    };
    vi.spyOn(api, "uploadAttachment").mockResolvedValue(uploaded);
    vi.spyOn(api, "updateIssue").mockRejectedValue(new Error("offline"));
    vi.spyOn(api, "updateComment").mockRejectedValue(new Error("offline"));
    const remove = vi.spyOn(api, "deleteAttachment").mockResolvedValue();
    const view = await open();
    act(() => {
      cmDropFiles(view.container, [
        new File(["x"], "shot.png", { type: "image/png" }),
      ]);
    });
    fireEvent.click(view.getByText("Save"));
    await waitFor(() => expect(api.uploadAttachment).toHaveBeenCalled());
    await waitFor(() => expect(view.getByText("Save")).toBeTruthy());

    fireEvent.click(view.getByText("Cancel"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Discard"),
    );
    await waitFor(() => expect(editorOpen(view)).toBe(false));
    expect(remove).toHaveBeenCalledWith("todou", 77);
  });

  // Its placeholder is in the text, so a staged file is a change to the
  // text as well; nothing else was typed here.
  it("counts a staged file as a change", async () => {
    const view = await open();
    act(() => {
      cmDropFiles(view.container, [
        new File(["x"], "shot.png", { type: "image/png" }),
      ]);
    });
    fireEvent.click(view.getByText("Cancel"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("counts whitespace at the ends as no change", async () => {
    const view = await open();
    cmSetValue(view.container, `\n  ${original} \n\n`);
    fireEvent.click(view.getByText("Cancel"));
    await waitFor(() => expect(editorOpen(view)).toBe(false));
    expect(dialog()).toBeNull();
  });
}
