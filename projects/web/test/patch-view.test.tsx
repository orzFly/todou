import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, type Ref, useImperativeHandle, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DocumentCard } from "../src/components/shared/document-card.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import {
  LARGE_DIFF_LINES,
  PatchView,
} from "../src/components/shared/patch-view.tsx";
import { renderWithProviders } from "./render.tsx";

type Item =
  | { id: string; type: "file"; file: { name: string; contents: string } }
  | {
      id: string;
      type: "diff";
      fileDiff: { name: string };
      collapsed?: boolean;
    };

/** Where the stand-in renderer says it is scrolled, and where it was sent. */
const scroll = vi.hoisted(() => ({
  top: 0,
  itemTops: new Map<string, number>(),
  scrolledTo: [] as unknown[],
}));

// The real parser runs (it is plain string work); only the renderer is a
// stand-in that says what it was handed, header rows included.
vi.mock("@pierre/diffs/react", () => ({
  CodeView: function CodeView({
    ref,
    items,
    className,
    renderCustomHeader,
  }: {
    ref?: Ref<unknown>;
    className?: string;
    items: Item[];
    renderCustomHeader?: (item: Item) => ReactNode;
  }) {
    useImperativeHandle(ref, () => ({
      scrollTo: (target: unknown) => scroll.scrolledTo.push(target),
      getInstance: () => ({
        getScrollTop: () => scroll.top,
        getTopForItem: (id: string) => scroll.itemTops.get(id),
      }),
    }));
    return (
      <div data-testid="codeview" data-class={className ?? ""}>
        {items.map((item) => (
          <section key={item.id} data-item={item.id}>
            <header>{renderCustomHeader?.(item)}</header>
            {item.type === "diff" ? (
              <div
                data-diff={item.fileDiff.name}
                data-collapsed={item.collapsed ? "" : undefined}
              >
                {item.id}
              </div>
            ) : (
              <pre data-file={item.file.name}>{item.file.contents}</pre>
            )}
          </section>
        ))}
      </div>
    );
  },
  MultiFileDiff: () => null,
}));

const TWO_FILES = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 one
-two
+deux
 three
diff --git a/src/b.ts b/src/b.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/b.ts
@@ -0,0 +1,2 @@
+alpha
+beta
`;

const FORMAT_PATCH = `From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001
From: alice <noreply@example.com>
Subject: [PATCH] fix: say deux

The body of the message.
---
 src/a.ts | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)

${TWO_FILES.split("diff --git a/src/b.ts")[0]}--
2.47.0
`;

// The hunk header promises three lines of context and gets one.
const SHORT_HUNK = `--- a.txt
+++ b.txt
@@ -1,3 +1,3 @@
 one
-two
+deux
`;

const diffs = () =>
  [...document.querySelectorAll("[data-diff]")].map((el) =>
    el.getAttribute("data-diff"),
  );

/** The row a DocumentCard draws its filename in. */
const titleBar = (filename: string) => {
  const bar = screen.getByRole("button", { name: filename }).parentElement;
  if (bar === null) throw new Error("no title bar");
  return bar;
};

/** A new file with `lines` added lines. */
const newFile = (name: string, lines: number) => `diff --git a/${name} b/${name}
new file mode 100644
index 0000000..4444444
--- /dev/null
+++ b/${name}
@@ -0,0 +1,${lines} @@
${Array.from({ length: lines }, (_, i) => `+line ${i}`).join("\n")}
`;

const collapsedDiffs = () =>
  [...document.querySelectorAll("[data-diff][data-collapsed]")].map((el) =>
    el.getAttribute("data-diff"),
  );

describe("PatchView (T-528)", () => {
  it("draws one diff per file, behind a height cap", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={TWO_FILES} />);
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
    // CodeView virtualizes against its own box; without the cap a 1 MB patch
    // laid out every line and froze the tab for 15 s.
    const cls = screen.getByTestId("codeview").getAttribute("data-class");
    expect(cls).toMatch(/\bmax-h-/);
    expect(cls).toMatch(/\boverflow-auto\b/);
  });

  it("lists the files with their counts and toggles to the raw text", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={TWO_FILES} />);
    const summary = await screen.findByRole("button", { name: /2 files/ });
    expect(summary.textContent).toContain("+3");
    expect(summary.textContent).toContain("−1");
    fireEvent.click(summary);
    const menu = within(await screen.findByRole("dialog"));
    expect(menu.getByRole("button", { name: /b\.ts/ })).toBeTruthy();

    const raw = screen.getByRole("button", { name: "raw" });
    fireEvent.click(raw);
    expect(raw.getAttribute("aria-pressed")).toBe("true");
    expect(diffs()).toEqual([]);
    expect(document.querySelector("[data-file]")?.textContent).toBe(TWO_FILES);
    fireEvent.click(raw);
    expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("does not jump inside a clipped card", async () => {
    renderWithProviders(
      <PatchView filename="x.patch" text={TWO_FILES} clipped />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /2 files/ }));
    await waitFor(() =>
      expect(document.querySelector('li[title="src/b.ts"]')).not.toBeNull(),
    );
    const menu = within(await screen.findByRole("dialog"));
    expect(menu.queryByRole("button", { name: /b\.ts/ })).toBeNull();
    expect(screen.getByTestId("codeview").getAttribute("data-class")).toMatch(
      /\boverflow-hidden\b/,
    );
  });

  it("refuses a hunk whose counts do not add up, and says so", async () => {
    renderWithProviders(
      <PatchView filename="x.patch" text={SHORT_HUNK} invalidNote />,
    );
    await screen.findByText("Not a valid patch — showing the text.");
    expect(diffs()).toEqual([]);
    expect(document.querySelector("[data-file]")?.textContent).toBe(SHORT_HUNK);
  });

  it("calls text with no file in it invalid too", async () => {
    renderWithProviders(
      <PatchView filename="x.patch" text={"just notes\n"} invalidNote />,
    );
    await screen.findByText("Not a valid patch — showing the text.");
  });
});

describe("the patch header (T-529)", () => {
  it("draws a commit as one row over its message, mail headers and stat left to raw", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={FORMAT_PATCH} />);
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts"]));
    const commit = document.querySelector('[data-item="commit-0"]');
    if (!(commit instanceof HTMLElement)) throw new Error("no commit item");
    const header = within(commit).getByRole("banner");
    expect(header.textContent).toContain("fix: say deux");
    expect(header.textContent).not.toContain("[PATCH]");
    expect(header.textContent).toContain("alice");
    expect(header.textContent).toContain("0000000");
    const message = commit.querySelector("[data-file]")?.textContent;
    expect(message).toBe("The body of the message.");
    // pierre reserves this height for the row without measuring it: a row of
    // any other height shifts every item under it.
    expect(header.firstElementChild?.getAttribute("style")).toMatch(
      /height: 36px/,
    );
  });

  it("names no commit for a bare diff command above a plain diff", async () => {
    renderWithProviders(
      <PatchView
        filename="x.diff"
        text={`diff -u a.txt b.txt\n${SHORT_HUNK.replace("-1,3 +1,3", "-1,2 +1,2")}`}
      />,
    );
    await waitFor(() => expect(diffs()).toEqual(["b.txt"]));
    expect(document.querySelector('[data-item^="commit-"]')).toBeNull();
  });

  it("puts a patch card's controls in its title bar, nothing above the diffs", async () => {
    renderWithProviders(
      <DocumentCard filename="x.patch" text={TWO_FILES} render="patch" />,
    );
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
    const bar = titleBar("x.patch");
    expect(within(bar).getByRole("button", { name: "raw" })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: /2 files/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "raw" })).toHaveLength(1);
    // The first thing in the card's body is the diff view itself.
    const codeview = screen.getByTestId("codeview");
    expect(codeview.parentElement?.firstElementChild).toBe(codeview);
  });

  it("moves the controls into the dialog's title bar when expanded", async () => {
    renderWithProviders(
      <DocumentCard filename="x.patch" text={TWO_FILES} render="patch" />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "expand x.patch" }),
    );
    const dialog = await screen.findByRole("dialog");
    const title = within(dialog).getByRole("heading", { name: "x.patch" });
    // The bar is an orz Toolbar, which gives the title an item of its own, so
    // the bar is the title's nearest bar rather than its parent.
    const bar = title.closest<HTMLElement>('[data-slot="dialog-title-bar"]');
    expect(bar).not.toBeNull();
    await waitFor(() =>
      expect(
        within(bar as HTMLElement).getByRole("button", { name: "raw" }),
      ).toBeTruthy(),
    );
  });

  it("frames a fence inside a markdown card, leaving the card's title bar alone", async () => {
    renderWithProviders(
      <DocumentCard
        filename="notes.md"
        text={`Notes\n\n\`\`\`diff\n${TWO_FILES}\`\`\`\n`}
      />,
    );
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
    expect(
      within(titleBar("notes.md")).queryByRole("button", { name: "raw" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "raw" })).toBeTruthy();
  });
});

describe("the file list inside a dialog", () => {
  /**
   * Opens an expanded patch card's file list and returns its first row. The
   * dialog's scroll lock lets a gesture through only where it finds room to
   * scroll, and happy-dom lays nothing out and loads no Tailwind, so the
   * list is handed the room its `overflow-y-auto` gives it in a browser.
   */
  async function openFileListInDialog() {
    renderWithProviders(
      <DocumentCard filename="x.patch" text={TWO_FILES} render="patch" />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "expand x.patch" }),
    );
    // Not findByRole("dialog"): the open file list is a dialog too.
    const dialog = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-slot="dialog-content"]',
      );
      if (found === null) throw new Error("dialog never opened");
      return found;
    });
    fireEvent.click(
      await within(dialog).findByRole("button", { name: /2 files/ }),
    );
    const list = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-slot="popover-content"]',
      );
      if (found === null) throw new Error("file list never opened");
      return found;
    });
    list.style.overflowY = "auto";
    for (const [property, value] of [
      ["scrollHeight", 1000],
      ["clientHeight", 400],
      ["scrollTop", 0],
    ] as const) {
      Object.defineProperty(list, property, {
        value,
        configurable: true,
        writable: true,
      });
    }
    const row = list.querySelector("li");
    if (row === null) throw new Error("the file list has no rows");
    return row;
  }

  it("lets a wheel over the list scroll it", async () => {
    const row = await openFileListInDialog();
    const wheel = new WheelEvent("wheel", {
      deltaY: 100,
      bubbles: true,
      cancelable: true,
    });
    row.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
  });

  it("lets a finger drag over the list scroll it", async () => {
    const row = await openFileListInDialog();
    const send = (type: "touchstart" | "touchmove", clientY: number) => {
      const points = [
        new Touch({ identifier: 1, target: row, clientX: 100, clientY }),
      ];
      const event = new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: points,
        targetTouches: points,
        changedTouches: points,
      });
      row.dispatchEvent(event);
      return event;
    };
    send("touchstart", 300);
    expect(send("touchmove", 200).defaultPrevented).toBe(false);
  });
});

describe("```diff fences (T-528)", () => {
  it("draws a fence holding a patch as its diff", async () => {
    renderWithProviders(
      <MarkdownView>{`\`\`\`diff\n${TWO_FILES}\`\`\`\n`}</MarkdownView>,
    );
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
  });

  it("leaves a bare +/- snippet as code, without a complaint", async () => {
    renderWithProviders(
      <MarkdownView>{"```patch\n-old\n+new\n```\n"}</MarkdownView>,
    );
    await waitFor(() =>
      expect(document.querySelector("[data-file]")?.textContent).toBe(
        "-old\n+new",
      ),
    );
    expect(diffs()).toEqual([]);
    expect(screen.queryByText(/Not a valid patch/)).toBeNull();
  });

  it("copies from the frame it draws, and not from a card's title bar (T-706)", async () => {
    const view = renderWithProviders(
      <MarkdownView>{`\`\`\`diff\n${TWO_FILES}\`\`\`\n`}</MarkdownView>,
    );
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    view.unmount();

    renderWithProviders(
      <DocumentCard filename="x.patch" text={TWO_FILES} render="patch" />,
    );
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("names a titled patch fence with a download of it (T-706)", async () => {
    renderWithProviders(
      <MarkdownView>{`\`\`\`diff fix.patch\n${TWO_FILES}\`\`\`\n`}</MarkdownView>,
    );
    await waitFor(() => expect(diffs()).toEqual(["src/a.ts", "src/b.ts"]));
    const link = document.querySelector('a[download="fix.patch"]');
    expect(link?.textContent).toBe("fix.patch");
    expect(screen.queryByText("patch")).toBeNull();
  });

  it("frames a fence that is not a patch, with Copy (T-706)", async () => {
    renderWithProviders(
      <MarkdownView>{"```patch\n-old\n+new\n```\n"}</MarkdownView>,
    );
    await waitFor(() =>
      expect(document.querySelector("[data-file]")).not.toBeNull(),
    );
    const frame = document.querySelector('[data-slot="fence-frame"]');
    expect(frame?.querySelector("[data-file]")).not.toBeNull();
    expect(
      frame?.querySelector('[data-slot="fence-tools"]')?.textContent,
    ).toContain("patch");
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  });
});

describe("PatchView large files (T-582)", () => {
  it("holds back a file past the line limit until asked", async () => {
    renderWithProviders(
      <PatchView
        filename="x.patch"
        text={`${TWO_FILES}${newFile("state.json", LARGE_DIFF_LINES + 1)}`}
      />,
    );
    await waitFor(() =>
      expect(diffs()).toEqual(["src/a.ts", "src/b.ts", "state.json"]),
    );
    expect(collapsedDiffs()).toEqual(["state.json"]);
    fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
    expect(collapsedDiffs()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Load diff" })).toBeNull();
  });

  it("draws a file at the limit in full", async () => {
    renderWithProviders(
      <PatchView
        filename="x.patch"
        text={`${TWO_FILES}${newFile("state.json", LARGE_DIFF_LINES)}`}
      />,
    );
    await waitFor(() =>
      expect(diffs()).toEqual(["src/a.ts", "src/b.ts", "state.json"]),
    );
    expect(collapsedDiffs()).toEqual([]);
  });

  it("never holds back the only file", async () => {
    renderWithProviders(
      <PatchView
        filename="x.patch"
        text={newFile("state.json", LARGE_DIFF_LINES + 1)}
      />,
    );
    await waitFor(() => expect(diffs()).toEqual(["state.json"]));
    expect(collapsedDiffs()).toEqual([]);
  });
});

describe("PatchView collapsing files", () => {
  it("collapses a file from its header and expands it again", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={TWO_FILES} />);
    const collapse = await screen.findByRole("button", {
      name: "collapse src/a.ts",
    });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(collapse);
    expect(collapsedDiffs()).toEqual(["src/a.ts"]);
    const expand = screen.getByRole("button", { name: "expand src/a.ts" });
    expect(expand).toBe(collapse);
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(collapsedDiffs()).toEqual([]);
  });

  it("expands a collapsed file the file list jumps to", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={TWO_FILES} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "collapse src/b.ts" }),
    );
    expect(collapsedDiffs()).toEqual(["src/b.ts"]);
    fireEvent.click(screen.getByRole("button", { name: /2 files/ }));
    const menu = within(await screen.findByRole("dialog"));
    fireEvent.click(menu.getByRole("button", { name: /b\.ts/ }));
    expect(collapsedDiffs()).toEqual([]);
  });

  it("treats a large file's chevron like Load diff", async () => {
    renderWithProviders(
      <PatchView
        filename="x.patch"
        text={`${TWO_FILES}${newFile("state.json", LARGE_DIFF_LINES + 1)}`}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "expand state.json" }),
    );
    expect(collapsedDiffs()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Load diff" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "collapse state.json" }),
    );
    expect(collapsedDiffs()).toEqual(["state.json"]);
    expect(screen.getByRole("button", { name: "Load diff" })).toBeTruthy();
  });

  it("scrolls back to a file's header when folding it from partway down", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={TWO_FILES} />);
    const collapse = await screen.findByRole("button", {
      name: "collapse src/a.ts",
    });
    const a = document.querySelector("[data-diff='src/a.ts']")?.textContent;
    if (a == null) throw new Error("src/a.ts is not drawn");
    scroll.itemTops = new Map([[a, 0]]);
    scroll.scrolledTo = [];

    scroll.top = 0;
    fireEvent.click(collapse);
    fireEvent.click(screen.getByRole("button", { name: "expand src/a.ts" }));
    expect(scroll.scrolledTo).toEqual([]);

    scroll.top = 120;
    fireEvent.click(screen.getByRole("button", { name: "collapse src/a.ts" }));
    expect(scroll.scrolledTo).toEqual([
      { type: "item", id: a, align: "start" },
    ]);
    expect(collapsedDiffs()).toEqual(["src/a.ts"]);
  });

  it("keeps what was collapsed across the raw view", async () => {
    renderWithProviders(<PatchView filename="x.patch" text={TWO_FILES} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "collapse src/a.ts" }),
    );
    const raw = screen.getByRole("button", { name: "raw" });
    fireEvent.click(raw);
    fireEvent.click(raw);
    expect(collapsedDiffs()).toEqual(["src/a.ts"]);
  });

  it("starts a different patch with every file expanded", async () => {
    const other = TWO_FILES.replaceAll("src/", "lib/");
    function Swap() {
      const [text, setText] = useState(TWO_FILES);
      return (
        <>
          <button type="button" onClick={() => setText(other)}>
            swap
          </button>
          <PatchView filename="x.patch" text={text} />
        </>
      );
    }
    renderWithProviders(<Swap />);
    fireEvent.click(
      await screen.findByRole("button", { name: "collapse src/a.ts" }),
    );
    expect(collapsedDiffs()).toEqual(["src/a.ts"]);
    fireEvent.click(screen.getByRole("button", { name: "swap" }));
    await waitFor(() => expect(diffs()).toEqual(["lib/a.ts", "lib/b.ts"]));
    expect(collapsedDiffs()).toEqual([]);
  });
});
