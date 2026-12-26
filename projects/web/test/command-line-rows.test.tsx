import { completionStatus } from "@codemirror/autocomplete";
import { act, render, waitFor } from "@testing-library/react";
import type { Label, Member, Status } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { editorCompletion } from "../src/lib/editor/ref-completion.ts";
import { commandCompletion } from "../src/lib/editor/slash-commands.ts";
import { buildCommandRegistry } from "../src/lib/slash-commands.ts";
import { cmGetValue, cmPressKey, cmType, cmView } from "./cm.ts";

/**
 * The whole `/label` lines a word after the slash finds (T-1000), as the
 * panel draws them. `slash-commands.test.ts` sees which rows the source
 * offers; CodeMirror filters and ranks them only in a real editor, and only
 * there are the command and the chip drawn.
 */

const status = (
  id: number,
  name: string,
  category: "open" | "closed",
  position: number,
): Status => ({
  id,
  name,
  category,
  color: "#6b7280",
  position,
  is_default: position === 0,
  remind_once: false,
});

const LABELS: Label[] = [
  "blocked",
  "urgent",
  "p0",
  "area:cli",
  "area:web",
  "kind:bug",
  "紧急修复",
].map((name, i) => ({ id: 20 + i, name, color: "#123456" }));

const ALICE: Member = {
  user: {
    id: 100,
    login: "alice",
    display_name: "alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  role: "writer",
  created_at: "2026-01-01T00:00:00.000Z",
};

const set = buildCommandRegistry({
  statuses: [
    status(1, "Todo", "open", 0),
    status(2, "Blocked", "open", 1),
    status(3, "Done", "closed", 2),
  ],
  labels: LABELS,
  members: [ALICE],
  me: { id: 100, login: "alice" },
  surface: "comment",
  role: "writer",
});

/**
 * Long enough for upstream's `interactionDelay`, within which Enter accepts
 * nothing so that a fast typist takes no row by accident.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

/** The row as it reads: a whole line's command, then the row's label. */
const lineOf = (li: HTMLLIElement) =>
  [
    li.querySelector(".cm-completionCommand")?.textContent,
    li.querySelector(".cm-completionLabel")?.textContent,
  ]
    .filter((part) => part != null)
    .join(" ");

async function panelFor(text: string, ready: (rows: HTMLLIElement[]) => void) {
  const view = render(
    <MarkdownEditor
      ariaLabel="Comment"
      extensions={editorCompletion([commandCompletion(() => set)])}
    />,
  );
  act(() => cmType(view.container, text));
  await waitFor(() =>
    expect(completionStatus(cmView(view.container).state)).toBe("active"),
  );
  let rows: HTMLLIElement[] = [];
  // React draws each part after CodeMirror has built the row, in a root of
  // its own, so the rows are read again until the parts asked for are there.
  await waitFor(() => {
    rows = [
      ...view.container.querySelectorAll<HTMLLIElement>(
        ".cm-tooltip-autocomplete li",
      ),
    ];
    ready(rows);
  });
  return { view, rows };
}

describe("a whole /label line in the / panel (T-1000)", () => {
  it("comes after every command name", async () => {
    const { rows } = await panelFor("/blo", (rows) => {
      expect(rows.map(lineOf)).toContain("/label blocked");
    });
    expect(lineOf(rows[0] as HTMLLIElement)).toBe("/blocked");
    expect(rows[0]?.querySelector(".cm-completionTarget")).not.toBeNull();
    const first = rows.findIndex((li) =>
      li.classList.contains("cm-completion-line"),
    );
    expect(first).toBeGreaterThan(0);
    expect(
      rows.map((li) => li.classList.contains("cm-completion-line")),
    ).toEqual(rows.map((_, i) => i >= first));
  });

  it("draws its command, then the label as its chip", async () => {
    const chipOf = (row: HTMLLIElement | undefined) =>
      row?.querySelector(".cm-completionFace")?.textContent;
    const find = (rows: HTMLLIElement[]) =>
      rows.find((li) => lineOf(li) === "/label blocked");
    const { rows } = await panelFor("/blo", (rows) => {
      expect(chipOf(find(rows))).toBe("blocked");
    });
    const row = find(rows);
    const command = row?.firstElementChild;
    expect(command?.classList).toContain("cm-completionCommand");
    expect(command?.textContent).toBe("/label");
    // The face's class is what hides the label's text behind the chip.
    expect(row?.classList).toContain("cm-completion-face");
  });

  it("takes the line and its newline on Enter", async () => {
    const { view, rows } = await panelFor("/urg", (rows) => {
      expect(rows.length).toBeGreaterThan(0);
    });
    expect(lineOf(rows[0] as HTMLLIElement)).toBe("/label urgent");
    await settle();
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("/label urgent\n");
    const state = cmView(view.container).state;
    expect(state.doc.lineAt(state.selection.main.head).number).toBe(2);
    expect(state.selection.main.head).toBe(state.doc.line(2).from);
  });
});
