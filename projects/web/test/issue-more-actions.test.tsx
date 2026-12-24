import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Issue, ReferenceConfig } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { referenceConfigQuery } from "../src/api/references.ts";
import {
  IssueMoreActions,
  type SidebarAdd,
} from "../src/components/issue/more-actions-menu.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

const SLUG = "p";

const prefixedConfig: ReferenceConfig = {
  format: { prefix: "T", history: [] },
  autolinks: [],
};

const issue = {
  id: 16,
  number: 16,
  title: "the card the menu acts on",
  body_preview: null,
  body: "",
  status: {
    id: 1,
    name: "In Progress",
    category: "open",
    color: "#bf8700",
    position: 2,
    is_default: false,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-28T00:00:00Z",
  updated_at: "2026-08-28T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
} satisfies Issue;

type Options = {
  canMove?: boolean;
  adds?: SidebarAdd[];
  cardActions?: boolean;
  onBeforeDialog?: () => void;
};

/** The suite is offline by default, so both queries here degrade on a 404. */
function render({
  canMove = true,
  adds,
  cardActions,
  onBeforeDialog,
}: Options = {}) {
  const client = testQueryClient();
  client.setQueryData(referenceConfigQuery(SLUG).queryKey, prefixedConfig);
  return renderWithProviders(
    <IssueMoreActions
      slug={SLUG}
      issue={issue}
      canMove={canMove}
      adds={adds}
      cardActions={cardActions}
      onBeforeDialog={onBeforeDialog}
    />,
    client,
  );
}

async function mount(options?: Options) {
  render(options);
  return await screen.findByRole("button", { name: "More actions" });
}

async function openMenu(options?: Options) {
  const trigger = await mount(options);
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
  return trigger;
}

const entry = (name: RegExp) => screen.getByRole("menuitem", { name });

/** The menu top to bottom, a separator as `---`. */
const menuShape = () =>
  [
    ...screen
      .getByRole("menu")
      .querySelectorAll('[role="menuitem"], [role="separator"]'),
  ].map((el) =>
    el.getAttribute("role") === "separator"
      ? "---"
      : (el.getAttribute("aria-label") ?? el.textContent),
  );

const add = (
  key: SidebarAdd["key"],
  label: string,
  onSelect = () => {},
): SidebarAdd => ({ key, text: key, label, onSelect });

describe("the sidebar's ⋯ (T-891)", () => {
  it("holds only the adds, with no separator, when the card's actions are not the viewer's", async () => {
    await openMenu({
      cardActions: false,
      adds: [
        add("blocked-by", "Add a blocked by entry"),
        add("metadata", "Add metadata"),
      ],
    });
    expect(menuShape()).toEqual(["Add a blocked by entry", "Add metadata"]);
    const first = entry(/^Add a blocked by entry$/);
    expect(first.querySelector("svg.lucide-plus")).not.toBeNull();
    expect(first.textContent).toBe("blocked-by");
  });

  it("parts the adds from the card's actions with one separator", async () => {
    await openMenu({ adds: [add("blocks", "Add a blocks entry")] });
    expect(menuShape()).toEqual([
      "Add a blocks entry",
      "---",
      "All references",
      "Move to another project…",
      "---",
      "Move to trash…",
    ]);
  });

  it("draws no ⋯ at all with nothing to put in it", async () => {
    const view = render({ cardActions: false, adds: [] });
    // Something has to have rendered for the absence to mean anything.
    await waitFor(() => expect(view.container).toBeTruthy());
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("closes no sheet for an add, and does for a card action", async () => {
    const onBeforeDialog = vi.fn();
    const onAdd = vi.fn();
    await openMenu({
      onBeforeDialog,
      adds: [add("metadata", "Add metadata", onAdd)],
    });
    fireEvent.click(entry(/^Add metadata$/));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onBeforeDialog).not.toHaveBeenCalled();

    const trigger = screen.getByRole("button", { name: "More actions" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    fireEvent.click(entry(/Move to trash/));
    expect(onBeforeDialog).toHaveBeenCalledTimes(1);
  });

  it("leaves the focus where an add put it, not on ⋯", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      // Focused once the menu has gone, as a picker or dialog mounting after
      // it does. Radix's own hand-back is a task queued as the menu unmounts,
      // so it runs after this one and wins unless it is called off.
      const trigger = await openMenu({
        adds: [
          add("metadata", "Add metadata", () => {
            setTimeout(() => outside.focus(), 0);
          }),
        ],
      });
      fireEvent.click(entry(/^Add metadata$/));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(document.activeElement).toBe(outside);
      expect(document.activeElement).not.toBe(trigger);
    } finally {
      outside.remove();
    }
  });
});

describe("IssueMoreActions", () => {
  it("keeps every entry behind the one trigger", async () => {
    await mount();
    expect(screen.queryByText(/All references/)).toBeNull();
    expect(screen.queryByText(/Move to another project/)).toBeNull();
    expect(screen.queryByText(/Move to trash/)).toBeNull();

    await openMenu();
    expect(entry(/All references/)).toBeTruthy();
    expect(entry(/Move to another project/)).toBeTruthy();
    expect(entry(/Move to trash/)).toBeTruthy();
  });

  it("names the icon-only trigger, under no heading of its own (T-891)", async () => {
    const trigger = await mount();
    // The trigger carries no visible text, so aria-label is its only name.
    expect(trigger.getAttribute("aria-label")).toBe("More actions");
    expect(trigger.textContent).toBe("");
    expect(screen.queryByRole("heading", { name: "More actions" })).toBeNull();
  });

  it("orders the entries and marks the destructive one", async () => {
    await openMenu();
    const entries = screen.getAllByRole("menuitem");
    expect(entries.map((e) => e.textContent)).toEqual([
      "All references",
      "Move to another project…",
      "Move to trash…",
    ]);
    expect(partOf(entries[0], "dropdown-menu-item").variant).toBe("default");
    expect(partOf(entries[1], "dropdown-menu-item").variant).toBe("default");
    expect(partOf(entries[2], "dropdown-menu-item").variant).toBe(
      "destructive",
    );
    // No adds, so nothing above the first entry.
    expect(menuShape()).toEqual([
      "All references",
      "Move to another project…",
      "---",
      "Move to trash…",
    ]);
  });

  // Moving is an admin's (T-626); an author who is only a writer still
  // reaches this menu, for the trash.
  it("leaves the move out for someone who may not move", async () => {
    await openMenu({ canMove: false });
    expect(screen.getAllByRole("menuitem").map((e) => e.textContent)).toEqual([
      "All references",
      "Move to trash…",
    ]);
  });

  it("opens the references dialog from the first entry", async () => {
    await openMenu();
    fireEvent.click(entry(/All references/));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("All references")).toBeTruthy();
  });

  it("opens the move dialog from the second entry", async () => {
    await openMenu();
    fireEvent.click(entry(/Move to another project/));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Move to another project")).toBeTruthy();
  });

  it("opens the trash confirmation, still naming the card", async () => {
    await openMenu();
    fireEvent.click(entry(/Move to trash/));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Move this issue to the trash?"),
    ).toBeTruthy();
    const named = within(dialog).getByText(
      (_, el) =>
        el?.tagName === "STRONG" &&
        el.textContent === "T-16 the card the menu acts on",
    );
    // The ref in monospace, the title in the sentence's own face (T-757).
    expect(
      [...named.querySelectorAll("*")]
        .filter(
          (el) =>
            look.on(el)["font-family"] ===
            look.words("font-mono")["font-family"],
        )
        .map((el) => el.textContent),
    ).toEqual(["T-16"]);
    expect(
      within(dialog).getByRole("button", { name: "Move to trash" }),
    ).toBeTruthy();
  });

  it("returns focus to the trigger when a dialog closes", async () => {
    const trigger = await openMenu();
    fireEvent.click(entry(/Move to trash/));
    await screen.findByRole("dialog");

    fireEvent.keyDown(document, { key: "Escape" });

    // Compare the element itself: `document.activeElement?.something` passes
    // vacuously while focus is nowhere, which is the failure being guarded.
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
