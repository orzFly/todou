import { fireEvent, render, screen, within } from "@testing-library/react";
import {
  CAPABILITIES,
  type CapabilityId,
  can,
  MEMBER_ROLES,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  DISPLAY_ROWS,
  RolePermissionsDialog,
  RolePermissionsTable,
} from "../src/components/shared/role-permissions-table.tsx";

/** The cell of `label` in `role`'s column: "✓" or "—". */
function cell(container: HTMLElement, label: string, role: string): string {
  const found = within(container).getByLabelText(`${label} · ${role}`);
  return found.textContent ?? "";
}

describe("the display rows", () => {
  it("cover every capability exactly once", () => {
    const covered = DISPLAY_ROWS.flatMap((row) => [...row.caps]);
    const catalog = CAPABILITIES.map((cap) => cap.id as CapabilityId);

    expect(
      catalog.filter((id) => !covered.includes(id)),
      "capabilities missing from the table",
    ).toEqual([]);
    expect(
      covered.filter((id) => !catalog.includes(id)),
      "table rows naming capabilities that no longer exist",
    ).toEqual([]);
    expect(new Set(covered).size, "a capability listed in two rows").toBe(
      covered.length,
    );
  });

  // A cell reads ✓ only when every cap in the row is held, so a mixed row
  // would show a guest "—" while the server lets it use half the row (T-788).
  it("are each granted to a guest wholly or not at all", () => {
    const mixed = DISPLAY_ROWS.filter((row) => {
      const held = row.caps.map((cap) => can("guest", cap));
      return held.some(Boolean) && !held.every(Boolean);
    }).map((row) => row.label);
    expect(mixed).toEqual([]);
  });
});

describe("the guest column", () => {
  it("marks every granted cell as reaching only the guest's own issues", () => {
    const { container } = render(<RolePermissionsTable />);
    expect(cell(container, "Open a new issue", "guest")).toBe("✓ †");
    expect(cell(container, "Post a comment", "guest")).toBe("✓ †");
    expect(
      cell(
        container,
        "Browse the project, its issues and their timelines",
        "guest",
      ),
    ).toBe("✓ †");
    expect(cell(container, "Search, and see members", "guest")).toBe("—");
    expect(cell(container, "See the project's insights", "guest")).toBe("—");
    expect(cell(container, "See the project's insights", "reader")).toBe("✓");
  });
});

describe("the rendered table", () => {
  it("has one column per role", () => {
    const { container } = render(<RolePermissionsTable />);
    for (const role of MEMBER_ROLES) {
      expect(within(container).getByText(role)).toBeTruthy();
    }
  });

  // T-763: a group's name heads its own row, for the rows under it, rather
  // than riding in the first of them.
  it("heads each group of rows with a row of its own", () => {
    const { container } = render(<RolePermissionsTable />);
    const bodies = [...container.querySelectorAll("tbody")];
    const names = [...new Set(DISPLAY_ROWS.map((row) => row.group))];
    expect(bodies).toHaveLength(names.length);
    // By selector: happy-dom has no `rows` or `cells` on table elements.
    bodies.forEach((body, i) => {
      const rows = body.querySelectorAll(":scope > tr");
      const head = rows[0]?.querySelector(":scope > *");
      expect(head?.tagName).toBe("TH");
      expect(head?.getAttribute("scope")).toBe("rowgroup");
      expect(head?.getAttribute("colspan")).toBe(
        String(MEMBER_ROLES.length + 1),
      );
      expect(head?.textContent).toBe(names[i]);
      expect(rows).toHaveLength(
        1 + DISPLAY_ROWS.filter((row) => row.group === names[i]).length,
      );
    });
    expect(
      within(container)
        .getByLabelText("Open a new issue · reader")
        .parentElement?.querySelector(":scope > td")?.textContent,
    ).toBe("Open a new issue");
  });

  it("opens issues to a reporter but not to a reader", () => {
    const { container } = render(<RolePermissionsTable />);
    expect(cell(container, "Open a new issue", "reader")).toBe("—");
    expect(cell(container, "Open a new issue", "reporter")).toBe("✓");
    expect(cell(container, "Open a new issue", "writer")).toBe("✓");
  });

  it("keeps triage above the reporter", () => {
    const { container } = render(<RolePermissionsTable />);
    const row = "Change status, assignees and labels";
    expect(cell(container, row, "reporter")).toBe("—");
    expect(cell(container, row, "writer")).toBe("✓");
  });

  it("allows every writer to withdraw specs, but not reporters or readers", () => {
    const { container } = render(<RolePermissionsTable />);
    const row = "Push, withdraw, review and resolve specs";
    expect(cell(container, row, "reader")).toBe("—");
    expect(cell(container, row, "reporter")).toBe("—");
    expect(cell(container, row, "writer")).toBe("✓");
    expect(cell(container, row, "admin")).toBe("✓");
  });

  it("gives the label catalog to a writer", () => {
    const { container } = render(<RolePermissionsTable />);
    const row = "Create, recolor and delete labels";
    expect(cell(container, row, "reporter")).toBe("—");
    expect(cell(container, row, "writer")).toBe("✓");
    expect(cell(container, row, "admin")).toBe("✓");
  });

  // The server lets a writer rewrite anyone's title and body — triaging
  // other people's cards is what an orchestrator does — so only the
  // reporter's cell may claim "your own" (T-650).
  it("marks own-only per role, not per row", () => {
    const { container } = render(<RolePermissionsTable />);
    const edit = "Edit the title and body of an issue";
    expect(cell(container, edit, "reader")).toBe("—");
    expect(cell(container, edit, "reporter")).toBe("✓ *");
    expect(cell(container, edit, "writer")).toBe("✓");
    expect(cell(container, edit, "admin")).toBe("✓");

    const trash = "Move an issue to the trash";
    expect(cell(container, trash, "reporter")).toBe("✓ *");
    expect(cell(container, trash, "writer")).toBe("✓ *");
    expect(cell(container, trash, "admin")).toBe("✓");
  });

  it("reads its roles off the catalog rather than a list of its own", () => {
    const { container } = render(<RolePermissionsTable />);
    // Renaming the project is an admin gate; if the table hardcoded a role
    // per row this is the one that would go stale first.
    expect(cell(container, "Rename or delete the project", "writer")).toBe("—");
    expect(cell(container, "Rename or delete the project", "admin")).toBe("✓");
  });
});

// T-1102: at 390px every role's column was past the right edge, and nothing
// said so. What each width comes to is for a real browser; this holds what the
// layout rests on.
describe("the dialog", () => {
  const open = () => {
    render(<RolePermissionsDialog />);
    fireEvent.click(
      screen.getByRole("button", { name: "What can each role do?" }),
    );
    return within(screen.getByRole("dialog")).getByRole("table");
  };

  it("scrolls the table inside itself, so the roles stay over their marks", () => {
    // Falsifies by: a scroller of the dialog's own round the table, which
    // takes the header away with the rows.
    const table = open();
    expect(table.hasAttribute("data-fill")).toBe(true);
    for (let at = table.parentElement; at; at = at.parentElement) {
      expect(at.className).not.toContain("overflow-y-auto");
      if (at.getAttribute("role") === "dialog") break;
    }
  });

  it("lays a row and the header out over the same five columns", () => {
    const table = open();
    // The width asked about is the table's own room, not the window's.
    expect(table.closest('[class~="@container"]')).not.toBeNull();
    const [head, row] = [
      table.querySelector("thead > tr"),
      table.querySelector("tr[data-min-role]"),
    ];
    const columns = (line: Element | null) =>
      [...(line?.classList ?? [])].filter((c) => c.startsWith("@max-xl:grid"));
    expect(columns(row)).toHaveLength(2);
    expect(columns(row)).toEqual(columns(head));
    for (const line of [head, row]) {
      expect(line?.children).toHaveLength(1 + MEMBER_ROLES.length);
    }
    // What is left over is not in the grid: out of the flow, or a line of
    // its own.
    expect(head?.firstElementChild?.classList).toContain("@max-xl:sr-only");
    expect(row?.firstElementChild?.classList).toContain(
      "@max-xl:col-span-full",
    );
  });
});
