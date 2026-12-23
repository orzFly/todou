import { FENCE_COLLAPSE_LINES } from "@orz/ui-code";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QUOTE_HOST } from "../src/components/issue/entry-actions-menu.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { renderWithProviders } from "./render.tsx";

/**
 * A fence in todou's markdown, end to end: orz's `Markdown` stamps and wraps
 * it, todou's registry hands it to orz's code renderer, which frames it. orz
 * tests each half; this is the only place the two meet.
 */

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre data-testid="code">
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  MultiFileDiff: ({ newFile }: { newFile: { contents: string } }) => (
    <pre data-testid="fence-diff">{newFile.contents}</pre>
  ),
}));

async function mount(source: string, collapseLongFences?: boolean) {
  const { container } = renderWithProviders(
    <MarkdownView
      source={null}
      host={QUOTE_HOST}
      collapseLongFences={collapseLongFences}
    >
      {source}
    </MarkdownView>,
  );
  await waitFor(() => {
    expect(container.querySelector(".orz-markdown")).not.toBeNull();
  });
  return container;
}

function lines(count: number): string {
  return Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n");
}

const SHOW_ALL = /^Show all/;

describe("fence frames (T-706)", () => {
  it("frames a fence inside its wrapper, with its language in the toolbar", async () => {
    const container = await mount("```ts\nconst a = 1;\n```\n");
    const frame = await waitFor(() => {
      const el = container.querySelector(
        '.orz-markdown-fence [data-slot="fence-frame"]',
      );
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(
      frame.querySelector('[data-slot="fence-tools"] [data-slot="fence-lang"]')
        ?.textContent,
    ).toBe("ts");
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  const LONG = `\`\`\`\n${lines(FENCE_COLLAPSE_LINES + 1)}\n\`\`\`\n`;

  it(`collapses a fence of ${FENCE_COLLAPSE_LINES + 1} lines`, async () => {
    await mount(LONG);
    expect(await screen.findByRole("button", { name: SHOW_ALL })).toBeTruthy();
  });

  it(`leaves a fence of ${FENCE_COLLAPSE_LINES} lines whole`, async () => {
    const container = await mount(
      `\`\`\`\n${lines(FENCE_COLLAPSE_LINES)}\n\`\`\`\n`,
    );
    await waitFor(() =>
      expect(
        container.querySelector('[data-slot="fence-frame"]'),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole("button", { name: SHOW_ALL })).toBeNull();
  });

  it("leaves a long fence whole where collapsing is off", async () => {
    const container = await mount(LONG, false);
    await waitFor(() =>
      expect(
        container.querySelector('[data-slot="fence-frame"]'),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole("button", { name: SHOW_ALL })).toBeNull();
  });

  it.each(["```yaml compose.yaml", '```yaml title="compose.yaml"'])(
    "heads %s with a download named after the file",
    async (opening) => {
      const container = await mount(`${opening}\nservices: {}\n\`\`\`\n`);
      await waitFor(() =>
        expect(
          container.querySelector(
            '[data-slot="fence-frame"] a[download="compose.yaml"]',
          ),
        ).not.toBeNull(),
      );
      expect(container.querySelector('[data-slot="fence-tools"]')).toBeNull();
    },
  );

  it("offers only Copy for a fence with no language", async () => {
    const container = await mount("```\nplain\n```\n");
    const tools = await waitFor(() => {
      const el = container.querySelector('[data-slot="fence-tools"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // orz names an untagged block `text` where a tag would stand.
    expect(tools.querySelector('[data-slot="fence-lang"]')?.textContent).toBe(
      "text",
    );
    expect(
      within(tools)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Copy"]);
  });

  it("keeps the wrapper's source-line stamp and content start", async () => {
    const md = "intro\n\n```ts title=x.ts\nconst a = 1;\nconst b = 2;\n```\n";
    const container = await mount(md);
    const wrapper = container.querySelector("div.orz-markdown-fence");
    expect(wrapper?.getAttribute("data-loc")).toBe("3-6");
    expect(wrapper?.getAttribute("data-loc-content-start")).toBe("4");
    await waitFor(() =>
      expect(wrapper?.querySelector('a[download="x.ts"]')).not.toBeNull(),
    );
  });
});
