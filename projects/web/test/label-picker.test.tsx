import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { type Label, TodouError } from "@todou/shared";
import { useState } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LabelPicker } from "../src/components/issue/label-picker.tsx";

const LABELS: Label[] = [
  { id: 1, name: "area:web", color: "#3b82f6" },
  { id: 2, name: "area:cli", color: "#0ea5e9" },
  { id: 3, name: "kind:bug", color: "#ef4444" },
  { id: 4, name: "needs-brainstorm", color: "#8b5cf6" },
];

function open(
  props: Partial<Parameters<typeof LabelPicker>[0]> = {},
): ReturnType<typeof render> {
  return render(
    <LabelPicker
      allLabels={LABELS}
      selected={[]}
      onToggle={() => {}}
      trigger={<button type="button">Edit labels</button>}
      defaultOpen
      {...props}
    />,
  );
}

afterEach(() => vi.restoreAllMocks());

const input = () => screen.getByRole("combobox", { name: "Filter labels" });
const list = () => within(screen.getByRole("listbox"));

// Reverse source and selection order independently so neither alphabetical
// sorting nor selected-array order can stand in for a stable partition.
const SNAPSHOT_LABELS = [...LABELS].reverse();

function LabelHarness({
  allLabels = SNAPSHOT_LABELS,
  onCreate,
}: {
  allLabels?: Label[];
  onCreate?: (name: string) => Promise<Label>;
}) {
  const [selected, setSelected] = useState<Label[]>([
    LABELS[1] as Label,
    LABELS[3] as Label,
  ]);
  return (
    <LabelPicker
      allLabels={allLabels}
      selected={selected.map((label) => ({ ...label }))}
      onToggle={(label) =>
        setSelected((current) =>
          current.some((item) => item.id === label.id)
            ? current.filter((item) => item.id !== label.id)
            : [...current, label],
        )
      }
      onCreate={onCreate}
      trigger={<button type="button">Edit labels</button>}
    />
  );
}

const labelNames = () =>
  list()
    .getAllByRole("option")
    .map((row) => row.querySelector("[title]")?.getAttribute("title"));
const labelRow = (name: string) =>
  list().getByTitle(name).closest('[role="option"]') as HTMLElement;
const openLabels = () =>
  fireEvent.click(screen.getByRole("button", { name: "Edit labels" }));
/** A Create row, by the chip it would make. */
const createRow = (name: string) => {
  const row = list()
    .getAllByRole("option")
    .find(
      (option) =>
        option.textContent?.startsWith("Create") &&
        option.querySelector("[title]")?.getAttribute("title") === name,
    );
  if (!row) throw new Error(`no Create row for ${name}`);
  return row;
};

describe("LabelPicker snapshot ordering", () => {
  it("opens selected-first in source order, freezes both toggle directions, and refreshes on reopen", () => {
    render(<LabelHarness />);
    openLabels();
    const initial = ["needs-brainstorm", "area:cli", "kind:bug", "area:web"];
    expect(labelNames()).toEqual(initial);

    fireEvent.click(labelRow("area:web"));
    expect(labelRow("area:web").getAttribute("aria-checked")).toBe("true");
    expect(labelNames()).toEqual(initial);

    fireEvent.click(labelRow("area:web"));
    expect(labelRow("area:web").getAttribute("aria-checked")).toBe("false");
    expect(labelNames()).toEqual(initial);

    fireEvent.click(labelRow("needs-brainstorm"));
    expect(labelRow("needs-brainstorm").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(labelNames()).toEqual(initial);

    fireEvent.click(labelRow("kind:bug"));
    expect(labelRow("kind:bug").getAttribute("aria-checked")).toBe("true");
    expect(labelNames()).toEqual(initial);

    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    openLabels();
    expect(labelNames()).toEqual([
      "kind:bug",
      "area:cli",
      "needs-brainstorm",
      "area:web",
    ]);
  });

  it("keeps the snapshot for fresh selection and same-ID candidate objects while rendering new names", () => {
    const view = render(<LabelHarness />);
    openLabels();
    fireEvent.click(labelRow("needs-brainstorm"));
    fireEvent.click(labelRow("kind:bug"));

    // The harness supplies a new selected array even on a parent-only render.
    view.rerender(<LabelHarness />);
    expect(labelNames()).toEqual([
      "needs-brainstorm",
      "area:cli",
      "kind:bug",
      "area:web",
    ]);

    view.rerender(
      <LabelHarness
        allLabels={SNAPSHOT_LABELS.map((label) => ({
          ...label,
          name: label.id === 3 ? "kind:defect" : label.name,
        }))}
      />,
    );
    expect(labelNames()).toEqual([
      "needs-brainstorm",
      "area:cli",
      "kind:defect",
      "area:web",
    ]);
    expect(labelRow("kind:defect").getAttribute("aria-checked")).toBe("true");
  });

  it("resamples current selection when candidates are added, removed, or replaced", () => {
    const view = render(<LabelHarness />);
    openLabels();
    fireEvent.click(labelRow("needs-brainstorm"));
    fireEvent.click(labelRow("kind:bug"));

    const added: Label = { id: 9, name: "area:docs", color: "#f97316" };
    const refreshed = [added, ...SNAPSHOT_LABELS];
    view.rerender(<LabelHarness allLabels={refreshed} />);
    expect(labelNames()).toEqual([
      "kind:bug",
      "area:cli",
      "area:docs",
      "needs-brainstorm",
      "area:web",
    ]);

    fireEvent.click(labelRow("kind:bug"));
    fireEvent.click(labelRow("area:web"));
    view.rerender(
      <LabelHarness allLabels={refreshed.filter((label) => label.id !== 9)} />,
    );
    expect(labelNames()).toEqual([
      "area:cli",
      "area:web",
      "needs-brainstorm",
      "kind:bug",
    ]);

    fireEvent.click(labelRow("area:cli"));
    fireEvent.click(labelRow("needs-brainstorm"));
    view.rerender(
      <LabelHarness
        allLabels={SNAPSHOT_LABELS.map((label) =>
          label.id === 3 ? added : label,
        )}
      />,
    );
    expect(labelNames()).toEqual([
      "needs-brainstorm",
      "area:web",
      "area:docs",
      "area:cli",
    ]);
  });

  it("refreshes on a query change even when the matching candidate IDs are unchanged", () => {
    render(<LabelHarness />);
    openLabels();
    fireEvent.change(input(), { target: { value: "area:" } });
    expect(labelNames()).toEqual(["area:cli", "area:web"]);
    fireEvent.click(labelRow("area:cli"));
    fireEvent.click(labelRow("area:web"));
    expect(labelNames()).toEqual(["area:cli", "area:web"]);

    fireEvent.change(input(), { target: { value: "AREA:" } });
    expect(labelNames()).toEqual(["area:web", "area:cli"]);
  });

  it("samples fresh selection when returning to a previous query", () => {
    render(<LabelHarness />);
    openLabels();
    fireEvent.change(input(), { target: { value: "area:" } });
    expect(labelNames()).toEqual(["area:cli", "area:web"]);
    fireEvent.click(labelRow("area:cli"));
    fireEvent.click(labelRow("area:web"));
    expect(labelNames()).toEqual(["area:cli", "area:web"]);

    fireEvent.change(input(), { target: { value: "" } });
    expect(labelNames()).toEqual([
      "needs-brainstorm",
      "area:web",
      "kind:bug",
      "area:cli",
    ]);
    fireEvent.change(input(), { target: { value: "area:" } });
    expect(labelNames()).toEqual(["area:web", "area:cli"]);
  });

  it("refreshes after creation clears the query and the new candidate arrives", async () => {
    const created: Label = { id: 9, name: "area:docs", color: "#f97316" };
    const onCreate = vi.fn().mockResolvedValue(created);
    const view = render(<LabelHarness onCreate={onCreate} />);
    openLabels();
    fireEvent.click(labelRow("needs-brainstorm"));
    fireEvent.click(labelRow("kind:bug"));
    fireEvent.change(input(), { target: { value: "area:docs" } });
    fireEvent.click(createRow("area:docs"));
    expect(onCreate).toHaveBeenCalledWith("area:docs");
    await vi.waitFor(() =>
      expect((input() as HTMLInputElement).value).toBe(""),
    );
    expect(labelNames()).toEqual([
      "kind:bug",
      "area:cli",
      "needs-brainstorm",
      "area:web",
    ]);

    view.rerender(
      <LabelHarness
        allLabels={[...SNAPSHOT_LABELS, created]}
        onCreate={onCreate}
      />,
    );
    expect(labelNames()).toEqual([
      "kind:bug",
      "area:cli",
      "area:docs",
      "needs-brainstorm",
      "area:web",
    ]);
    expect(labelRow("area:docs").getAttribute("aria-checked")).toBe("true");
  });
});

describe("LabelPicker filtering", () => {
  it("filters case-insensitively and ignores padding", () => {
    open();
    fireEvent.change(input(), { target: { value: "  WEB " } });
    expect(list().getByTitle("area:web")).toBeTruthy();
    expect(list().queryByTitle("kind:bug")).toBeNull();
  });

  it("renders rows with the prefix outside the value badge", () => {
    open();
    const row = list().getByRole("option", { name: /area:.*web/ });
    expect(within(row).getByText("area:")).toBeTruthy();
    expect(within(row).getByTitle("area:web").textContent).toBe("web");
  });

  it("toggles an existing label on click", () => {
    const onToggle = vi.fn();
    open({ onToggle });
    fireEvent.click(list().getByTitle("kind:bug"));
    expect(onToggle).toHaveBeenCalledWith(LABELS[2]);
  });
});

describe("LabelPicker opening (T-798)", () => {
  it("is a multi-select listbox that opens with no row highlighted", () => {
    const onToggle = vi.fn();
    open({ selected: [LABELS[0] as Label], onToggle });
    expect(
      screen.getByRole("listbox").getAttribute("aria-multiselectable"),
    ).toBe("true");
    // A stray Enter on opening must not write to the card.
    expect(input().getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("keeps the menu and the filter after a toggle", () => {
    const onToggle = vi.fn();
    open({ onToggle });
    fireEvent.change(input(), { target: { value: "area" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onToggle).toHaveBeenCalledWith(LABELS[0]);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect((input() as HTMLInputElement).value).toBe("area");
  });

  it("draws no selected-chip strip above the filter", () => {
    open({ selected: [LABELS[0] as Label, LABELS[1] as Label] });
    expect(screen.queryByLabelText(/^remove /)).toBeNull();
    // The selected ones are rows, first and checked.
    expect(labelNames().slice(0, 2)).toEqual(["area:web", "area:cli"]);
  });
});

describe("LabelPicker near-duplicate guard", () => {
  it("offers the existing label first under Similar label, and creating anyway last", () => {
    open({ onCreate: vi.fn() });
    fireEvent.change(input(), { target: { value: "Area: Web" } });
    const group = screen.getByRole("group", { name: "Similar label" });
    const options = list().getAllByRole("option");
    expect(within(group).getByRole("option")).toBe(options[0]);
    expect(options[0]?.querySelector("[title]")?.getAttribute("title")).toBe(
      "area:web",
    );
    expect(options.at(-1)?.textContent).toBe("Create “Area: Web” anyway");
    // No plain create row beside it.
    expect(
      options.filter((o) => /^Create(?!.*anyway)/.test(o.textContent ?? "")),
    ).toEqual([]);
  });

  it("Enter takes the existing label and clears the filter", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    open({ onToggle, onCreate });
    fireEvent.change(input(), { target: { value: "Area: Web" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onToggle).toHaveBeenCalledWith(LABELS[0]);
    expect(onCreate).not.toHaveBeenCalled();
    expect((input() as HTMLInputElement).value).toBe("");
  });

  it("creates the typed name anyway from the last row", () => {
    const onCreate = vi.fn().mockResolvedValue({
      id: 9,
      name: "Area: Web",
      color: "#f97316",
    });
    open({ onCreate });
    fireEvent.change(input(), { target: { value: "Area: Web" } });
    fireEvent.click(list().getByText("Create “Area: Web” anyway"));
    expect(onCreate).toHaveBeenCalledWith("Area: Web");
  });

  it("an exact name is not a near-duplicate", () => {
    open({ onCreate: vi.fn() });
    fireEvent.change(input(), { target: { value: "area:web" } });
    expect(screen.queryByRole("group", { name: "Similar label" })).toBeNull();
  });
});

describe("LabelPicker creation", () => {
  it("offers the name as typed first, then existing prefixes", () => {
    open({ onCreate: vi.fn() });
    fireEvent.change(input(), { target: { value: "docs" } });
    const options = list().getAllByRole("option");
    expect(options.map((r) => r.textContent?.startsWith("Create"))).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      options.map((r) => r.querySelector("[title]")?.getAttribute("title")),
    ).toEqual(["docs", "area:docs", "kind:docs"]);
  });

  it("puts Enter on the name as typed", () => {
    const onCreate = vi.fn().mockReturnValue(new Promise(() => {}));
    open({ onCreate });
    fireEvent.change(input(), { target: { value: "featrue" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onCreate).toHaveBeenCalledWith("featrue");
  });

  it("creates with the canonicalized name, then applies the result", async () => {
    const created: Label = { id: 9, name: "area:docs", color: "#f97316" };
    const onCreate = vi.fn().mockResolvedValue(created);
    const onToggle = vi.fn();
    open({ onCreate, onToggle });
    fireEvent.change(input(), { target: { value: "  area:docs " } });
    fireEvent.click(createRow("area:docs"));
    expect(onCreate).toHaveBeenCalledWith("area:docs");
    await vi.waitFor(() => expect(onToggle).toHaveBeenCalledWith(created));
    expect((input() as HTMLInputElement).value).toBe("");
  });

  it("disables every row while a create is in flight, and keeps the filter when it fails", async () => {
    let fail: (error: Error) => void = () => {};
    const onCreate = vi.fn(
      () =>
        new Promise<Label>((_, reject) => {
          fail = reject;
        }),
    );
    open({ onCreate });
    fireEvent.change(input(), { target: { value: "a" } });
    fireEvent.click(createRow("a"));
    await vi.waitFor(() =>
      expect(
        list()
          .getAllByRole("option")
          .every((o) => o.getAttribute("aria-disabled") === "true"),
      ).toBe(true),
    );
    fail(new Error("refused"));
    await vi.waitFor(() =>
      expect(
        list()
          .getAllByRole("option")
          .some((o) => o.getAttribute("aria-disabled") === "true"),
      ).toBe(false),
    );
    expect((input() as HTMLInputElement).value).toBe("a");
  });

  it("offers no create affordance at all without onCreate", () => {
    open();
    fireEvent.change(input(), { target: { value: "docs" } });
    expect(list().queryByText(/^Create/)).toBeNull();
    expect(list().getByText("No matching labels")).toBeTruthy();
    fireEvent.change(input(), { target: { value: "Area: Web" } });
    expect(screen.getByRole("group", { name: "Similar label" })).toBeTruthy();
    expect(screen.queryByText(/anyway/)).toBeNull();
  });
});

describe("LabelPicker for a selection (T-775)", () => {
  it("marks labels some of the cards carry as mixed", () => {
    open({ selected: [LABELS[0] as Label], partialIds: [3] });
    expect(labelRow("kind:bug").getAttribute("aria-checked")).toBe("mixed");
    expect(labelRow("area:web").getAttribute("aria-checked")).toBe("true");
    expect(labelRow("area:cli").getAttribute("aria-checked")).toBe("false");
  });

  it("marks nothing mixed outside a selection", () => {
    open({ selected: [LABELS[0] as Label] });
    expect(
      list()
        .getAllByRole("option")
        .filter((o) => o.getAttribute("aria-checked") === "mixed"),
    ).toEqual([]);
  });

  it("opens from outside its trigger", () => {
    const { rerender } = open({ defaultOpen: false, open: false });
    expect(screen.queryByRole("listbox")).toBeNull();
    rerender(
      <LabelPicker
        allLabels={LABELS}
        selected={[]}
        onToggle={() => {}}
        trigger={<button type="button">Edit labels</button>}
        open
      />,
    );
    expect(screen.getByRole("listbox")).toBeTruthy();
  });
});

it("says why a label was not made under the rows, and keeps the name (T-1195)", async () => {
  const failed = vi.spyOn(toast, "error").mockImplementation(() => 0);
  open({
    onCreate: () =>
      Promise.reject(
        new TodouError(422, "validation_failed", "✖ prettified → at name", [
          { path: ["name"], message: "no commas" },
        ]),
      ),
  });
  fireEvent.change(input(), { target: { value: "a,b" } });
  fireEvent.click(createRow("a,b"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Couldn't create the label a,b.no commas",
  );
  expect((input() as HTMLInputElement).value).toBe("a,b");
  expect(failed).not.toHaveBeenCalled();
  fireEvent.change(input(), { target: { value: "ab" } });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("toasts it once the menu is closed", async () => {
  const failed = vi.spyOn(toast, "error").mockImplementation(() => 0);
  let refuse: (error: Error) => void = () => {};
  render(
    <LabelHarness
      onCreate={() =>
        new Promise((_land, no) => {
          refuse = no;
        })
      }
    />,
  );
  openLabels();
  fireEvent.change(input(), { target: { value: "docs" } });
  fireEvent.click(createRow("docs"));
  fireEvent.keyDown(input(), { key: "Escape" });
  await act(async () => refuse(new TypeError("Failed to fetch")));
  expect(failed).toHaveBeenCalledWith("Couldn't create the label docs", {
    description: "Failed to fetch",
  });
});
