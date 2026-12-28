import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { MoveIssueResult, Project } from "@todou/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, labelsQuery, projectsQuery } from "../src/api/queries.ts";
import { MoveIssueDialog } from "../src/components/issue/move-issue-dialog.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

/** The move dialog's preview failure branch (T-376): the dry-run read can
 * fail like any other, and until it succeeds there is nothing to confirm
 * against — the failure block is the only honest content. */

const destination = {
  id: 2,
  slug: "dest",
  name: "Destination",
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: "admin",
} as unknown as Project;

const preview = (over: Partial<MoveIssueResult> = {}): MoveIssueResult => ({
  moved_to: { slug: "dest", number: 55, comment_id: undefined },
  reinhabited: false,
  mapping: {
    status: { from: "Next", to: "Todo" },
    dropped_labels: [],
    dropped_assignees: [],
  },
  issue: null,
  ...over,
});

afterEach(() => vi.restoreAllMocks());

function mount() {
  const client = testQueryClient();
  client.setQueryData(projectsQuery.queryKey, [destination]);
  client.setQueryData(labelsQuery("src").queryKey, [
    { id: 1, name: "area:web", color: "#3b82f6" },
  ]);
  renderWithProviders(
    <MoveIssueDialog
      slug="src"
      issueNumber={9}
      open={true}
      onOpenChange={() => {}}
    />,
    client,
  );
  return client;
}

/** The one-step dialog's field: open it, pick a row. */
async function pick(name: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: /Project Pick a project/ }),
  );
  fireEvent.click(
    await screen.findByRole("option", { name: new RegExp(name) }),
  );
}

describe("move dialog · preview failure (T-376)", () => {
  it("offers Retry and shows the mapping once the preview lands", async () => {
    const move = vi
      .spyOn(api, "moveIssue")
      .mockRejectedValueOnce(new Error("preview refused"));
    mount();

    // Pick the destination, which arms the preview query.
    await pick("Destination");
    expect(await screen.findByText("preview refused")).toBeTruthy();
    expect(screen.getByText("Couldn't check what changes")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    move.mockResolvedValueOnce(preview());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(move).toHaveBeenCalledTimes(2));
    await screen.findByText(/Next.*Todo/);
    expect(screen.queryByText("preview refused")).toBeNull();
    expect(screen.queryByText("Couldn't check what changes")).toBeNull();
  });
});

describe("move dialog · a later check fails", () => {
  it("stands the failure apart from what the last check found", async () => {
    const move = vi.spyOn(api, "moveIssue").mockResolvedValueOnce(preview());
    const client = mount();
    await pick("Destination");
    const found = (await screen.findByText(/Next.*Todo/)).closest("ul");
    move.mockRejectedValueOnce(new Error("preview refused"));
    await client.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.includes("dest"),
    });
    await screen.findByText("preview refused");
    const failure = found?.previousElementSibling as Element;
    expect(failure.textContent).toContain("Couldn't check what changes");

    const apart = document.createElement("div");
    apart.className = "space-y-3";
    apart.innerHTML = "<p></p><p></p>";
    const margins = (el: Element) =>
      Object.entries(look.on(el)).filter(([name]) => /^margin-/.test(name));
    const [first, last] = apart.children;
    expect(margins(failure)).toEqual(margins(first as Element));
    expect(margins(found as Element)).toEqual(margins(last as Element));
    expect(margins(failure)).not.toEqual(margins(found as Element));
  });
});

describe("move dialog · one step (T-798)", () => {
  it("keeps Move disabled until a project is picked", async () => {
    vi.spyOn(api, "moveIssue").mockResolvedValue(preview());
    mount();
    const confirm = await screen.findByRole("button", { name: "Move" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Number:/)).toBeNull();
  });

  it("previews under the field and names the project on the field only", async () => {
    vi.spyOn(api, "moveIssue").mockResolvedValue(preview());
    mount();
    // Drawn as a Select field (T-918), its prompt muted until a pick.
    const field = await screen.findByRole("button", {
      name: "Project Pick a project",
    });
    expect(field.dataset.slot).toBe("select-button");
    expect(field.hasAttribute("data-placeholder")).toBe(true);
    await pick("Destination");
    expect(await screen.findByText(/Next.*Todo/)).toBeTruthy();
    const picked = screen.getByRole("button", { name: "Project Destination" });
    expect(picked.dataset.slot).toBe("select-button");
    expect(picked.hasAttribute("data-placeholder")).toBe(false);
    // The verb alone (T-921): a picked name in a button that never wraps
    // pushed Cancel out of the dialog.
    const confirm = screen.getByRole("button", { name: "Move" });
    expect(confirm.textContent).toBe("Move");
    await waitFor(() =>
      expect((confirm as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("says a refused move over the buttons (T-1195)", async () => {
    const failed = vi.spyOn(toast, "error").mockImplementation(() => 0);
    const move = vi.spyOn(api, "moveIssue").mockResolvedValue(preview());
    mount();
    await pick("Destination");
    await screen.findByText(/Next.*Todo/);
    move.mockRejectedValueOnce(new Error("no room there"));
    const confirm = screen.getByRole("button", { name: "Move" });
    fireEvent.click(confirm);
    const said = await screen.findByRole("alert");
    expect(said.textContent).toBe(
      "Couldn't move the issue to dest.no room there",
    );
    expect(
      said.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(failed).not.toHaveBeenCalled();
  });

  it("draws the dropped labels as chips, and an unknown one as its name", async () => {
    vi.spyOn(api, "moveIssue").mockResolvedValue(
      preview({
        mapping: {
          status: { from: "Todo", to: "Todo" },
          dropped_labels: ["area:web", "gone"],
          dropped_assignees: [],
        },
      }),
    );
    mount();
    await pick("Destination");
    const chip = await screen.findByTitle("area:web");
    expect(chip.dataset.slot).toBe("badge");
    expect(screen.getByText("gone")).toBeTruthy();
  });
});
