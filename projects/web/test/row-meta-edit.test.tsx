import {
  Board,
  BoardCard,
  BoardCards,
  BoardColumn,
} from "@orz/ui/components/board";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  IssueListItem,
  IssueListPage,
  Label,
  Member,
  Status,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardColumnQuery } from "../src/api/board.ts";
import { useCardTicks } from "../src/api/issues.ts";
import { api } from "../src/api/queries.ts";
import {
  IssueRow,
  IssueRowAssignees,
  IssueRowLabels,
  IssueRowStatus,
} from "../src/components/issue/issue-row.tsx";
import { BoardCardContent, type CardEdit } from "../src/pages/board.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => vi.restoreAllMocks());

const status: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#000000",
  position: 1,
  is_default: false,
  remind_once: false,
};

const member = (id: number, login: string): Member => ({
  user: {
    id,
    login,
    display_name: login,
    kind: "machine",
    avatar_url: null,
    owner: { id: 1, login: "user" },
  },
  role: "writer",
  created_at: "2026-10-22T00:00:00Z",
});
const MEMBERS = [member(2, "bot-one"), member(3, "newcomer")];

const LABELS: Label[] = [
  { id: 1, name: "area:web", color: "#3b82f6" },
  { id: 2, name: "kind:bug", color: "#ef4444" },
];

const issue: IssueListItem = {
  id: 10,
  number: 1,
  title: "issue 1",
  body_preview: null,
  status,
  author: MEMBERS[0].user,
  assignees: [],
  labels: [],
  created_at: "2026-10-22T00:00:00Z",
  updated_at: "2026-10-22T00:00:00Z",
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
};

const page = (item: IssueListItem): IssueListPage =>
  ({ items: [item], next_cursor: null }) as unknown as IssueListPage;

/** A promise per call, settled by the test. */
function deferredUpdates() {
  const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const spy = vi.spyOn(api, "bulkIssueCommands").mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        pending.push({
          resolve: () => resolve({} as never),
          reject,
        });
      }) as never,
  );
  return { spy, pending };
}

/**
 * What both surfaces do: read the row from the cache, toggle from what it
 * shows. Two clicks before any answer is the open-picker burst (T-533).
 */
function CachedRow({ kind }: { kind: "labels" | "assignees" }) {
  const column = useQuery({
    ...boardColumnQuery("p", 1),
    queryFn: () => new Promise<never>(() => {}),
  });
  const { onToggleLabel, onToggleAssignee } = useCardTicks("p", MEMBERS);
  const row = column.data?.items[0];
  if (!row) return null;
  return (
    <>
      <output>
        {kind === "labels"
          ? row.labels.map((l) => l.name).join(",")
          : row.assignees.map((u) => u.login).join(",")}
      </output>
      {[0, 1].map((i) => (
        <button
          key={i}
          type="button"
          onClick={() =>
            kind === "labels"
              ? onToggleLabel(row, LABELS[i])
              : onToggleAssignee(row, MEMBERS[i].user.id)
          }
        >
          toggle {i}
        </button>
      ))}
    </>
  );
}

function renderCachedRow(kind: "labels" | "assignees") {
  const client = testQueryClient();
  client.setQueryData(boardColumnQuery("p", 1).queryKey, page(issue));
  render(
    <QueryClientProvider client={client}>
      <CachedRow kind={kind} />
    </QueryClientProvider>,
  );
  return client;
}

/** The row's own chips, drawn from the cache, with the picker that ticks them. */
function CachedLabelRow({ allLabels }: { allLabels: Label[] }) {
  const column = useQuery({
    ...boardColumnQuery("p", 1),
    queryFn: () => new Promise<never>(() => {}),
  });
  const { onToggleLabel } = useCardTicks("p", MEMBERS);
  const row = column.data?.items[0];
  if (!row) return null;
  return (
    <span data-testid="row">
      <IssueRowLabels
        issue={row}
        allLabels={allLabels}
        onToggleLabel={(label) => onToggleLabel(row, label)}
      />
    </span>
  );
}

describe("row label/assignee writes are optimistic (T-533)", () => {
  it("a second assignee toggle before the first answers keeps the first", async () => {
    const { spy } = deferredUpdates();
    renderCachedRow("assignees");
    fireEvent.click(screen.getByText("toggle 0"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("toggle 1"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls[1]?.[1]).toEqual({
      numbers: [1],
      commands: [{ type: "assign", user_id: 3 }],
    });
    expect(screen.getByRole("status").textContent).toBe("bot-one,newcomer");
  });

  it("a second label toggle before the first answers keeps the first", async () => {
    const { spy } = deferredUpdates();
    renderCachedRow("labels");
    fireEvent.click(screen.getByText("toggle 0"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("toggle 1"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls[1]?.[1]).toEqual({
      numbers: [1],
      commands: [{ type: "label_add", label_id: 2 }],
    });
    expect(screen.getByRole("status").textContent).toBe("area:web,kind:bug");
  });

  it("draws a label ticked before the write answers in its sorted place (T-996)", async () => {
    const { spy } = deferredUpdates();
    const web = LABELS[0] as Label;
    const urgent: Label = { id: 3, name: "urgent", color: "#f97316" };
    const client = testQueryClient();
    client.setQueryData(
      boardColumnQuery("p", 1).queryKey,
      page({ ...issue, labels: [web] }),
    );
    render(
      <QueryClientProvider client={client}>
        <CachedLabelRow allLabels={[web, urgent]} />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", { name: "Edit labels" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("option", { name: /urgent/ }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    // The cache holds the tick last; only the drawing sorts it.
    expect(
      client
        .getQueryData<IssueListPage>(boardColumnQuery("p", 1).queryKey)
        ?.items[0]?.labels.map((label) => label.id),
    ).toEqual([1, 3]);
    expect(
      [
        ...screen.getByTestId("row").querySelectorAll('[data-slot="badge"]'),
      ].map((n) => n.getAttribute("title")),
    ).toEqual(["urgent", "area:web"]);
  });

  it("puts the row back when the write is refused", async () => {
    const { spy, pending } = deferredUpdates();
    const client = renderCachedRow("assignees");
    fireEvent.click(screen.getByText("toggle 0"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status").textContent).toBe("bot-one");
    await act(async () => pending[0]?.reject(new Error("forbidden")));
    await waitFor(() =>
      expect(
        client.getQueryData<IssueListPage>(boardColumnQuery("p", 1).queryKey)
          ?.items[0]?.assignees,
      ).toEqual([]),
    );
  });

  it("puts back a refused toggle and not the one after it (T-1120)", async () => {
    const { spy, pending } = deferredUpdates();
    renderCachedRow("labels");
    fireEvent.click(screen.getByText("toggle 0"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("toggle 1"));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    await act(async () => pending[1]?.resolve());
    await act(async () => pending[0]?.reject(new Error("forbidden")));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("kind:bug"),
    );
  });
});

const edit = (canTriage: boolean): CardEdit => ({
  slug: "p",
  allLabels: LABELS,
  members: MEMBERS,
  canTriage,
});

describe("board card edit icons (T-533)", () => {
  it("offers both pickers outside the title link", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue} edit={edit(true)} />,
    );
    const title = await view.findByRole("link", { name: "issue 1" });
    expect(title.getAttribute("href")).toBe("/projects/p/issues/1");
    for (const name of ["Edit labels", "Edit assignees"]) {
      const button = view.getByRole("button", { name });
      expect(button.closest("a")).toBeNull();
    }
  });

  const renderOnBoard = (onMove = () => {}) =>
    renderWithProviders(
      <Board
        aria-label="Board"
        columns={[{ id: "todo", items: ["1"] }]}
        onMove={onMove}
      >
        <BoardColumn id="todo">
          <BoardCards>
            <BoardCard id="1">
              <BoardCardContent slug="p" issue={issue} edit={edit(true)} />
            </BoardCard>
          </BoardCards>
        </BoardColumn>
      </Board>,
    );

  // The rules that show the icons read the pointer and the focus off orz's own
  // `BoardCard`, so it is drawn here as orz draws it: with a name written into
  // the markup, orz could rename its part and the icons would never show
  // (T-1081).
  it("shows both icons for a pointer or the focus anywhere on orz's card", async () => {
    const view = renderOnBoard();
    const title = await view.findByRole("link", { name: "issue 1" });
    const card = title.closest("li") as HTMLElement;
    const icons = ["Edit labels", "Edit assignees"].map((name) =>
      view.getByRole("button", { name }),
    );
    const shown = look.words("opacity-100");
    const hidden = look.words("opacity-0");
    for (const icon of icons) {
      expect(look.on(icon)).toMatchObject(hidden);
      expect(look.on(icon, { touch: true })).toMatchObject(shown);
      for (const at of [card, title]) {
        expect(look.on(icon, { state: ":hover", at })).toMatchObject(shown);
      }
      for (const at of [title, ...icons]) {
        expect(look.on(icon, { state: ":focus", at })).toMatchObject(shown);
      }
    }
  });

  it("lifts no card from a press on an icon", async () => {
    const onMove = vi.fn();
    const view = renderOnBoard(onMove);
    const button = await view.findByRole("button", { name: "Edit assignees" });
    const press = {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 10,
      clientY: 10,
    };
    fireEvent.pointerDown(button, press);
    fireEvent.pointerMove(document, { ...press, clientX: 60 });
    expect(document.querySelector("[data-slot=board-ghost]")).toBeNull();
    fireEvent.pointerUp(document, { ...press, buttons: 0, clientX: 60 });
    // The picker still opens from that same press, on the click that ends it.
    fireEvent.click(button);
    await view.findByRole("option", { name: /newcomer/ });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("shows no icons to a viewer the server would refuse", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue} edit={edit(false)} />,
    );
    await view.findByText("issue 1");
    expect(view.queryByRole("button", { name: /^Edit/ })).toBeNull();
  });

  it("leaves a card shown without edit data without icons", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue} />,
    );
    await view.findByText("issue 1");
    expect(view.queryByRole("button", { name: /^Edit/ })).toBeNull();
  });
});

describe("list row assignee picker (T-533)", () => {
  const renderMeta = (onToggleAssignee?: (id: number) => void) =>
    renderWithProviders(
      <ul>
        <IssueRow
          slug="p"
          issue={issue}
          status={
            <IssueRowStatus
              status={status}
              statuses={[status]}
              onStatus={() => {}}
            />
          }
          labels={
            <IssueRowLabels
              issue={issue}
              allLabels={LABELS}
              onToggleLabel={() => {}}
            />
          }
          trailing={
            <IssueRowAssignees
              issue={issue}
              members={MEMBERS}
              onToggleAssignee={onToggleAssignee}
            />
          }
        />
      </ul>,
    );

  it("shows a row's two icons as a board's card does its own (T-1185)", async () => {
    const view = renderMeta(() => {});
    const title = await view.findByRole("link", { name: "issue 1" });
    const row = title.closest("li") as HTMLElement;
    const icons = ["Edit labels", "Edit assignees"].map((name) =>
      view.getByRole("button", { name }),
    );
    const shown = look.words("opacity-100");
    for (const icon of icons) {
      expect(look.on(icon)).toMatchObject(look.words("opacity-0"));
      expect(look.on(icon, { touch: true })).toMatchObject(shown);
      expect(look.on(icon, { state: ":hover", at: row })).toMatchObject(shown);
      for (const at of [title, ...icons]) {
        expect(look.on(icon, { state: ":focus-visible", at })).toMatchObject(
          shown,
        );
      }
      // What a click on the title leaves behind is a focus nobody sees.
      expect(look.on(icon, { state: ":focus", at: title })).toMatchObject(
        look.words("opacity-0"),
      );
    }
  });

  it("reports the picked member, from a button outside the title link", async () => {
    const onToggle = vi.fn();
    const view = renderMeta(onToggle);
    const button = await view.findByRole("button", { name: "Edit assignees" });
    expect(button.closest("a")).toBeNull();
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    fireEvent.click(button);
    fireEvent.click(await view.findByRole("option", { name: /newcomer/ }));
    expect(onToggle).toHaveBeenCalledWith(3);
  });

  // A scroll starts with a finger landing on whatever is under it, and the
  // browser only follows with a click when the finger lifted without moving.
  it("waits for a touch to become a tap before opening (T-596)", async () => {
    const view = renderMeta(() => {});
    const button = await view.findByRole("button", { name: "Edit assignees" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "touch" });
    await act(async () => {});
    expect(view.queryByRole("listbox")).toBeNull();
    fireEvent.click(button);
    await view.findByRole("option", { name: /newcomer/ });
  });

  it("opens the status menu on a tap, not a touch (T-596)", async () => {
    const view = renderMeta(() => {});
    const pill = await view.findByRole("button", { name: "Todo" });
    fireEvent.pointerDown(pill, { button: 0, pointerType: "touch" });
    await act(async () => {});
    expect(view.queryByRole("menu")).toBeNull();
    fireEvent.click(pill);
    await view.findByRole("menuitemradio", { name: /Todo/ });
  });

  it("closes again on a second tap of the trigger (T-596)", async () => {
    const view = renderMeta(() => {});
    const button = await view.findByRole("button", { name: "Edit assignees" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "touch" });
    fireEvent.click(button);
    await view.findByRole("listbox");
    fireEvent.pointerDown(button, { button: 0, pointerType: "touch" });
    fireEvent.click(button);
    await waitFor(() => expect(view.queryByRole("listbox")).toBeNull());
  });

  it("has no assignee picker without a handler", async () => {
    const view = renderMeta(undefined);
    await view.findByText("issue 1");
    expect(view.queryByRole("button", { name: "Edit assignees" })).toBeNull();
    expect(view.getByRole("button", { name: "Edit labels" })).toBeTruthy();
  });
});

/**
 * Both assignee groups are pushed to the right edge, so whatever follows the
 * last avatar moves every avatar inward by its own width. The geometry itself
 * is measured in a real browser on T-536; this pins the order that decides it.
 */
describe("the assignee icon leads the avatars (T-536)", () => {
  const assigned = { ...issue, assignees: [MEMBERS[1].user] };

  const expectLeads = (button: HTMLElement) => {
    const group = button.parentElement;
    expect(group?.childElementCount).toBe(2);
    expect(group?.firstElementChild).toBe(button);
  };

  it("on a list row", async () => {
    const view = renderWithProviders(
      <ul>
        <IssueRow
          slug="p"
          issue={assigned}
          status={
            <IssueRowStatus
              status={status}
              statuses={[status]}
              onStatus={() => {}}
            />
          }
          labels={
            <IssueRowLabels
              issue={assigned}
              allLabels={LABELS}
              onToggleLabel={() => {}}
            />
          }
          trailing={
            <IssueRowAssignees
              issue={assigned}
              members={MEMBERS}
              onToggleAssignee={() => {}}
            />
          }
        />
      </ul>,
    );
    const button = await view.findByRole("button", { name: "Edit assignees" });
    // The icon and the avatar, which closes the row: the status went to the
    // byline's start, behind the ref (T-981).
    expectLeads(button);
    const group = button.parentElement as HTMLElement;
    expect(look.on(group)).toMatchObject(look.words("ml-auto"));
    expect(group.lastElementChild?.textContent).not.toContain(status.name);
    const statusTrigger = view.getByRole("button", { name: status.name });
    expect(group.contains(statusTrigger)).toBe(false);
    const byline = group.parentElement as HTMLElement;
    expect(byline.firstElementChild?.textContent).toBe("#1");
    expect(byline.children[1]?.contains(statusTrigger)).toBe(true);
  });

  it("on a board card", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={assigned} edit={edit(true)} />,
    );
    expectLeads(await view.findByRole("button", { name: "Edit assignees" }));
  });
});
