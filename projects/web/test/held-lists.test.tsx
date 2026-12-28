/**
 * A list keeps still while the reader aims at a head of it, or at the marker
 * that reads a card (T-1158): whatever anybody else does to it is drawn when
 * it is let go.
 */
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { act, fireEvent } from "@testing-library/react";
import type { IssueListItem } from "@todou/shared";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdLists, projectLists, whenLetGo } from "../src/api/held-lists.ts";
import {
  type IssuePages,
  LIST_PAGING,
  loadMoreIssues,
  pagedMeta,
  readIssuePages,
} from "../src/api/issue-pages.ts";
import { HOLDS_LIST, STILL_MS, useListHold } from "../src/lib/use-list-hold.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const LIST = ["issues", "p", "counts"] as const;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Everything that is due now, react-query's own notifications included. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(1));

describe("a read of a held list", () => {
  const query = (client: QueryClient, key: readonly unknown[]) => {
    let said = "first";
    const options = {
      queryKey: key,
      queryFn: whenLetGo(async () => said),
    };
    return {
      options,
      say: (next: string) => {
        said = next;
      },
      read: () => void client.fetchQuery({ ...options, staleTime: 0 }),
      now: () => client.getQueryData(key),
    };
  };

  it("is written once the list is let go, with no further request", async () => {
    const client = testQueryClient();
    const counts = query(client, LIST);
    counts.read();
    await settle();
    expect(counts.now()).toBe("first");

    const letGo = holdLists(client, projectLists("p"));
    counts.say("second");
    counts.read();
    await settle();
    expect(counts.now()).toBe("first");

    counts.say("not asked for");
    letGo();
    await settle();
    expect(counts.now()).toBe("second");
  });

  it("is written at once where there is nothing yet, or of another project", async () => {
    const client = testQueryClient();
    const other = query(client, ["issues", "q", "counts"]);
    other.read();
    await settle();
    holdLists(client, projectLists("p"));

    const filtered = query(client, ["issues", "p", { q: "word" }]);
    filtered.read();
    other.say("second");
    other.read();
    await settle();
    expect(filtered.now()).toBe("first");
    expect(other.now()).toBe("second");
  });

  it("leaves what the reader writes meanwhile, and what is read after that", async () => {
    const client = testQueryClient();
    const counts = query(client, LIST);
    counts.read();
    await settle();
    const letGo = holdLists(client, projectLists("p"));
    counts.say("somebody else's");
    counts.read();
    await settle();

    await client.cancelQueries({ queryKey: LIST });
    client.setQueryData(LIST, "mine");
    expect(counts.now()).toBe("mine");
    counts.say("both");
    counts.read();
    await settle();
    expect(counts.now()).toBe("mine");
    letGo();
    await settle();
    expect(counts.now()).toBe("both");
  });
});

describe("a read that fails while the list is held", () => {
  it("says so once it is let go: the notice would push the list down", async () => {
    const client = testQueryClient();
    client.setQueryData(LIST, "first");
    const letGo = holdLists(client, projectLists("p"));
    const failed = vi.fn();
    void client
      .fetchQuery({
        queryKey: LIST,
        queryFn: whenLetGo(() => Promise.reject(new Error("no"))),
        staleTime: 0,
      })
      .catch(failed);
    await settle();
    expect(failed).not.toHaveBeenCalled();
    letGo();
    await settle();
    expect(failed).toHaveBeenCalledOnce();
  });
});

describe("a paged list that is held", () => {
  const card = (id: number) => ({ id, number: id }) as IssueListItem;

  it("reads a further page that is asked for, and keeps a refresh", async () => {
    const client = testQueryClient();
    let cards = Array.from({ length: 100 }, (_, i) => card(i + 1));
    const options = {
      queryKey: ["issues", "p", { group: 1 }],
      meta: pagedMeta(LIST_PAGING),
      queryFn: (context: Parameters<typeof readIssuePages>[0]) =>
        readIssuePages(context, LIST_PAGING, async (cursor, limit) => {
          const from = Number(cursor ?? 0);
          const to = from + limit;
          return {
            items: cards.slice(from, to),
            next_cursor: to < cards.length ? String(to) : null,
          };
        }),
    };
    function List() {
      const page = useQuery(options).data as IssuePages | undefined;
      return <p>{page?.items.map(({ number }) => number).join(" ")}</p>;
    }
    const view = renderWithProviders(<List />, client);
    await settle();
    const rows = () => view.container.textContent?.split(" ") ?? [];
    expect(rows()).toHaveLength(60);

    const letGo = holdLists(client, projectLists("p"));
    void loadMoreIssues(client, options.queryKey);
    await settle();
    expect(rows()).toHaveLength(90);

    cards = [card(200), ...cards];
    void client.invalidateQueries({ queryKey: options.queryKey });
    await settle();
    expect(rows()[0]).toBe("1");
    letGo();
    await settle();
    expect(rows()[0]).toBe("200");
  });
});

describe("what holds a list", () => {
  function List() {
    const root = useRef<HTMLDivElement>(null);
    useListHold(root, projectLists("p"));
    useQuery({ queryKey: LIST, queryFn: () => 0, enabled: false });
    return (
      <div ref={root}>
        <div {...HOLDS_LIST}>
          <button type="button">head</button>
        </div>
        <button type="button">row</button>
      </div>
    );
  }

  /** The list drawn, with a change by somebody else to be seen or not. */
  async function mount() {
    const client = testQueryClient();
    const view = renderWithProviders(<List />, client);
    await settle();
    client.setQueryData(LIST, 0);
    let said = 0;
    /** Whether a change made now is held back. */
    const held = async () => {
      said += 1;
      const now = said;
      void client.fetchQuery({
        queryKey: LIST,
        queryFn: whenLetGo(async () => now),
        staleTime: 0,
      });
      await settle();
      return client.getQueryData(LIST) !== now;
    };
    const drawn = () => client.getQueryData(LIST);
    const head = view.getByText("head");
    const row = view.getByText("row");
    let x = 0;
    const move = (to: Element, pointerType = "mouse") => {
      x += 1;
      fireEvent.pointerOver(to, { pointerType, clientX: x, clientY: 1 });
      fireEvent.pointerMove(to, { pointerType, clientX: x, clientY: 1 });
    };
    /** Something else has come under a mouse that has not moved. */
    const comeUnder = (to: Element) =>
      fireEvent.pointerOver(to, {
        pointerType: "mouse",
        clientX: x,
        clientY: 1,
      });
    return { ...view, held, drawn, head, row, move, comeUnder };
  }

  it("is a mouse on a head, until it goes to a row", async () => {
    const { held, drawn, head, row, move } = await mount();
    move(row);
    expect(await held()).toBe(false);
    move(head);
    expect(await held()).toBe(true);
    move(row);
    await settle();
    expect(drawn()).toBe(2);
    expect(await held()).toBe(false);
  });

  it("is no mouse that has not moved since the list was drawn", async () => {
    const { held, head, move, comeUnder } = await mount();
    comeUnder(head);
    expect(await held()).toBe(false);
    move(head);
    expect(await held()).toBe(true);
  });

  it("is a head that comes under the mouse after a press on another, and not on a row", async () => {
    const { held, head, row, move, comeUnder } = await mount();
    const press = (on: Element) =>
      fireEvent.pointerDown(on, { pointerType: "mouse" });
    move(row);
    press(row);
    comeUnder(head);
    expect(await held()).toBe(false);
    move(head);
    press(head);
    comeUnder(head);
    expect(await held()).toBe(true);
    comeUnder(row);
    await settle();
    expect(await held()).toBe(false);
    // For no longer than one the mouse has moved to.
    comeUnder(head);
    expect(await held()).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(STILL_MS));
    expect(await held()).toBe(false);
  });

  it("lets go of a mouse that lies still, until it moves", async () => {
    const { held, drawn, head, move, comeUnder } = await mount();
    move(head);
    await act(() => vi.advanceTimersByTimeAsync(STILL_MS - 100));
    move(head);
    await act(() => vi.advanceTimersByTimeAsync(STILL_MS - 100));
    expect(await held()).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(drawn()).toBe(1);
    comeUnder(head);
    expect(await held()).toBe(false);
    move(head);
    expect(await held()).toBe(true);
  });

  it("lets go at a key, and not at a modifier held for a click", async () => {
    const { held, head, move } = await mount();
    move(head);
    fireEvent.keyDown(document.body, { key: "Control" });
    expect(await held()).toBe(true);
    fireEvent.keyDown(document.body, { key: "j" });
    await settle();
    expect(await held()).toBe(false);
  });

  it("lets go with the window, and with the list", async () => {
    const { held, drawn, head, move, unmount } = await mount();
    move(head);
    expect(await held()).toBe(true);
    fireEvent.blur(window);
    await settle();
    expect(drawn()).toBe(1);
    move(head);
    expect(await held()).toBe(true);
    unmount();
    await settle();
    expect(drawn()).toBe(2);
  });

  it("is a finger from when it goes down until it has clicked", async () => {
    const { held, drawn, head } = await mount();
    const touch = { pointerType: "touch" };
    fireEvent.pointerOver(head, touch);
    expect(await held()).toBe(false);
    fireEvent.pointerDown(head, touch);
    expect(await held()).toBe(true);
    fireEvent.pointerUp(head, touch);
    expect(drawn()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(drawn()).toBe(2);
    fireEvent.pointerDown(head, touch);
    fireEvent.pointerCancel(head, touch);
    expect(await held()).toBe(false);
  });
});
