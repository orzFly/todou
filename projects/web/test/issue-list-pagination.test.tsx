import { act, fireEvent, waitFor } from "@testing-library/react";
import type { IssueListItem, IssueListPage, Status } from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueSearch } from "../src/api/issues.ts";
import { FlatIssueList } from "../src/pages/issue-list.tsx";
import { renderWithProviders } from "./render.tsx";

const open: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#123456",
  position: 0,
  is_default: true,
  remind_once: false,
};
const done: Status = {
  id: 2,
  name: "Done",
  category: "closed",
  color: "#654321",
  position: 1,
  is_default: false,
  remind_once: false,
};

function item(id: number, title: string, status: Status): IssueListItem {
  return {
    id,
    number: id,
    title,
    body_preview: null,
    status,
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
    created_at: "2026-08-11T00:00:00Z",
    updated_at: "2026-08-11T00:00:00Z",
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
}

/** `count` titles under one word: "first 1", "first 2" and so on. */
const cards = (word: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${word} ${i + 1}`);

/**
 * Longer than the page shown and the one held in reserve behind it (T-1136),
 * so that a Load more has something to ask the server for.
 */
const LONG = 95;

/**
 * Serves GET /issues, picked by the category asked for, as the server pages:
 * a cursor is a place in the list. Everything else 404s. `on` runs before a
 * read past a list's first one is answered, to hold it or to fail it.
 */
function serve(
  lists: { open: string[]; closed?: string[] },
  on: () => Promise<void> | void = () => {},
) {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://test");
    if (!url.pathname.endsWith("/issues")) {
      return new Response("{}", { status: 404 });
    }
    const query = url.searchParams;
    const closed = query.get("category") === "closed";
    const all = (closed ? lists.closed : lists.open) ?? [];
    const from = Number(query.get("cursor") ?? 0);
    const to = from + Number(query.get("limit") ?? 30);
    if (to > 60) {
      try {
        await on();
      } catch {
        return new Response("{}", { status: 500 });
      }
    }
    const first = (closed ? 1000 : 0) + from + 1;
    const page: IssueListPage = {
      items: all
        .slice(from, to)
        .map((title, i) => item(first + i, title, closed ? done : open)),
      next_cursor: to < all.length ? String(to) : null,
    };
    return new Response(JSON.stringify(page), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const refuse = () => Promise.reject(new Error("no"));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function List({
  search = {},
  typed = "",
}: {
  search?: IssueSearch;
  typed?: string;
}) {
  return (
    <FlatIssueList
      slug="p"
      statuses={[open, done]}
      allLabels={[]}
      search={search}
      typed={typed}
    />
  );
}

function FocusHarness() {
  const [typed, setTyped] = useState("");
  return (
    <>
      <input
        aria-label="search"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
      <List typed={typed} />
    </>
  );
}

/** The list under a filter two buttons switch, closed at first. */
function CategoryHarness() {
  const [category, setCategory] = useState<"closed" | "open">("closed");
  return (
    <>
      <button type="button" onClick={() => setCategory("open")}>
        switch to open
      </button>
      <button type="button" onClick={() => setCategory("closed")}>
        switch to closed
      </button>
      <List search={category === "closed" ? { category: "closed" } : {}} />
    </>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("issue list Load More pagination state", () => {
  it("drops the button at the end instead of reusing page 1's cursor", async () => {
    // T-78: the last fetched page's null next_cursor must not fall back to
    // the first page's cursor — that resurrects the button and re-appends
    // page 2 on every further click, forever.
    serve({ open: cards("first", LONG) });
    const view = renderWithProviders(<List />);
    for (const last of [60, 90, 95]) {
      fireEvent.click(await view.findByText("Load more"));
      await view.findByText(`first ${last}`);
    }
    expect(view.container.querySelectorAll("[data-return-id]")).toHaveLength(
      LONG,
    );
    expect(view.queryByText("Load more")).toBeNull();
  });

  it("keeps loaded rows and replaces Load more after an append failure", async () => {
    serve({ open: cards("first", LONG) }, refuse);
    const view = renderWithProviders(<List />);
    fireEvent.click(await view.findByText("Load more"));

    // The retained row matters: this must be an append failure, not a cold
    // failure that replaces the content already on screen.
    expect(await view.findByText(/Couldn't load more/)).toBeTruthy();
    expect(view.getByText("first 1")).toBeTruthy();
    expect(view.getByText("first 60")).toBeTruthy();
    expect(view.queryByText("Load more")).toBeNull();
    // Said once, at the foot where it was asked for: the pages share one
    // query, whose failure the page's own notice also reads.
    expect(view.queryByText(/Couldn't refresh/)).toBeNull();
    expect(view.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });

  it("recovers a failed append through Retry", async () => {
    let failing = true;
    serve({ open: cards("first", LONG) }, () =>
      failing ? refuse() : undefined,
    );
    const view = renderWithProviders(<List />);
    fireEvent.click(await view.findByText("Load more"));
    expect(await view.findByText(/Couldn't load more/)).toBeTruthy();

    failing = false;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(view.queryByText(/Couldn't load more/)).toBeNull(),
    );
    // The page asked for is up already; the retry is not for another.
    expect(view.queryByText("first 61")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(await view.findByText("first 90")).toBeTruthy();
  });

  it("moves focus to Retry when the append control is replaced", async () => {
    serve({ open: cards("first", LONG) }, refuse);
    const view = renderWithProviders(
      <>
        <button type="button">unrelated action</button>
        <List />
      </>,
    );
    fireEvent.click(await view.findByText("Load more"));
    const retry = await view.findByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);
  });

  it("keeps search focus when an existing failure remounts after narrowing", async () => {
    serve({ open: cards("first", LONG) }, refuse);
    const view = renderWithProviders(<FocusHarness />);
    fireEvent.click(await view.findByText("Load more"));
    const retry = await view.findByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);

    const search = view.getByRole("textbox", { name: "search" });
    search.focus();
    // Both edits happen before a debounced URL update: the list's key stays
    // fixed, while the narrowing gate unmounts and remounts the failure.
    fireEvent.change(search, { target: { value: "f" } });
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(document.activeElement).toBe(search);
  });

  it("does not deliver focus late after the reader leaves an in-flight append", async () => {
    const request = deferred<void>();
    serve({ open: cards("first", LONG) }, () => request.promise.then(refuse));
    const view = renderWithProviders(<FocusHarness />);
    fireEvent.click(await view.findByText("Load more"));
    const search = view.getByRole("textbox", { name: "search" });
    search.focus();
    fireEvent.change(search, { target: { value: "f" } });
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();

    await act(async () => request.resolve());
    fireEvent.change(search, { target: { value: "" } });
    expect(await view.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(view.getByText("first 1")).toBeTruthy();
    expect(document.activeElement).toBe(search);

    // The rejected handoff was consumed. A later ordinary remount must not
    // fire it after focus happens to return to the body.
    fireEvent.change(search, { target: { value: "f" } });
    search.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.change(search, { target: { value: "" } });
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not deliver focus late after the reader leaves an in-flight Retry", async () => {
    let request = Promise.resolve();
    serve({ open: cards("first", LONG) }, () => request.then(refuse));
    const view = renderWithProviders(<FocusHarness />);
    fireEvent.click(await view.findByText("Load more"));
    const retry = await view.findByRole("button", { name: "Retry" });
    expect(document.activeElement).toBe(retry);

    const pendingRetry = deferred<void>();
    request = pendingRetry.promise;
    fireEvent.click(retry);
    const search = view.getByRole("textbox", { name: "search" });
    search.focus();
    fireEvent.change(search, { target: { value: "f" } });
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();

    await act(async () => pendingRetry.resolve());
    fireEvent.change(search, { target: { value: "" } });
    expect(await view.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(view.getByText("first 1")).toBeTruthy();
    expect(document.activeElement).toBe(search);

    // Declining the handoff must still consume it on the Retry path.
    fireEvent.change(search, { target: { value: "f" } });
    search.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.change(search, { target: { value: "" } });
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("clears an append failure when the filter state changes", async () => {
    serve({ closed: cards("done", LONG), open: cards("open", LONG) }, refuse);
    const view = renderWithProviders(<CategoryHarness />);
    fireEvent.click(await view.findByText("Load more"));
    expect(await view.findByText(/Couldn't load more/)).toBeTruthy();

    fireEvent.click(view.getByText("switch to open"));
    await view.findByText("open 1");
    await waitFor(() =>
      expect(view.queryByText(/Couldn't load more/)).toBeNull(),
    );
    expect(view.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("appends an in-flight page only once when Load more is clicked twice", async () => {
    const request = deferred<void>();
    const fetch = serve({ open: cards("first", LONG) }, () => request.promise);
    const view = renderWithProviders(<List />);
    const loadMore = await view.findByText("Load more");
    fetch.mockClear();
    fireEvent.click(loadMore);
    fireEvent.click(loadMore);
    await act(async () => request.resolve());
    await view.findByText("Load more");

    expect(view.getAllByText("first 60")).toHaveLength(1);
    expect(view.queryByText("first 61")).toBeNull();
    const asked = fetch.mock.calls.filter(([url]) =>
      /cursor=/.test(String(url)),
    );
    expect(asked).toHaveLength(1);
  });

  it("discards loaded pages when the filter state changes", async () => {
    // T-78: pages appended under ?category=closed lingered after switching
    // to Open, so Done rows showed in the open list.
    serve({ closed: cards("done", 45), open: cards("open", 1) });
    const view = renderWithProviders(<CategoryHarness />);
    fireEvent.click(await view.findByText("Load more"));
    await view.findByText("done 45");

    fireEvent.click(view.getByText("switch to open"));
    await view.findByText("open 1");
    await waitFor(() => {
      expect(view.queryByText("done 1")).toBeNull();
      expect(view.queryByText("done 45")).toBeNull();
    });
  });

  it("lands a page asked for under one filter in that filter's list alone", async () => {
    const request = deferred<void>();
    serve(
      { closed: cards("done", LONG), open: cards("open", 1) },
      () => request.promise,
    );
    const view = renderWithProviders(<CategoryHarness />);
    fireEvent.click(await view.findByText("Load more"));
    fireEvent.click(view.getByText("switch to open"));
    await view.findByText("open 1");
    await act(async () => request.resolve());

    // Assert the old filter's identity, not just the number of rows:
    // this fixture happens to gain a row when the stale page leaks.
    expect(view.queryByText("done 60")).toBeNull();

    // Back under it, the page the reader asked for is there, and once.
    fireEvent.click(view.getByText("switch to closed"));
    expect(await view.findAllByText("done 60")).toHaveLength(1);
    expect(view.getAllByText("done 1")).toHaveLength(1);
    expect(view.queryByText("open 1")).toBeNull();
  });
});
