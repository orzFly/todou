/**
 * Cards moved out of a long list leave no gap in it (T-1136): the ones past
 * the last row shown are already here, and what is still missing is read.
 */
import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, waitFor } from "@testing-library/react";
import type {
  IssueBulkInput,
  IssueCounts,
  IssueListItem,
  Status,
} from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardColumnQuery, useBoardMove } from "../src/api/board.ts";
import {
  type IssueSearch,
  issueCountsQuery,
  useIssueChangeMutation,
} from "../src/api/issues.ts";
import { api } from "../src/api/queries.ts";
import {
  FlatIssueList,
  GroupedIssueList,
  TrashView,
} from "../src/pages/issue-list.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const status = (id: number, name: string, position: number): Status => ({
  id,
  name,
  category: "open",
  color: "#123456",
  position,
  is_default: false,
  remind_once: false,
});
const NEXT = status(1, "Next", 1);
const TRIAGE = status(2, "Triage", 2);
const STATUSES = [NEXT, TRIAGE];

const card = (number: number, at: Status): IssueListItem => ({
  id: 1000 + number,
  number,
  title: `card ${number}`,
  body_preview: null,
  status: at,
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
  created_at: "2026-12-27T00:00:00Z",
  updated_at: "2026-12-27T00:00:00Z",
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
});

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + i);

type Read = { status?: number; cursor?: string; limit?: number };

/**
 * A project of `triage` cards numbered from 1 and `next` cards from 501, last
 * changed first. A cursor names the card a page ended on, as the server's
 * does: what moved off the top since does not shift what follows it.
 */
function serve({ triage = 0, next = 0 }) {
  let clock = 0;
  const at = new Map<number, number>();
  const server = {
    cards: [
      ...range(1, triage).map((n) => card(n, TRIAGE)),
      ...range(501, next).map((n) => card(n, NEXT)),
    ],
    reads: [] as Read[],
    /** The next write waits for this, then fails if it says so. */
    write: Promise.resolve() as Promise<void>,
    /** Holds a read back, or fails it. */
    onRead: (_: Read) => undefined as Promise<void> | undefined,
    move(numbers: number[], to: Status) {
      clock += 1;
      for (const n of numbers) at.set(n, clock);
      const moved = numbers.map((n) => ({
        ...(server.cards.find((c) => c.number === n) as IssueListItem),
        status: to,
      }));
      server.cards = [
        ...moved.sort((a, b) => b.id - a.id),
        ...server.cards.filter((c) => !numbers.includes(c.number)),
      ];
    },
    in: (at: Status) =>
      server.cards.filter((c) => c.status.id === at.id).map((c) => c.number),
  };
  const place = (c: IssueListItem) => `${at.get(c.number) ?? 0}:${c.number}`;
  vi.spyOn(api, "listIssues").mockImplementation(async (_slug, query = {}) => {
    const { status, cursor, limit } = query as {
      status?: number[];
      cursor?: string;
      limit?: number;
    };
    const read = { status: status?.[0], cursor, limit };
    server.reads.push(read);
    await server.onRead(read);
    const all = server.cards.filter(
      (c) => status === undefined || status.includes(c.status.id),
    );
    const after = (c: IssueListItem) => {
      if (cursor === undefined) return true;
      const [when, number] = cursor.split(":").map(Number) as [number, number];
      const mine = at.get(c.number) ?? 0;
      return mine < when || (mine === when && c.number > number);
    };
    const rest = all.filter(after);
    const items = rest.slice(0, limit ?? 30);
    return {
      items,
      next_cursor:
        items.length < rest.length ? place(items.at(-1) as never) : null,
    };
  });
  vi.spyOn(api, "getIssueCounts").mockImplementation(
    async (): Promise<IssueCounts> => ({
      open: server.cards.length,
      closed: 0,
      by_status: Object.fromEntries(
        STATUSES.map((s) => [String(s.id), server.in(s).length]),
      ),
    }),
  );
  vi.spyOn(api, "updateIssue").mockImplementation((async (
    _slug: string,
    number: number,
    input: { status_id: number },
  ) => {
    await server.write;
    const to = STATUSES.find((s) => s.id === input.status_id) as Status;
    server.move([number], to);
    return { ...server.cards.find((c) => c.number === number), body: "" };
  }) as never);
  vi.spyOn(api, "bulkIssueCommands").mockImplementation((async (
    _slug: string,
    { numbers, commands: [command] }: IssueBulkInput,
  ) => {
    await server.write;
    if (command?.type !== "status") throw new Error("not a status");
    server.move(
      numbers,
      STATUSES.find((s) => s.id === command.status_id) as Status,
    );
  }) as never);
  return server;
}

const deferred = () => {
  let resolve = () => {};
  let reject = (_: Error) => {};
  const promise = new Promise<void>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
};

/** Moves made from elsewhere on the page, as the selection's bar makes them. */
let send: (numbers: number[], to: Status) => Promise<void>;
function Mover() {
  const { mutateAsync } = useIssueChangeMutation();
  send = (issueNumbers, status) =>
    mutateAsync({
      slug: "p",
      issueNumbers,
      change: { kind: "status", status },
    }).then(
      () => undefined,
      () => undefined,
    );
  return null;
}

const props = { slug: "p", statuses: STATUSES, allLabels: [] };

function Grouped({ typed, search }: { typed: string; search: IssueSearch }) {
  const counts = useQuery(issueCountsQuery("p", search)).data;
  return counts === undefined ? null : (
    <GroupedIssueList
      {...props}
      typed={typed}
      search={search}
      counts={counts}
    />
  );
}

async function mount(
  size: { triage?: number; next?: number },
  { flat = false } = {},
) {
  const server = serve(size);
  const client = testQueryClient();
  let type: (typed: string) => void = () => {};
  function List() {
    const [typed, setTyped] = useState("");
    type = setTyped;
    return flat ? (
      <FlatIssueList {...props} typed={typed} search={{ group: "none" }} />
    ) : (
      <Grouped typed={typed} search={{}} />
    );
  }
  const view = renderWithProviders(
    <>
      <Mover />
      <List />
    </>,
    client,
  );
  await view.findByText("card 1");
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0));
  await settled();
  server.reads.length = 0;
  const group = (at: Status) =>
    view.queryByRole("heading", { name: at.name })?.closest("section") ?? null;
  const rows = (at?: Status) =>
    [
      ...((at === undefined
        ? view.container
        : group(at)
      )?.querySelectorAll<HTMLElement>("[data-return-id]") ?? []),
    ].map((row) => Number(row.dataset.returnId) - 1000);
  const foot = (at: Status, name: string) =>
    [...(group(at)?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === name,
    );
  const press = (at: Status, name: string) => {
    const button = foot(at, name);
    if (button === undefined) throw new Error(`no ${name} in ${at.name}`);
    fireEvent.click(button);
  };
  /** How many rows each group had, at every change of the page. */
  const watch = () => {
    const seen = new Set<string>();
    const look = () => seen.add(`${rows(TRIAGE).length}/${rows(NEXT).length}`);
    look();
    const observer = new MutationObserver(look);
    observer.observe(view.container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      look();
      return [...seen];
    };
  };
  return {
    ...view,
    client,
    server,
    settled,
    rows,
    foot,
    press,
    group,
    watch,
    type: (typed: string) => type(typed),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("cards moved out of a group longer than a page", () => {
  it("brings up the one card left before the server has answered", async () => {
    const view = await mount({ triage: 31, next: 2 });
    expect(view.rows(TRIAGE)).toEqual(range(1, 30));
    expect(view.group(TRIAGE)?.textContent).toContain("1 more");
    const write = deferred();
    view.server.write = write.promise;

    await act(async () => void send(range(1, 30), NEXT));
    await waitFor(() => expect(view.rows(TRIAGE)).toEqual([31]));
    expect(view.foot(TRIAGE, "Load more")).toBeUndefined();

    await act(async () => write.resolve());
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual([31]);
    // Every card of it is here, so there is nothing to ask (T-691).
    expect(view.server.reads.map((r) => r.status)).not.toContain(TRIAGE.id);
  });

  it("keeps both groups as long as they were, all the way through", async () => {
    const view = await mount({ triage: 95, next: 45 });
    const seen = view.watch();
    await act(() => send(range(1, 30), NEXT));
    await view.settled();
    expect(seen()).toEqual(["30/30"]);
    expect(view.rows(TRIAGE)).toEqual(range(31, 30));
    expect(view.rows(NEXT)).toEqual(view.server.in(NEXT).slice(0, 30));
    expect(view.group(TRIAGE)?.textContent).toContain("35 more");
    expect(view.group(NEXT)?.textContent).toContain("45 more");
  });

  it("reads only the cards it is short of, and those once", async () => {
    const view = await mount({ triage: 95, next: 2 });
    await act(() => send(range(1, 5), NEXT));
    await view.settled();
    expect(view.server.reads.filter((r) => r.status === TRIAGE.id)).toEqual([
      { status: TRIAGE.id, cursor: "0:60", limit: 5 },
    ]);
  });

  it("puts every card back when the server refuses", async () => {
    const view = await mount({ triage: 95, next: 45 });
    const before = [view.rows(TRIAGE), view.rows(NEXT)];
    const write = deferred();
    view.server.write = write.promise;
    await act(async () => void send(range(1, 30), NEXT));
    await waitFor(() => expect(view.rows(TRIAGE)).toEqual(range(31, 30)));
    await act(async () => write.reject(new Error("no")));
    await view.settled();
    await waitFor(() =>
      expect([view.rows(TRIAGE), view.rows(NEXT)]).toEqual(before),
    );
  });

  it("takes them back as Undo sends them", async () => {
    const view = await mount({ triage: 95, next: 45 });
    await act(() => send(range(1, 30), NEXT));
    await view.settled();
    const seen = view.watch();
    await act(() => send(range(1, 30), TRIAGE));
    await view.settled();
    expect(seen()).toEqual(["30/30"]);
    expect(view.rows(TRIAGE)).toEqual(view.server.in(TRIAGE).slice(0, 30));
    expect(view.rows(NEXT)).toEqual(view.server.in(NEXT).slice(0, 30));
  });

  it("fills up after two moves, one on the heels of the other", async () => {
    const view = await mount({ triage: 200, next: 2 });
    await act(async () => {
      const first = send(range(1, 30), NEXT);
      await Promise.all([first, send(range(31, 30), NEXT)]);
    });
    await view.settled();
    await waitFor(() => expect(view.rows(TRIAGE)).toEqual(range(61, 30)));
  });
});

describe("a read for the missing cards that fails", () => {
  const broken = async () => {
    const view = await mount({ triage: 95, next: 2 });
    view.server.onRead = (read) =>
      read.status === TRIAGE.id ? Promise.reject(new Error("cut")) : undefined;
    await act(() => send(range(1, 5), NEXT));
    await waitFor(() => expect(view.foot(TRIAGE, "Retry")).toBeDefined());
    return view;
  };

  it("says so at the foot, under the rows it leaves alone", async () => {
    const view = await broken();
    expect(view.rows(TRIAGE)).toEqual(range(6, 30));
    expect(view.getAllByText("Couldn't load more.")).toHaveLength(1);
    expect(view.queryByText("Couldn't load this group.")).toBeNull();
    // Nobody asked for it, so it may not take the focus (T-411).
    expect(document.activeElement).toBe(document.body);
  });

  it("is made good by Retry, no deeper than the list was", async () => {
    const view = await broken();
    view.server.onRead = () => undefined;
    view.press(TRIAGE, "Retry");
    await waitFor(() => expect(view.foot(TRIAGE, "Retry")).toBeUndefined());
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual(range(6, 30));
    expect(view.foot(TRIAGE, "Load more")).toBeDefined();
  });

  it("is made good by the next move", async () => {
    const view = await broken();
    view.server.onRead = () => undefined;
    await act(() => send(range(6, 5), NEXT));
    await waitFor(() => expect(view.foot(TRIAGE, "Retry")).toBeUndefined());
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual(range(11, 30));
  });
});

describe("Load more", () => {
  it("shows the page that is here at once, and reads the one after it", async () => {
    const view = await mount({ triage: 200 });
    const read = deferred();
    view.server.onRead = () => read.promise;
    view.press(TRIAGE, "Load more");
    await waitFor(() => expect(view.rows(TRIAGE)).toEqual(range(1, 60)));
    await waitFor(() =>
      expect(view.server.reads).toEqual([
        { status: TRIAGE.id, cursor: "0:60", limit: undefined },
      ]),
    );
    await act(async () => read.resolve());
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual(range(1, 60));
  });

  it("shows the end of the group without a request", async () => {
    const view = await mount({ triage: 45 });
    view.press(TRIAGE, "Load more");
    await waitFor(() => expect(view.rows(TRIAGE)).toEqual(range(1, 45)));
    expect(view.server.reads).toEqual([]);
    expect(view.foot(TRIAGE, "Load more")).toBeUndefined();
  });

  it("keeps the end it showed without a request when the list is read again", async () => {
    const view = await mount({ triage: 75 });
    view.press(TRIAGE, "Load more");
    await view.findByText("card 60");
    await view.settled();
    // Every card is here by now, so this one asks for nothing.
    view.press(TRIAGE, "Load more");
    await view.findByText("card 75");
    await act(async () => {
      await view.client.invalidateQueries({ queryKey: ["issues", "p"] });
    });
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual(range(1, 75));
  });

  it("remembers how deep a list was read while it is shorter than that", async () => {
    const view = await mount({ triage: 95, next: 2 });
    for (const last of [60, 90]) {
      view.press(TRIAGE, "Load more");
      await view.findByText(`card ${last}`);
      await view.settled();
    }
    const reread = async () => {
      await act(async () => {
        await view.client.invalidateQueries({ queryKey: ["issues", "p"] });
      });
      await view.settled();
    };
    view.server.move(range(1, 55), NEXT);
    await reread();
    expect(view.rows(TRIAGE)).toHaveLength(40);
    view.server.move(range(1, 55), TRIAGE);
    await reread();
    expect(view.rows(TRIAGE)).toHaveLength(90);
  });

  it("hands the focus to Retry when what follows the page fails", async () => {
    const view = await mount({ triage: 200 });
    view.server.onRead = () => Promise.reject(new Error("cut"));
    view.foot(TRIAGE, "Load more")?.focus();
    view.press(TRIAGE, "Load more");
    await waitFor(() =>
      expect(document.activeElement).toBe(view.foot(TRIAGE, "Retry")),
    );
    expect(view.rows(TRIAGE)).toEqual(range(1, 60));
    view.server.onRead = () => undefined;
    view.press(TRIAGE, "Retry");
    await waitFor(() => expect(view.foot(TRIAGE, "Load more")).toBeDefined());
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual(range(1, 60));
  });

  it("reads a list that has gone stale from the top", async () => {
    const view = await mount({ triage: 200 });
    // As a hidden tab leaves it: told of a change, and not read again yet.
    view.server.move([150], TRIAGE);
    await act(async () => {
      await view.client.invalidateQueries({
        queryKey: ["issues", "p"],
        refetchType: "none",
      });
    });
    view.press(TRIAGE, "Load more");
    await waitFor(() => expect(view.rows(TRIAGE)).toHaveLength(60));
    await view.settled();
    expect(view.rows(TRIAGE)).toEqual(view.server.in(TRIAGE).slice(0, 60));
  });
});

describe("the cards held past the last row", () => {
  it("never cost a list one more request to read (T-691)", async () => {
    const view = await mount({ triage: 200 });
    for (const last of [60, 90]) {
      view.press(TRIAGE, "Load more");
      await view.findByText(`card ${last}`);
      await view.settled();
    }
    view.server.reads.length = 0;
    await act(async () => {
      await view.client.invalidateQueries({ queryKey: ["issues", "p"] });
    });
    // Ninety shown and thirty behind them would be more than it answers with.
    expect(view.server.reads).toEqual([
      { status: TRIAGE.id, cursor: undefined, limit: 100 },
    ]);
    expect(view.rows(TRIAGE)).toHaveLength(90);
  });

  it("answer the search box before the server does", async () => {
    const view = await mount({ triage: 200 });
    view.server.onRead = () => new Promise(() => {});
    act(() => view.type("card 57"));
    expect(view.rows(TRIAGE)).toEqual([57]);
  });

  it("stay out of a flat list too", async () => {
    const view = await mount({ triage: 95 }, { flat: true });
    expect(view.rows()).toEqual(range(1, 30));
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(view.rows()).toEqual(range(1, 60)));
  });

  it("are not read for the trash, which has no Load more to show them", async () => {
    const server = serve({ triage: 95 });
    const view = renderWithProviders(
      <TrashView slug="p" search={{ deleted: true }} />,
    );
    await view.findByText("card 1");
    expect(server.reads).toEqual([
      { status: undefined, cursor: undefined, limit: undefined },
    ]);
    expect(view.container.querySelectorAll("[data-return-id]")).toHaveLength(
      30,
    );
  });
});

describe("a board column with more behind it", () => {
  const mountBoard = async (triage: number) => {
    const server = serve({ triage, next: 2 });
    const client = testQueryClient();
    let move: ReturnType<typeof useBoardMove>["mutateAsync"];
    const held: { current: number[] } = { current: [] };
    function Columns() {
      held.current =
        useQuery(boardColumnQuery("p", TRIAGE.id)).data?.items.map(
          (i) => i.number,
        ) ?? [];
      useQuery(boardColumnQuery("p", NEXT.id));
      move = useBoardMove().mutateAsync;
      return null;
    }
    renderWithProviders(<Columns />, client);
    const settled = () => waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() => expect(held.current.length).toBeGreaterThan(0));
    await settled();
    server.reads.length = 0;
    await act(async () => {
      await move({ slug: "p", issueNumber: 3, toStatus: NEXT });
    });
    await settled();
    return { server, held };
  };

  it("is read back up to a hundred, for the one card it is short of", async () => {
    const { server, held } = await mountBoard(130);
    expect(held.current).toEqual([1, 2, ...range(4, 98)]);
    expect(server.reads.filter((r) => r.status === TRIAGE.id)).toEqual([
      { status: TRIAGE.id, cursor: "0:100", limit: 1 },
    ]);
  });

  it("is left alone when every card of it is here (T-691)", async () => {
    const { server, held } = await mountBoard(80);
    expect(held.current).toHaveLength(79);
    expect(server.reads.map((r) => r.status)).toEqual([NEXT.id]);
  });
});
