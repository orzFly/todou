import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { Project } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { issueMetadataQuery } from "../src/api/metadata.ts";
import { projectQuery } from "../src/api/queries.ts";
import { cmSetValue } from "./cm.ts";
import { MetadataWithOpener } from "./metadata-opener.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const SLUG = "p";
const NUMBER = 865;

function mount() {
  const client = testQueryClient();
  client.setQueryData(projectQuery(SLUG).queryKey, {
    id: 1,
    slug: SLUG,
    name: "Project",
    viewer_role: "writer",
  } as unknown as Project);
  client.setQueryData(issueMetadataQuery(SLUG, NUMBER).queryKey, {
    entries: [],
  });
  renderWithProviders(
    <MetadataWithOpener slug={SLUG} issueNumber={NUMBER} />,
    client,
  );
}

const openBulk = async () => {
  const summary = screen.queryByTestId("metadata-open");
  fireEvent.click(
    summary ?? (await screen.findByRole("button", { name: "Open metadata" })),
  );
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  // Radix tabs activate on mousedown, not click.
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Bulk" }));
  await waitFor(() => {
    expect(
      screen.getByTestId("metadata-editor-tab").querySelector(".cm-content"),
    ).not.toBeNull();
  });
};

describe("the metadata editor's errors (T-865)", () => {
  it("sets the code they quote as code, with no backtick left over", async () => {
    // Falsifies by: printing the message as it is, backticks and all.
    mount();
    await openBulk();
    cmSetValue(document.body, "nope = 1\na`b/c = 1");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const tab = screen.getByTestId("metadata-editor-tab");
    const errors = await waitFor(() => {
      const lines = [...tab.querySelectorAll("p")].filter((p) =>
        p.textContent?.startsWith("line "),
      );
      expect(lines).toHaveLength(2);
      return lines;
    });
    const codes = errors.flatMap((p) => [...p.querySelectorAll("code")]);
    expect(codes.map((c) => c.textContent)).toEqual([
      "namespace/key",
      "=",
      "nope",
      "a`b",
    ]);
    for (const line of errors) {
      const prose = [...line.childNodes]
        .filter((node) => node.nodeName !== "CODE")
        .map((node) => node.textContent)
        .join("");
      expect(prose).not.toContain("`");
    }
    expect(errors.map((p) => p.textContent)).toEqual([
      "line 1: expected namespace/key on the left of =, got nope",
      "line 2: a`b is not a valid namespace",
    ]);
    // Each line is orz's field error, not a box painted by hand (T-910).
    expect(errors.map((p) => p.getAttribute("data-slot"))).toEqual([
      "field-error",
      "field-error",
    ]);
  });
});
