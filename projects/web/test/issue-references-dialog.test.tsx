import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { IssueReferences, Project } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, projectsQuery } from "../src/api/queries.ts";
import {
  applyInvalidation,
  invalidationsFor,
} from "../src/api/useUserEvents.ts";
import { IssueReferencesDialog } from "../src/components/issue/references-dialog.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const SLUG = "p";
const AT = "2026-09-01T00:00:00.000Z";

const projects: Project[] = ["p", "q"].map((slug, index) => ({
  id: index + 1,
  slug,
  name: slug,
  description: "",
  created_at: AT,
}));

const entry = (
  project_id: number,
  number: number,
  comment_id: number | null = null,
  more = 0,
) => ({ project_id, number, comment_id, more, created_at: AT });

const REFS: IssueReferences = {
  linked_from: [entry(1, 5, 501), entry(9, 3), entry(1, 7)],
  links_to: [entry(1, 7, 601, 2), entry(2, 8)],
};

function mount(refs: IssueReferences = REFS) {
  const fetch = vi.spyOn(api, "getIssueReferences").mockResolvedValue(refs);
  const onOpenChange = vi.fn();
  const client = testQueryClient();
  client.setQueryData(projectsQuery.queryKey, projects);
  renderWithProviders(
    <IssueReferencesDialog
      slug={SLUG}
      issueNumber={16}
      open
      onOpenChange={onOpenChange}
    />,
    client,
  );
  return { fetch, onOpenChange, client };
}

const section = async (name: string) =>
  screen.findByRole("region", { name }).then((el) => within(el));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("IssueReferencesDialog", () => {
  it("lists both directions with their counts", async () => {
    const { fetch } = mount();
    expect(await screen.findByText("All references")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(SLUG, 16);

    const from = await section("Linked from");
    await waitFor(() => expect(from.getAllByRole("listitem")).toHaveLength(3));
    expect(from.getByRole("heading").textContent).toBe("Linked from 3");
    const to = await section("Links to");
    expect(to.getAllByRole("listitem")).toHaveLength(2);
    expect(to.getByRole("heading").textContent).toBe("Links to 2");
  });

  it("says None for an empty direction", async () => {
    mount({ linked_from: REFS.linked_from, links_to: [] });
    const to = await section("Links to");
    expect(await to.findByText("None")).toBeTruthy();
  });

  it("marks a card on both sides, on both sides", async () => {
    mount();
    await screen.findAllByRole("listitem");
    const marks = screen.getAllByRole("img", { name: "Links both ways" });
    expect(marks).toHaveLength(2);
    for (const mark of marks) {
      expect(mark.closest("li")?.textContent).toContain("7");
    }
  });

  it("links each comment on the card that holds it", async () => {
    mount();
    const from = await section("Linked from");
    const fromRow = (await from.findAllByRole("listitem"))[0] as HTMLElement;
    expect(
      within(fromRow)
        .getByRole("link", { name: "comment" })
        .getAttribute("href"),
    ).toBe("/projects/p/issues/5#comment-501");

    const to = await section("Links to");
    const toRow = to.getAllByRole("listitem")[0] as HTMLElement;
    expect(
      within(toRow).getByRole("link", { name: "comment" }).getAttribute("href"),
    ).toBe("/projects/p/issues/16#comment-601");
    expect(toRow.textContent).toContain("comment +2");
    expect(to.getAllByRole("listitem")[1]?.textContent).toContain("body");
  });

  it("does not name a card in a project the reader cannot see", async () => {
    mount();
    const from = await section("Linked from");
    const rows = await from.findAllByRole("listitem");
    expect(rows[1]?.textContent).toContain("a card you cannot see");
  });

  it("closes on a plain click through, not on a modified one", async () => {
    const { onOpenChange } = mount();
    const to = await section("Links to");
    const link = (await to.findAllByRole("link", { name: "comment" }))[0];
    if (!link) throw new Error("no comment link");

    fireEvent.click(link, { button: 0, ctrlKey: true });
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(link, { button: 0 });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("titles each direction with orz's group heading", async () => {
    mount();
    for (const name of ["Linked from", "Links to"]) {
      const heading = (await section(name)).getByRole("heading");
      expect(heading.tagName).toBe("H3");
      expect(heading.getAttribute("data-slot")).toBe("group-heading");
    }
  });

  it("refetches when the card's timeline changes", async () => {
    const { fetch, client } = mount();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    for (const invalidation of invalidationsFor(
      { entity: "timeline", id: 1, action: "created", issue_number: 16 },
      SLUG,
    )) {
      applyInvalidation(client, invalidation);
    }
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });
});

/**
 * The dialog's text on orz's type scale (T-836). Tailwind's own steps
 * (`text-sm` is 14px) sit between orz's, so a row written in one reads a size
 * larger than the issue page around the dialog.
 *
 * What this reads: `references-dialog.tsx` and its sheet, as text. What it
 * cannot see: a class built at run time, one passed in from another file, and
 * whatever `IssueLink` renders inside a row.
 */
const DEFAULT_SCALE = /\btext-(xs|sm|base|lg|[0-9]?xl)\b/g;

function defaultScaleSizes(source: string): string[] {
  return [...source.matchAll(DEFAULT_SCALE)].map(
    (m) => `${source.slice(0, m.index).split("\n").length}: ${m[0]}`,
  );
}

describe("the references dialog's type sizes (T-836)", () => {
  it("finds what it exists to find", () => {
    // A guard that cannot fail is no guard: the lines as they were before.
    expect(
      defaultScaleSizes(
        [
          '<h3 className="mb-1.5 text-sm font-medium">',
          '<p className="text-sm text-muted-foreground">None</p>',
          '<ul className="space-y-1 text-sm">',
          '<span className="ml-auto shrink-0 text-xs text-muted-foreground">',
        ].join("\n"),
      ),
    ).toEqual(["1: text-sm", "2: text-sm", "3: text-sm", "4: text-xs"]);
    expect(
      defaultScaleSizes(
        "text-ui text-ui-sm text-ui-xs text-title text-muted-foreground",
      ),
    ).toEqual([]);
  });

  it("holds none of Tailwind's own sizes", () => {
    for (const file of [
      "components/issue/references-dialog.tsx",
      "css/references-dialog.css",
    ]) {
      const source = readFileSync(resolve(process.cwd(), "src", file), "utf8");
      expect(defaultScaleSizes(source), file).toEqual([]);
    }
  });
});
