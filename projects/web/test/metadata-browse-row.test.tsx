import { readPart } from "@orz/ui/names";
import { within } from "@testing-library/react";
import type { IssueMetadataEntry } from "@todou/shared";
import { afterEach, describe, expect, it } from "vitest";
import { MetadataBrowse } from "../src/components/issue/metadata-browse.tsx";
import { clippingAncestors } from "./clipping-ancestors.ts";
import { renderWithProviders } from "./render.tsx";
import { NO_BORDER, todouLook } from "./todou-look.ts";

const look = await todouLook();

/** happy-dom's viewport, which is what its `matchMedia` answers from. */
const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const writer = {
  id: 7,
  login: "bot-one",
  display_name: "Toolbot",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

const hourAgo = new Date(Date.now() - 3_600_000).toISOString();

const entry = (
  namespace = "ns",
  key = "key",
  value = "value",
): IssueMetadataEntry => ({
  namespace,
  key,
  value,
  updated_at: hourAgo,
  updated_by: writer,
});

/**
 * Under a router, because the author is a `UserChip` linking to their page;
 * the router mounts asynchronously, so this waits for the table.
 */
async function mount(
  entries: IssueMetadataEntry[],
  canWrite: boolean,
  namespace = "ns",
): Promise<HTMLElement> {
  const view = renderWithProviders(
    <MetadataBrowse
      groups={[{ namespace, entries }]}
      canWrite={canWrite}
      onAddKey={() => {}}
      onDeleteNamespace={() => {}}
      onEditValue={() => {}}
      onDeleteKey={() => {}}
      onAdd={() => {}}
    />,
  );
  await within(view.container).findByTestId(`metadata-group-${namespace}`);
  return view.container;
}

/** What a reader hears: the avatar's initials are `aria-hidden`. */
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent ?? "";
}

/** The first data row of the group, read by cell position. */
const dataRow = (container: HTMLElement): HTMLTableRowElement => {
  const row = container.querySelector(
    '[data-testid="metadata-group-ns"] tr:nth-of-type(2)',
  );
  if (!(row instanceof HTMLTableRowElement)) throw new Error("no data row");
  return row;
};

afterEach(() => happyDom.happyDOM.setViewport({ width: 1024 }));

describe("the metadata browse table", () => {
  it("gives a writable row four cells and a read-only row three with no buttons", async () => {
    // R1. Falsifies by: the current implementation renders 3 cells in both
    // roles (author, age and the buttons share one cell), so the writable
    // count fails first; the read-only "no buttons" half only means
    // something asserted next to its own 3-cell count.
    const wide = dataRow(await mount([entry()], true));
    expect(wide.cells).toHaveLength(4);

    const ro = dataRow(await mount([entry()], false));
    expect(ro.cells).toHaveLength(3);
    expect(ro.querySelectorAll("button")).toHaveLength(0);
  });

  it("keeps the action buttons out of the meta cell", async () => {
    // R2. Falsifies by: the current implementation puts pencil and trash
    // inside the same <td> as the age and the author, so the meta cell
    // holds buttons and the action cell's text carries the author name.
    const row = dataRow(await mount([entry()], true));
    expect(row.cells[2].querySelectorAll("button")).toHaveLength(0);
    expect(row.cells[3].textContent).not.toContain("Toolbot");
    expect(row.cells[3].querySelectorAll("button")).toHaveLength(2);
  });

  it("writes the meta cell as one span, author then age", async () => {
    // R3. Falsifies by: the current implementation renders the age first,
    // with no separator, in two spans — its textContent is "1h agoToolbot".
    const row = dataRow(await mount([entry()], true));
    expect(spoken(row.cells[2])).toBe("Toolbot · 1h ago");
    expect(row.cells[2].children).toHaveLength(1);
    // The author is the user chip, linking to their page (T-765).
    expect(
      row.cells[2].querySelector("a[href='/users/bot-one']")?.textContent,
    ).toContain("Toolbot");
  });

  it("leaves the writer's agent badge under no clip (T-765)", async () => {
    const cell = dataRow(await mount([entry()], true)).cells[2];
    const chip = cell.querySelector("a[href='/users/bot-one']");
    expect(chip?.querySelector("[aria-label='agent']")).not.toBeNull();
    expect(clippingAncestors(chip as Element, cell)).toEqual([]);
  });

  it("keeps colgroup, header and namespace row in step with the data row", async () => {
    // R4. Falsifies by: adding a column to the data row without the rest —
    // the current table has 3 <col>, 3 `th[scope=col]` and a namespace row
    // spanning 3. Under table-fixed a stranded data row with a 3-<col>
    // colgroup leaves the 4th column unconstrained, and every other R
    // would still go green; the colgroup count closes that hole.
    const container = await mount([entry()], true);
    expect(container.querySelectorAll("colgroup col")).toHaveLength(4);
    expect(container.querySelectorAll("thead th[scope=col]")).toHaveLength(4);
    const nsHead = container.querySelector(
      '[data-testid="metadata-group-ns"] th[scope=colgroup]',
    );
    expect(nsHead?.getAttribute("colspan")).toBe("4");

    const ro = await mount([entry()], false);
    expect(ro.querySelectorAll("colgroup col")).toHaveLength(3);
    expect(ro.querySelectorAll("thead th[scope=col]")).toHaveLength(3);
    expect(
      ro
        .querySelector('[data-testid="metadata-group-ns"] th[scope=colgroup]')
        ?.getAttribute("colspan"),
    ).toBe("3");
  });

  it("moves the meta onto the entry's own second row on a narrow viewport", async () => {
    // R5. Falsifies by: the current implementation keeps meta inside the
    // main row at any width, so the main row still has 4 cells and no
    // second <tr> exists. The viewport is set before rendering and never
    // switched back mid-test: happy-dom's `change` bookkeeping misses the
    // match → no-match step (use-media-query.test.ts).
    happyDom.happyDOM.setViewport({ width: 390 });
    const container = await mount([entry()], true);
    const tbody = container.querySelector('[data-testid="metadata-group-ns"]');
    if (!tbody) throw new Error("no group");
    const rows = tbody.querySelectorAll("tr");
    expect(rows).toHaveLength(3); // namespace head, main row, meta row
    const main = rows[1];
    if (!(main instanceof HTMLTableRowElement)) throw new Error("no main row");
    expect(main.cells).toHaveLength(3);
    const metaRow = rows[2];
    expect(spoken(metaRow)).toBe("Toolbot · 1h ago");
    const metaCell = metaRow.querySelector("td");
    expect(metaCell?.getAttribute("colspan")).toBe("3");
  });

  it("renders no second meta row on a wide viewport", async () => {
    // R5's wide half: from `sm` up the meta lives in the main row, and the
    // entry must not grow a second row. Falsifies by: deleting the
    // `!wide` guard around the meta <tr>, which appends one under every
    // entry at any width — the exact symptom this card was opened for.
    // The absence assertion is what catches it; the narrow case above
    // stays green under that mutation, so this half cannot be dropped.
    const container = await mount([entry()], true);
    const tbody = container.querySelector('[data-testid="metadata-group-ns"]');
    expect(tbody?.querySelectorAll("tr")).toHaveLength(2);
  });

  it("shows a long key whole, broken after its separators (T-1103)", async () => {
    // Falsifies by: `truncate` on the key's cell with the rest of the name in
    // a `title`, which a phone has no way to read.
    const key = "last_successful.deployment-id";
    const cell = dataRow(await mount([entry("ns", key)], true)).cells[0];
    expect(cell.textContent).toBe(key);
    expect(cell.className).not.toContain("truncate");
    expect(cell.hasAttribute("title")).toBe(false);
    expect(cell.innerHTML).toBe("last_<wbr>successful.<wbr>deployment-<wbr>id");
  });

  it("caps the key column at a share of the table (T-1103)", async () => {
    // Falsifies by: a width of `ch` alone, which left 36px to the values at
    // 700px. What a share comes to in pixels is for a real browser.
    const container = await mount([entry("ns", "a".repeat(128))], true);
    const table = within(container).getByTestId("metadata-browse-table");
    const column = table.querySelector("col");
    expect(column?.style.getPropertyValue("--longest-key")).toBe("130ch");
    expect(column?.classList).toContain("w-[min(var(--longest-key),30cqi)]");
    // `cqi` is a share of the nearest container, so there has to be one here.
    expect(table.parentElement?.classList).toContain("@container");
  });

  it("breaks a long namespace as it does a key", async () => {
    const container = await mount(
      [entry("ns.of-tools", "key")],
      true,
      "ns.of-tools",
    );
    const head = container.querySelector("th[scope=colgroup]");
    expect(head?.innerHTML).toContain("[ns.<wbr>of-<wbr>tools]");
  });

  it("puts the separator on data rows, not the namespace heading", async () => {
    // R7. Falsifies by: the current data-row cells carry no border-t at
    // all. This pins the declaration only — whether a line is actually
    // painted is geometry, proven in a real browser (B2), not here.
    const container = await mount([entry()], true);
    const row = dataRow(container);
    for (const cell of row.cells) {
      expect(look.on(cell)).toMatchObject({
        ...NO_BORDER,
        ...look.words("border-t"),
      });
    }
    const nsHead = container.querySelector(
      '[data-testid="metadata-group-ns"] th[scope=colgroup]',
    );
    expect(look.on(nsHead as Element)).toMatchObject(NO_BORDER);
  });

  it("draws the namespace's delete at the size of a key's delete (T-764)", async () => {
    // Falsifies by: the namespace delete was a `sm` text-size button with a
    // 14px icon written at the call site, over key deletes that are
    // `icon-xs` with the 12px the button gives. The icon size follows the
    // button's size, so the two have to carry the same one and neither may
    // write its own.
    const container = await mount([entry()], true);
    const ns = within(container).getByRole("button", {
      name: "Delete namespace ns",
    });
    const key = within(container).getByRole("button", {
      name: "Delete ns/key",
    });
    const nsPart = readPart(ns, "button");
    const keyPart = readPart(key, "button");
    expect(nsPart).not.toBeNull();
    expect(keyPart).not.toBeNull();
    expect(nsPart?.size).toBe(keyPart?.size);
    for (const button of [ns, key]) {
      expect(button.querySelector("svg")?.getAttribute("class")).not.toMatch(
        /(^|\s)size-/,
      );
    }
  });
});
