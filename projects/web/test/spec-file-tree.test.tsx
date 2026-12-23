import type { FileStatus } from "@orz/ui/lib/file-tree";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SpecFileTree } from "../src/components/spec/spec-file-tree.tsx";
import { CHANGE_STEPPED } from "../src/lib/spec-change-nav.ts";
import { specSearchFor } from "../src/lib/spec-search.ts";
import { renderWithProviders } from "./render.tsx";

const PARAMS = { slug: "demo", number: "7" };

// The paths as the rendered view lists them (the viewed version's files,
// then the removed one) and as the source diff does (the stack's order):
// the same set, two orders.
const RENDERED_ORDER = [
  "api/endpoints.md",
  "design.md",
  "implementation-plan.md",
  "proposal.md",
  "notes/rollout.md",
];
const SOURCE_ORDER = [
  "notes/rollout.md",
  "proposal.md",
  "implementation-plan.md",
  "design.md",
  "api/endpoints.md",
];

const STATUS: Record<string, FileStatus> = {
  "api/endpoints.md": "added",
  "design.md": "modified",
  "implementation-plan.md": "renamed",
  "notes/rollout.md": "deleted",
};

function renderTree(props: Partial<Parameters<typeof SpecFileTree>[0]> = {}) {
  return renderWithProviders(
    <SpecFileTree
      paths={RENDERED_ORDER}
      status={STATUS}
      renamedFrom={new Map([["implementation-plan.md", "plan.md"]])}
      unresolved={new Map([["design.md", 2]])}
      current="design.md"
      params={PARAMS}
      searchFor={(path) =>
        specSearchFor({ file: path, version: 4, baseline: 3, view: "source" })
      }
      skeletonRows={4}
      {...props}
    />,
  );
}

const rows = () =>
  within(screen.getByRole("navigation", { name: "Files" })).queryAllByRole(
    "treeitem",
  );

const row = (name: RegExp) =>
  within(screen.getByRole("navigation", { name: "Files" })).getByRole(
    "treeitem",
    { name },
  );

/** The files only, in the order the rail lists them. */
const fileOrder = () =>
  rows()
    .map((r) => r.getAttribute("href") ?? "")
    .filter((href) => href.includes("file="))
    .map((href) =>
      decodeURIComponent(href.split("file=")[1]?.split("&")[0] ?? ""),
    );

describe("the spec's file rail (T-801)", () => {
  it("lists the files in one order, whichever order they come in", async () => {
    const rendered = renderTree();
    await screen.findByRole("tree", { name: "Files" });
    const order = fileOrder();
    rendered.unmount();
    renderTree({ paths: SOURCE_ORDER });
    await screen.findByRole("tree", { name: "Files" });
    // Folders first, then names in natural order.
    expect(order).toEqual([
      "api/endpoints.md",
      "notes/rollout.md",
      "design.md",
      "implementation-plan.md",
      "proposal.md",
    ]);
    expect(fileOrder()).toEqual(order);
  });

  it("marks each file as git would, a removed one struck through", async () => {
    renderTree();
    await screen.findByRole("tree", { name: "Files" });
    const marks = (name: RegExp) =>
      row(name).querySelector('[data-slot="file-status-mark"]')?.textContent;
    expect(marks(/^endpoints\.md/)).toBe("A");
    expect(marks(/^design\.md/)).toBe("M");
    expect(marks(/^implementation-plan\.md/)).toBe("R");
    expect(marks(/^rollout\.md/)).toBe("D");
    expect(marks(/^proposal\.md/)).toBeUndefined();
    // What orz strikes the name of a removed file through by.
    expect(row(/^rollout\.md/).getAttribute("data-file-status")).toBe(
      "deleted",
    );
  });

  it("names the path a renamed file moved from, after its own", async () => {
    renderTree();
    await screen.findByRole("tree", { name: "Files" });
    expect(row(/^implementation-plan\.md/).textContent).toContain("← plan.md");
    expect(row(/^design\.md/).textContent).not.toContain("←");
  });

  it("reads the unresolved count out as a sentence, not a bare number", async () => {
    renderTree();
    await screen.findByRole("tree", { name: "Files" });
    const count = row(/^design\.md/).querySelector('[data-slot="tree-count"]');
    expect(count?.textContent).toBe("2 unresolved comments");
    expect(
      row(/^proposal\.md/).querySelector('[data-slot="tree-count"]'),
    ).toBeNull();
  });

  it("links every file to the same version, baseline and presentation", async () => {
    renderTree();
    await screen.findByRole("tree", { name: "Files" });
    expect(row(/^design\.md/).getAttribute("href")).toBe(
      "/projects/demo/issues/7/spec?file=design.md&v=4&compare=3",
    );
    expect(row(/^design\.md/).getAttribute("aria-current")).toBe("page");
  });

  it("hands a plain click to the caller, and a modified one to the browser", async () => {
    const onNavigate = vi.fn();
    renderTree({ onNavigate });
    await screen.findByRole("tree", { name: "Files" });
    fireEvent.click(row(/^proposal\.md/), { ctrlKey: true });
    fireEvent.click(row(/^proposal\.md/), { metaKey: true });
    fireEvent.click(row(/^proposal\.md/), { button: 1 });
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(row(/^proposal\.md/));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("draws no file rows until the baseline's files are in", async () => {
    // Rows drawn before them would gain the removed file and lose the
    // renamed one's old row once they came.
    const view = renderTree({ loading: true });
    await screen.findByRole("navigation", { name: "Files" });
    expect(rows()).toHaveLength(0);
    expect(
      view.container.querySelectorAll('[data-testid="file-tree-skeleton-row"]'),
    ).toHaveLength(4);
  });

  it("follows the file at the top line in the source diff, as the page scrolls", async () => {
    let atTop = "design.md";
    const stepped = new EventTarget();
    renderTree({ locate: () => atTop, stepped });
    await screen.findByRole("tree", { name: "Files" });
    const current = () =>
      rows().filter((r) => r.getAttribute("aria-current") !== null);
    await vi.waitFor(() =>
      expect(current().map((r) => r.getAttribute("aria-current"))).toEqual([
        "location",
      ]),
    );
    expect(current()[0]?.getAttribute("href")).toContain("file=design.md");

    atTop = "proposal.md";
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(current()[0]?.getAttribute("href")).toContain("file=proposal.md");

    // A step at the bottom of the page scrolls nothing, and says so instead.
    atTop = "implementation-plan.md";
    await act(async () => {
      stepped.dispatchEvent(new Event(CHANGE_STEPPED));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(current()[0]?.getAttribute("href")).toContain(
      "file=implementation-plan.md",
    );
  });
});
