import { completionStatus } from "@codemirror/autocomplete";
import { act, render, waitFor } from "@testing-library/react";
import type { Status } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { editorCompletion } from "../src/lib/editor/ref-completion.ts";
import { commandCompletion } from "../src/lib/editor/slash-commands.ts";
import { buildCommandRegistry } from "../src/lib/slash-commands.ts";
import { cmType, cmView } from "./cm.ts";

/**
 * The `/` panel's rows in a real editor (T-926): a command that moves the
 * card names its status as the pill, after an arrow, where the detail's
 * words stood. `slash-commands.test.ts` sees which rows carry a status; this
 * sees what the panel draws for them.
 */

const STATUSES: Status[] = [
  {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
    remind_once: false,
  },
  {
    id: 2,
    name: "Next",
    category: "open",
    color: "#8b5cf6",
    position: 1,
    is_default: false,
    remind_once: false,
  },
  {
    id: 3,
    name: "Done",
    category: "closed",
    color: "#22c55e",
    position: 2,
    is_default: false,
    remind_once: false,
  },
];

const set = buildCommandRegistry({
  statuses: STATUSES,
  labels: [],
  members: [],
  me: undefined,
  surface: "comment",
  role: "writer",
});

/** The rows that move the card, each with the status it lands in. */
const MOVES = [
  ["/next", "Next"],
  ["/close", "Done"],
  ["/reopen", "Todo"],
] as const;

async function openPanel(): Promise<Map<string, HTMLLIElement>> {
  const view = render(
    <MarkdownEditor
      ariaLabel="Comment"
      extensions={editorCompletion([commandCompletion(() => set)])}
    />,
  );
  act(() => cmType(view.container, "/"));
  await waitFor(() =>
    expect(completionStatus(cmView(view.container).state)).toBe("active"),
  );
  const rows = new Map<string, HTMLLIElement>();
  await waitFor(() => {
    rows.clear();
    for (const li of view.container.querySelectorAll<HTMLLIElement>(
      ".cm-tooltip-autocomplete li",
    )) {
      const label = li.querySelector(".cm-completionLabel")?.textContent;
      if (label != null) rows.set(label, li);
    }
    // React draws each part after CodeMirror has built the row, in a root
    // of its own, and under load yields between the roots: one row drawn
    // says nothing of the next (T-959's merge saw /reopen still empty).
    for (const [command, status] of MOVES) {
      expect(
        rows.get(command)?.querySelector(".cm-completionTarget")?.textContent,
      ).toBe(`→\u00a0${status}`);
    }
  });
  return rows;
}

/**
 * The row's parts in order. The drawn target is the row's detail, class and
 * all, so it is named before the detail is: CodeMirror's own detail and the
 * drawn one read apart only by that.
 */
const parts = (row: HTMLLIElement | undefined) =>
  [...(row?.children ?? [])]
    .map((child) =>
      ["cm-completionLabel", "cm-completionTarget", "cm-completionDetail"].find(
        (name) => child.classList.contains(name),
      ),
    )
    .filter((name) => name !== undefined);

describe("a status command's row in the / panel (T-926)", () => {
  it("draws the status it moves to as the pill, after an arrow", async () => {
    const rows = await openPanel();
    for (const [command, status] of MOVES) {
      const row = rows.get(command);
      expect(parts(row)).toEqual(["cm-completionLabel", "cm-completionTarget"]);
      const target = row?.querySelector(".cm-completionTarget");
      // It starts and is coloured where every other row's words are.
      expect(target?.classList).toContain("cm-completionDetail");
      expect(target?.textContent).toBe(`→\u00a0${status}`);
      // The pill's dot, in the status's own colour, however the DOM spells it.
      const dot = target?.querySelector<HTMLElement>(".todou-status-pill-dot");
      const expected = document.createElement("span");
      expected.style.backgroundColor =
        STATUSES.find((s) => s.name === status)?.color ?? "";
      expect(expected.style.backgroundColor).not.toBe("");
      expect(dot?.style.backgroundColor).toBe(expected.style.backgroundColor);
    }
  });

  it("leaves a command that moves nothing to its words", async () => {
    const rows = await openPanel();
    for (const [command, detail] of [
      ["/status", "move to a status by name"],
      ["/label", "add a label"],
    ] as const) {
      const row = rows.get(command);
      expect(parts(row)).toEqual(["cm-completionLabel", "cm-completionDetail"]);
      expect(row?.querySelector(".cm-completionDetail")?.textContent).toBe(
        detail,
      );
    }
  });
});
