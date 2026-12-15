import { QueryObserver } from "@tanstack/react-query";
import type { IssueListItem, Status } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BoardColumnPage,
  boardColumnQuery,
  loadMoreBoardColumn,
} from "../src/api/board.ts";
import { api } from "../src/api/queries.ts";
import { testQueryClient } from "./render.tsx";

afterEach(() => vi.restoreAllMocks());

const STATUS: Status = {
  id: 9,
  name: "Done",
  category: "closed",
  color: "#000000",
  position: 9,
  is_default: false,
  remind_once: false,
};

const card = (n: number): IssueListItem => ({
  id: n,
  number: n,
  title: `issue ${n}`,
  body_preview: null,
  status: STATUS,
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
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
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

/**
 * A status of `total` cards served a hundred at a time. Each cursor names the
 * server's generation as well as the offset, so a request carrying a cursor
 * from before `server.change()` is told apart from one minted afterwards.
 */
function serve(total: number) {
  const server = {
    cards: Array.from({ length: total }, (_, i) => card(i + 1)),
    generation: 0,
    cursors: [] as (string | undefined)[],
    failOn: undefined as string | undefined,
    change() {
      server.generation += 1;
    },
  };
  vi.spyOn(api, "listIssues").mockImplementation(async (_slug, query) => {
    const cursor = (query as { cursor?: string } | undefined)?.cursor;
    server.cursors.push(cursor);
    // A turn of the event loop per request, so a test can land another
    // fetch between two pages of a walk.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (cursor !== undefined && cursor === server.failOn) {
      throw new Error("page refused");
    }
    const offset = cursor === undefined ? 0 : Number(cursor.split(":")[1]);
    const items = server.cards.slice(offset, offset + 100);
    const end = offset + items.length;
    return {
      items,
      next_cursor:
        end < server.cards.length ? `g${server.generation}:${end}` : null,
    };
  });
  return server;
}

/** A client with the column mounted, the way the board holds it. */
async function mount() {
  const client = testQueryClient();
  const options = boardColumnQuery("p", STATUS.id);
  const observer = new QueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => undefined);
  await vi.waitFor(() =>
    expect(client.getQueryData(options.queryKey)).toBeDefined(),
  );
  const data = () =>
    client.getQueryData<BoardColumnPage>(options.queryKey) as BoardColumnPage;
  const settled = () =>
    vi.waitFor(() =>
      expect(client.getQueryState(options.queryKey)?.fetchStatus).toBe("idle"),
    );
  return { client, key: options.queryKey, data, settled, unsubscribe };
}

describe("a board column reads a page at a time (T-813)", () => {
  it("reads one page on its own", async () => {
    const server = serve(250);
    const { data, unsubscribe } = await mount();
    expect(server.cursors).toEqual([undefined]);
    expect(data().items).toHaveLength(100);
    expect(data().pages).toBe(1);
    expect(data().next_cursor).toBe("g0:100");
    unsubscribe();
  });

  it("asks for its first page once across a remount", async () => {
    // StrictMode mounts every effect twice in development: the column's only
    // observer leaves and comes straight back while its first fetch is out.
    const server = serve(250);
    const client = testQueryClient();
    const options = boardColumnQuery("p", STATUS.id);
    const first = new QueryObserver(client, options);
    first.subscribe(() => undefined)();
    const again = new QueryObserver(client, options);
    const unsubscribe = again.subscribe(() => undefined);
    await vi.waitFor(() =>
      expect(client.getQueryState(options.queryKey)?.status).toBe("success"),
    );
    expect(server.cursors).toEqual([undefined]);
    unsubscribe();
  });

  it("asks for the next page alone on Load more", async () => {
    const server = serve(250);
    const { client, data, unsubscribe } = await mount();
    server.cursors.length = 0;
    await loadMoreBoardColumn(client, "p", STATUS.id);
    expect(server.cursors).toEqual(["g0:100"]);
    expect(data().items.map((i) => i.number)).toEqual(
      Array.from({ length: 200 }, (_, i) => i + 1),
    );
    expect(data().pages).toBe(2);
    unsubscribe();
  });

  it("re-reads every page it holds after a change, each cursor from this pass", async () => {
    const server = serve(250);
    const { client, key, data, settled, unsubscribe } = await mount();
    await loadMoreBoardColumn(client, "p", STATUS.id);
    server.change();
    server.cursors.length = 0;
    await client.invalidateQueries({ queryKey: key, exact: true });
    await settled();
    // An old cursor here would be the gap: the pages would no longer join up.
    expect(server.cursors).toEqual([undefined, "g1:100"]);
    expect(data().items).toHaveLength(200);
    expect(data().pages).toBe(2);
    unsubscribe();
  });

  it("keeps a Load more that lands while a change's refetch is out", async () => {
    serve(250);
    const { client, key, data, settled, unsubscribe } = await mount();
    await loadMoreBoardColumn(client, "p", STATUS.id);
    expect(data().pages).toBe(2);
    const refetch = client.invalidateQueries({ queryKey: key, exact: true });
    await loadMoreBoardColumn(client, "p", STATUS.id);
    await refetch;
    await settled();
    expect(data().items).toHaveLength(250);
    expect(data().pages).toBe(3);
    expect(data().next_cursor).toBeNull();
    unsubscribe();
  });

  it("leaves the column as it was when the page fails, and asks for it no more", async () => {
    const server = serve(250);
    const { client, key, data, settled, unsubscribe } = await mount();
    server.failOn = "g0:100";
    await expect(loadMoreBoardColumn(client, "p", STATUS.id)).rejects.toThrow(
      "page refused",
    );
    expect(data().items).toHaveLength(100);
    expect(data().pages).toBe(1);
    server.failOn = undefined;
    server.cursors.length = 0;
    await client.invalidateQueries({ queryKey: key, exact: true });
    await settled();
    expect(server.cursors).toEqual([undefined]);
    unsubscribe();
  });

  it("stops walking once its fetch is cancelled", async () => {
    const server = serve(250);
    const { client, key, settled, unsubscribe } = await mount();
    await loadMoreBoardColumn(client, "p", STATUS.id);
    server.cursors.length = 0;
    void client.invalidateQueries({ queryKey: key, exact: true });
    await vi.waitFor(() => expect(server.cursors).toEqual([undefined]));
    await client.cancelQueries({ queryKey: key, exact: true });
    await settled();
    // Long enough for the walk's second request, had it gone out.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.cursors).toEqual([undefined]);
    unsubscribe();
  });

  it("keeps one copy of a card two pages both carry", async () => {
    const server = serve(150);
    const { client, key, data, settled, unsubscribe } = await mount();
    // Card 100 slides onto the second page as well, the way a card does when
    // something above it leaves between two reads.
    server.cards.splice(100, 0, server.cards[99] as IssueListItem);
    const ids = () => data().items.map((i) => i.id);
    await loadMoreBoardColumn(client, "p", STATUS.id);
    expect(ids()).toHaveLength(new Set(ids()).size);
    expect(ids()).toHaveLength(150);
    // And on a walk from the top, which joins its pages itself.
    await client.invalidateQueries({ queryKey: key, exact: true });
    await settled();
    expect(ids()).toHaveLength(new Set(ids()).size);
    expect(ids()).toHaveLength(150);
    unsubscribe();
  });
});
