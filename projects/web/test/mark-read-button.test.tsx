import { fireEvent, waitFor } from "@testing-library/react";
import type { IssueListItem, IssueListPage } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { clearUnread } from "../src/api/reads.ts";
import { MarkReadButton } from "../src/components/issue/mark-read-button.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast.error).mockClear();
});

const renderButton = (unread: boolean, unreadComments = 0) =>
  renderWithProviders(
    <MarkReadButton
      slug="p"
      number={7}
      unread={unread}
      unreadComments={unreadComments}
    />,
  );

describe("MarkReadButton (T-81)", () => {
  it("wraps the count badge and carries the count into its label", async () => {
    const view = renderButton(true, 3);
    const button = await view.findByRole("button", {
      name: "3 new comments — mark as read",
    });
    expect(button.textContent).toBe("3");
  });

  it("uses the singular for one comment", async () => {
    const view = renderButton(true, 1);
    expect(
      await view.findByRole("button", { name: "1 new comment — mark as read" }),
    ).toBeTruthy();
  });

  it("wraps the dot for event-only activity", async () => {
    const view = renderButton(true);
    expect(
      await view.findByRole("button", {
        name: "new activity — mark as read",
      }),
    ).toBeTruthy();
  });

  it("renders nothing once read", async () => {
    const view = renderButton(false);
    await waitFor(() =>
      expect(view.queryByRole("button", { name: /mark as read/i })).toBeNull(),
    );
  });

  it("fires the PUT and hides itself immediately on click", async () => {
    const spy = vi.spyOn(api, "markIssueRead").mockResolvedValue(undefined);
    const view = renderButton(true, 3);
    fireEvent.click(await view.findByRole("button", { name: /mark as read/i }));
    // Local state hides the marker before the request settles — this is
    // what keeps Load-more rows (whose data lives outside the query
    // cache) in sync.
    expect(view.queryByRole("button", { name: /mark as read/i })).toBeNull();
    await waitFor(() => expect(spy).toHaveBeenCalledWith("p", 7, {}));
  });

  it("brings the marker back and toasts when the request fails", async () => {
    vi.spyOn(api, "markIssueRead").mockRejectedValue(new Error("boom"));
    const view = renderButton(true, 3);
    fireEvent.click(await view.findByRole("button", { name: /mark as read/i }));
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: /mark as read/i }),
      ).toBeTruthy(),
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't mark the issue as read",
      { description: "boom" },
    );
  });

  it("vanishes entirely for weak unread when the preference is off", async () => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <MarkReadButton slug="p" number={7} unread unreadComments={0} />,
      client,
    );
    // Marker AND click target go together — no invisible hoverable button.
    await waitFor(() =>
      expect(view.queryByRole("button", { name: /mark as read/i })).toBeNull(),
    );
  });

  it("keeps the dot for a reminder when the preference is off (T-1001)", async () => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <>
        <MarkReadButton
          slug="p"
          number={7}
          unread
          unreadComments={0}
          reminder
        />
        <MarkReadButton slug="p" number={8} unread unreadComments={0} />
      </>,
      client,
    );
    expect(
      await view.findAllByRole("button", {
        name: "new activity — mark as read",
      }),
    ).toHaveLength(1);
  });

  it("keeps the count badge when the preference is off", async () => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <MarkReadButton slug="p" number={7} unread unreadComments={2} />,
      client,
    );
    expect(
      await view.findByRole("button", {
        name: "2 new comments — mark as read",
      }),
    ).toBeTruthy();
  });

  it("keeps the unblocked badge when the preference is off (T-604, T-935)", async () => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <MarkReadButton
        slug="p"
        number={7}
        unread
        unreadComments={0}
        unblocked
      />,
      client,
    );
    expect(
      await view.findByRole("button", { name: "unblocked — mark as read" }),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /new activity/ })).toBeNull();
  });

  it("draws the unblocked badge in place of the dot (T-935)", async () => {
    const view = renderWithProviders(
      <MarkReadButton
        slug="p"
        number={7}
        unread
        unreadComments={0}
        unblocked
      />,
    );
    const button = await view.findByRole("button", {
      name: "unblocked — mark as read",
    });
    expect(button.getAttribute("title")).toBe("unblocked — mark as read");
    expect(
      partOf(button.querySelector('[data-slot="badge"]'), "badge").intent,
    ).toBe("warning");
    expect(view.getAllByRole("button")).toHaveLength(1);
  });

  it("draws the unblocked badge, then the count, when both are news (T-935)", async () => {
    const view = renderWithProviders(
      <MarkReadButton
        slug="p"
        number={7}
        unread
        unreadComments={2}
        unblocked
      />,
    );
    await view.findByRole("button", { name: "unblocked — mark as read" });
    expect(
      view.getAllByRole("button").map((b) => b.getAttribute("aria-label")),
    ).toEqual(["unblocked — mark as read", "2 new comments — mark as read"]);
  });

  it.each(["unblocked — mark as read", "2 new comments — mark as read"])(
    "marks read once from %s, and both go and come back together (T-935)",
    async (name) => {
      let fail: (error: Error) => void = () => {};
      const spy = vi.spyOn(api, "markIssueRead").mockReturnValue(
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
      );
      const view = renderWithProviders(
        <MarkReadButton
          slug="p"
          number={7}
          unread
          unreadComments={2}
          unblocked
        />,
      );
      fireEvent.click(await view.findByRole("button", { name }));
      expect(view.queryAllByRole("button")).toHaveLength(0);
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      fail(new Error("boom"));
      await waitFor(() =>
        expect(view.queryAllByRole("button")).toHaveLength(2),
      );
      expect(spy).toHaveBeenCalledTimes(1);
    },
  );

  it("refreshes the inbox badge, which no event ever would (T-112)", async () => {
    // Read positions are eventless: neither SSE nor the /activity poll can
    // report them, so the badge only drops if the mutation says so.
    vi.spyOn(api, "markIssueRead").mockResolvedValue(undefined);
    const client = testQueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const view = renderWithProviders(
      <MarkReadButton slug="p" number={7} unread unreadComments={2} />,
      client,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark as read/i }));
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ queryKey: ["inbox"] }),
    );
    expect(spy).toHaveBeenCalledWith({ queryKey: ["issues", "p"] });
  });

  it("does not let the click bubble into row/card handlers", async () => {
    vi.spyOn(api, "markIssueRead").mockResolvedValue(undefined);
    const outer = vi.fn();
    const view = renderWithProviders(
      // biome-ignore lint/a11y/useKeyWithClickEvents: bubbling probe only
      // biome-ignore lint/a11y/noStaticElementInteractions: bubbling probe only
      <div onClick={outer}>
        <MarkReadButton slug="p" number={7} unread unreadComments={2} />
      </div>,
    );
    fireEvent.click(await view.findByRole("button", { name: /mark as read/i }));
    expect(outer).not.toHaveBeenCalled();
  });

  /** Hover and focus show the check, and take the marker out of sight alone. */
  function expectSwap(button: Element, marker: Element, check: Element) {
    expect(look.on(marker).visibility).toBeUndefined();
    expect(look.on(check).display).toBe("none");
    for (const state of [":hover", ":focus-visible"]) {
      const how = { state, at: button };
      expect(look.on(marker, how).visibility).toBe("hidden");
      expect(look.on(marker, how).display).toBe("inline-flex");
      expect(look.on(check, how).display).toBe("block");
    }
  }

  it("keeps the marker in flow while the check shows (T-928)", async () => {
    // happy-dom lays nothing out, so this pins the mechanism instead of the
    // geometry. Taken out of flow on hover, the marker left the button the
    // icon's width and no baseline, and a 99+ button moved sideways.
    const view = renderButton(true, 3);
    const button = await view.findByRole("button", {
      name: "3 new comments — mark as read",
    });
    const marker = button.firstElementChild as HTMLElement;
    const check = button.querySelector("svg") as SVGElement;
    expect(marker.textContent).toBe("3");
    expectSwap(button, marker, check);
    // Out of flow, and placed against the button rather than whatever
    // positioned ancestor lies further up.
    expect(check.classList).toContain("absolute");
    expect(button.classList).toContain("relative");
  });

  it.each([
    [0, "unblocked — mark as read"],
    [2, "2 new comments — mark as read"],
    [0, "new activity — mark as read"],
  ])(
    "keeps every marker in flow while its check shows (T-928, T-935): %s %s",
    async (comments, name) => {
      const view = renderWithProviders(
        <MarkReadButton
          slug="p"
          number={7}
          unread
          unreadComments={comments}
          unblocked={name.startsWith("unblocked")}
        />,
      );
      const button = await view.findByRole("button", { name });
      const marker = button.firstElementChild as HTMLElement;
      const check = button.querySelector(":scope > svg") as SVGElement;
      expectSwap(button, marker, check);
      expect(check.classList).toContain("absolute");
      expect(button.classList).toContain("relative");
      // The same box hovered or not: the swap is paint only.
      expect(button.classList).toContain("min-w-6");
      const height = look.words("h-6").height;
      expect(look.on(button).height).toBe(height);
      expect(look.on(button, { state: ":hover" }).height).toBe(height);
    },
  );
});

describe("clearUnread", () => {
  const item = (number: number, unreadComments: number): IssueListItem => ({
    id: number,
    number,
    title: `issue ${number}`,
    body_preview: null,
    status: {
      id: 1,
      name: "Todo",
      category: "open",
      color: "#000000",
      position: 1,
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
    created_at: "2026-08-12T00:00:00Z",
    updated_at: "2026-08-12T00:00:00Z",
    body_edited_at: null,
    open_questions: 0,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    deleted_at: null,
    deleted_by: null,
    unread: true,
    unread_comments: unreadComments,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    muted: null,
    blocked_by: [],
    blocks: [],
    moves: [],
  });

  it("marks a read row's reminders given in a status that reminds once (T-1001)", () => {
    const backlog = {
      ...item(1, 0).status,
      id: 2,
      name: "Backlog",
      remind_once: true,
    };
    const page: IssueListPage = {
      items: [
        {
          ...item(1, 0),
          status: backlog,
          open_questions: 1,
          spec_version: 1,
          spec_review_status: "unreviewed",
        },
        { ...item(2, 0), status: backlog, open_questions: 1 },
        { ...item(3, 0), open_questions: 1 },
      ],
      next_cursor: null,
    };
    const [read, other, todo] = clearUnread(clearUnread(page, 1), 3).items;
    expect(read).toMatchObject({
      unread: false,
      spec_review_reminded: true,
      questions_reminded: true,
    });
    // Another card in the same status was not read.
    expect(other).toMatchObject({ unread: true, questions_reminded: false });
    expect(todo).toMatchObject({ unread: false, questions_reminded: false });
  });

  it("clears only the matching row, unblocked included (T-935)", () => {
    const page: IssueListPage = {
      items: [
        { ...item(1, 3), unblocked: true },
        { ...item(2, 5), unblocked: true },
      ],
      next_cursor: null,
    };
    const patched = clearUnread(page, 1);
    expect(patched.items[0]).toMatchObject({
      unread: false,
      unread_comments: 0,
      unblocked: false,
    });
    expect(patched.items[1]).toMatchObject({
      unread: true,
      unread_comments: 5,
      unblocked: true,
    });
  });
});
