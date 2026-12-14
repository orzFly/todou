import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { IssueListItem } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { IssueRow } from "../src/components/issue/issue-row.tsx";
import { CardBesideContext } from "../src/components/shared/card-link.tsx";
import { renderWithProviders } from "./render.tsx";

const item = {
  id: 1,
  number: 7,
  title: "Dig",
  status: { id: 1, name: "Todo", category: "open", color: null },
  labels: [],
  assignees: [],
  blocked_by: [],
  blocks: [],
  open_questions: 2,
  spec_version: 1,
  spec_review_status: "unreviewed",
  unread: false,
  unread_comments: 0,
  updated_at: "2026-12-01T00:00:00Z",
  created_at: "2026-12-01T00:00:00Z",
} as unknown as IssueListItem;

function row(
  props: Partial<Parameters<typeof IssueRow>[0]> = {},
  { beside = false } = {},
) {
  return renderWithProviders(
    <CardBesideContext.Provider value={beside}>
      <ul>
        <IssueRow slug="alpha" issue={item} {...props} />
      </ul>
    </CardBesideContext.Provider>,
  );
}

const title = () => screen.findByRole("link", { name: /Dig/ });

describe("a row's links to its card (T-936, T-963)", () => {
  it("open the card in the row's collection on a click, title and badges alike, from hrefs that name none", async () => {
    const view = row({ from: "inbox" });
    expect((await title()).getAttribute("href")).toBe(
      "/projects/alpha/issues/7",
    );
    expect(
      screen
        .getByRole("link", { name: "2 unanswered question(s)" })
        .getAttribute("href"),
    ).toBe("/projects/alpha/issues/7#unanswered-questions");
    expect(
      screen.getByRole("link", { name: "spec" }).getAttribute("href"),
    ).toBe("/projects/alpha/issues/7/spec");
    view.unmount();

    for (const [name, landing] of [
      [/Dig/, "/projects/alpha/issues/7?from=inbox"],
      [
        "2 unanswered question(s)",
        "/projects/alpha/issues/7?from=inbox#unanswered-questions",
      ],
      ["spec", "/projects/alpha/issues/7/spec?from=inbox"],
    ] as const) {
      const clicked = row({ from: "inbox" });
      fireEvent.click(await screen.findByRole("link", { name }));
      await waitFor(() =>
        expect(clicked.router.state.location.href).toBe(landing),
      );
      clicked.unmount();
    }
  });

  it("say nothing on a page that is not a collection", async () => {
    row();
    expect((await title()).getAttribute("href")).toBe(
      "/projects/alpha/issues/7",
    );
  });

  it("take the open card's place in the history beside it, and add one otherwise", async () => {
    const pushed = row({ from: "list" });
    fireEvent.click(await title());
    await waitFor(() =>
      expect(pushed.router.state.location.pathname).toBe(
        "/projects/alpha/issues/7",
      ),
    );
    expect(pushed.router.history.length).toBe(2);
    expect(pushed.router.state.location.search).toEqual({ from: "list" });
    pushed.unmount();

    const replaced = row({ from: "list" }, { beside: true });
    fireEvent.click(await title());
    await waitFor(() =>
      expect(replaced.router.state.location.pathname).toBe(
        "/projects/alpha/issues/7",
      ),
    );
    expect(replaced.router.history.length).toBe(1);
    expect(replaced.router.state.location.search).toEqual({ from: "list" });
  });

  it("mark the card open beside the collection", async () => {
    row({ from: "list", current: true });
    const link = await title();
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.closest("li")?.hasAttribute("data-current")).toBe(true);
  });
});
