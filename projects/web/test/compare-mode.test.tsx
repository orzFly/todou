import { act, fireEvent, waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { AnnotatedMarkdown } from "../src/components/spec/annotated-markdown.tsx";
import { changedLineRanges } from "../src/lib/spec-changes.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

// The app's one comparison mode (T-722) is the CompareModeProvider at its
// root, which `renderWithProviders` mounts as `main.tsx` does.

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const uploader = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const file = (id: number, filename: string): Attachment => ({
  id,
  filename,
  content_type: "image/png",
  size: 1024 * id,
  url: `/api/projects/p/attachments/${id}/download/${filename}`,
  uploader,
  created_at: "2026-01-01T00:00:00.000Z",
  aliases: [],
});
const FILES = [
  file(1, "login-v1.png"),
  file(2, "login-v2.png"),
  file(3, "menu-v1.png"),
  file(4, "menu-v2.png"),
];
const img = (a: Attachment) => `![${a.filename}](${a.url})`;

/** The spec page comparing two versions that each swapped two images, every side loaded. */
async function renderSwaps() {
  const before = `${img(FILES[0])}\n\nBetween.\n\n${img(FILES[2])}\n`;
  const after = `${img(FILES[1])}\n\nBetween.\n\n${img(FILES[3])}\n`;
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("p", 1).queryKey, FILES);
  const view = renderWithProviders(
    <CardAttachmentViewer slug="p" issueNumber={1}>
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={after}
        baselineBody={before}
        annotations={[]}
        compareLabels={{ before: "v1", after: "v2" }}
        changedRanges={changedLineRanges(before, after)}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />
    </CardAttachmentViewer>,
    client,
  );
  const blocks = await waitFor(() => {
    const found = view.container.querySelectorAll<HTMLElement>(
      '[data-slot="media-compare"]',
    );
    if (found.length < 2) throw new Error("not rendered yet");
    return [...found];
  });
  for (const block of blocks) {
    for (const side of ["before", "after"]) {
      const image = block.querySelector<HTMLImageElement>(
        `[data-side="${side}"] img`,
      );
      if (image === null) throw new Error(`no ${side} image`);
      Object.defineProperty(image, "naturalWidth", { value: 720 });
      Object.defineProperty(image, "naturalHeight", { value: 400 });
      fireEvent.load(image);
    }
  }
  // Overlays are offered once both sizes are known.
  await waitFor(() => {
    for (const block of blocks)
      expect(mode(block, "Swipe").disabled).toBe(false);
  });
  return blocks;
}

function mode(block: HTMLElement, name: string): HTMLButtonElement {
  const button = block.querySelector<HTMLButtonElement>(
    `[aria-label="Comparison"] button[aria-label="${name}"]`,
  );
  if (button === null) throw new Error(`no ${name} button`);
  return button;
}

const pressed = (block: HTMLElement, name: string) =>
  mode(block, name).getAttribute("aria-pressed");

/** Everything in localStorage, by key. */
function stored(): Record<string, string | null> {
  return Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, i) => {
      const key = localStorage.key(i) ?? "";
      return [key, localStorage.getItem(key)];
    }),
  );
}

describe("the app's comparison mode (T-722)", () => {
  it("starts side by side", async () => {
    const blocks = await renderSwaps();
    for (const block of blocks) {
      expect(pressed(block, "Side by side")).toBe("true");
      expect(pressed(block, "Swipe")).toBe("false");
      expect(block.querySelector('[data-slot="compare-sides"]')).not.toBeNull();
    }
  });

  it("switches every comparison on the page together", async () => {
    const [first, second] = await renderSwaps();
    act(() => fireEvent.click(mode(first, "Swipe")));
    expect(pressed(second, "Swipe")).toBe("true");
    expect(pressed(second, "Side by side")).toBe("false");
    expect(
      second
        .querySelector('[data-slot="compare-stage"]')
        ?.getAttribute("data-mode"),
    ).toBe("swipe");
  });

  it("is not written to localStorage", async () => {
    const [first, second] = await renderSwaps();
    const before = stored();
    act(() => fireEvent.click(mode(first, "Difference")));
    expect(pressed(second, "Difference")).toBe("true");
    expect(stored()).toEqual(before);
  });
});
