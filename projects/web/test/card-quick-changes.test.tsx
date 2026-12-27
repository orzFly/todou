/**
 * Several changes to one card, made faster than the server answers: none
 * undoes another, whichever answer comes first and whichever is refused
 * (T-1120).
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Issue, IssueBulkCommand, Label, UserRef } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  happyDom,
  pageIssue,
  pageUser,
  renderIssuePage,
} from "./issue-page.tsx";

const WEB: Label = { id: 1, name: "area:web", color: "#3b82f6" };
const BUG: Label = { id: 2, name: "kind:bug", color: "#ef4444" };
const LABELS = [WEB, BUG];
const alice: UserRef = {
  ...pageUser,
  id: 2,
  login: "alice",
  display_name: "Alice Liu",
};
const PEOPLE = [pageUser, alice];
const STATUSES = ["Todo", "Next", "Done"].map((name, i) => ({
  id: i + 1,
  name,
  category: "open",
  color: "#6b7280",
  position: i,
  is_default: i === 0,
  remind_once: false,
}));

type Write = {
  /** Applies it and answers. */
  land: () => Promise<void>;
  /** Answers that it was not done, and does not do it. */
  refuse: () => Promise<void>;
};

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Card 7, on a server that keeps what it is sent and answers each write when
 * the case says so. It takes a whole set and a single command alike.
 */
function serve(from: { labels?: Label[]; assignees?: UserRef[] } = {}) {
  const server = {
    card: pageIssue(from) as unknown as Issue,
    writes: [] as Write[],
    /** Reads of the card wait for this. */
    reads: Promise.resolve() as Promise<void>,
    labels: () => server.card.labels.map((l) => l.name).sort(),
    people: () => server.card.assignees.map((u) => u.login).sort(),
  };
  const set = (change: Partial<Issue>) => {
    server.card = { ...server.card, ...change };
  };
  const without = <T extends { id: number }>(all: T[], id: number) =>
    all.filter((one) => one.id !== id);
  const run = (command: IssueBulkCommand) => {
    const { labels, assignees } = server.card;
    switch (command.type) {
      case "status":
        return set({
          status: STATUSES.find(
            (s) => s.id === command.status_id,
          ) as Issue["status"],
        });
      case "label_add":
      case "label_remove": {
        const label = LABELS.find((l) => l.id === command.label_id) as Label;
        const rest = without(labels, label.id);
        return set({
          labels: command.type === "label_add" ? [...rest, label] : rest,
        });
      }
      case "assign":
      case "unassign": {
        const user = PEOPLE.find((u) => u.id === command.user_id) as UserRef;
        const rest = without(assignees, user.id);
        return set({
          assignees: command.type === "assign" ? [...rest, user] : rest,
        });
      }
    }
  };
  const apply = (body: {
    status_id?: number;
    label_ids?: number[];
    assignee_ids?: number[];
    commands?: IssueBulkCommand[];
  }) => {
    for (const command of body.commands ?? []) run(command);
    if (body.status_id !== undefined) {
      run({ type: "status", status_id: body.status_id });
    }
    if (body.label_ids !== undefined) {
      set({ labels: LABELS.filter((l) => body.label_ids?.includes(l.id)) });
    }
    if (body.assignee_ids !== undefined) {
      set({
        assignees: PEOPLE.filter((u) => body.assignee_ids?.includes(u.id)),
      });
    }
  };
  const respond = (url: string, init?: RequestInit) => {
    if (url.endsWith("/labels")) return Promise.resolve(answer(LABELS));
    if (url.endsWith("/statuses")) return Promise.resolve(answer(STATUSES));
    if (!/\/issues\/(7|bulk)$/.test(url)) return undefined;
    if (init?.method !== "PATCH" && init?.method !== "POST") {
      return server.reads.then(() => answer(server.card));
    }
    const body = JSON.parse(String(init.body));
    return new Promise<Response>((done) => {
      const reply = (response: Response) => act(async () => done(response));
      server.writes.push({
        land: () => {
          apply(body);
          return reply(answer({ ...server.card, issues: [server.card] }));
        },
        refuse: () =>
          reply(answer({ error: { code: "internal", message: "no" } }, 500)),
      });
    });
  };
  return { server, respond };
}

/** The picker opens on pointerdown; the click is what a mouse sends next. */
function press(button: HTMLElement) {
  fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
  fireEvent.click(button);
}

async function openPage(from: Parameters<typeof serve>[0] = {}, width = 1024) {
  const { server, respond } = serve(from);
  renderIssuePage(width, { ...from, respond });
  if (width < 1024) {
    const title = within(await screen.findByTestId("issue-title-controls"));
    press(title.getByRole("button", { name: "Details" }));
  }
  const sidebar = await screen.findByTestId("issue-sidebar");
  const section = (name: string) =>
    sidebar.querySelector(`[data-sidebar-section="${name}"]`) as HTMLElement;
  return {
    server,
    open: async (name: "labels" | "assignees" | "status") => {
      press(within(section(name)).getByRole("button"));
    },
    /** What the field shows, in its own order. */
    shown: (name: "labels" | "assignees") =>
      (name === "labels"
        ? LABELS.map((l) => l.name)
        : PEOPLE.map((u) => u.display_name)
      ).filter((text) => section(name).textContent?.includes(text)),
    status: () => section("status").textContent,
    /** Ticks one row, and waits until its write is out. */
    tick: async (name: RegExp, writes: number) => {
      fireEvent.click(await screen.findByRole("option", { name }));
      await waitFor(() => expect(server.writes).toHaveLength(writes));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("two ticks before the first is answered (T-1120)", () => {
  it.each([
    ["beside the timeline", 1024],
    ["in a phone's sheet", 390],
  ])("both labels stay on the card, %s", async (_where, width) => {
    const page = await openPage({}, width);
    await page.open("labels");
    await page.tick(/web/, 1);
    await waitFor(() => expect(page.shown("labels")).toEqual(["area:web"]));
    await page.tick(/bug/, 2);
    await page.server.writes[0]?.land();
    await page.server.writes[1]?.land();
    expect(page.server.labels()).toEqual(["area:web", "kind:bug"]);
    await waitFor(() =>
      expect(page.shown("labels")).toEqual(["area:web", "kind:bug"]),
    );
  });

  it("both labels stay when the second is answered first", async () => {
    const page = await openPage();
    await page.open("labels");
    await page.tick(/web/, 1);
    await page.tick(/bug/, 2);
    await page.server.writes[1]?.land();
    await page.server.writes[0]?.land();
    expect(page.server.labels()).toEqual(["area:web", "kind:bug"]);
  });

  it("both people stay on the card", async () => {
    const page = await openPage();
    await page.open("assignees");
    await page.tick(/Alice/, 1);
    await page.tick(/User/, 2);
    await page.server.writes[0]?.land();
    await page.server.writes[1]?.land();
    expect(page.server.people()).toEqual(["alice", "user"]);
    await waitFor(() =>
      expect(page.shown("assignees")).toEqual(["User", "Alice Liu"]),
    );
  });

  it("both people stay, from the button under a phone's title", async () => {
    const { server, respond } = serve({ assignees: [pageUser] });
    renderIssuePage(390, { assignees: [pageUser], respond });
    const title = within(await screen.findByTestId("issue-title-controls"));
    press(title.getByRole("button", { name: /^Assignees/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Alice/ }));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    fireEvent.click(screen.getByRole("option", { name: /User/ }));
    await waitFor(() => expect(server.writes).toHaveLength(2));
    await server.writes[0]?.land();
    await server.writes[1]?.land();
    expect(server.people()).toEqual(["alice"]);
  });

  it("a tick taken back again ends as it was left", async () => {
    const page = await openPage();
    await page.open("labels");
    await page.tick(/web/, 1);
    await waitFor(() => expect(page.shown("labels")).toEqual(["area:web"]));
    fireEvent.click(screen.getByRole("option", { name: /web/ }));
    await waitFor(() => expect(page.shown("labels")).toEqual([]));
    await page.server.writes[0]?.land();
    // The second went out only then, so nothing can bring it in ahead.
    await waitFor(() => expect(page.server.writes).toHaveLength(2));
    await page.server.writes[1]?.land();
    expect(page.server.labels()).toEqual([]);
    await waitFor(() => expect(page.shown("labels")).toEqual([]));
  });
});

describe("one of two ticks refused (T-1120)", () => {
  it.each([
    ["before the other lands", ["refuse", "land"]],
    ["after the other landed", ["land", "refuse"]],
  ] as const)("the first, %s: the second stays", async (_when, [a, b]) => {
    const page = await openPage();
    await page.open("labels");
    await page.tick(/web/, 1);
    await page.tick(/bug/, 2);
    // No read answers, so what is drawn is the page's own doing.
    page.server.reads = new Promise(() => {});
    const [first, second] = page.server.writes;
    if (a === "refuse") await first?.[a]();
    else await second?.[a]();
    await waitFor(() =>
      expect(page.shown("labels")).toEqual(
        a === "refuse" ? ["kind:bug"] : ["area:web", "kind:bug"],
      ),
    );
    if (a === "refuse") await second?.[b]();
    else await first?.[b]();
    await waitFor(() => expect(page.shown("labels")).toEqual(["kind:bug"]));
    expect(page.server.labels()).toEqual(["kind:bug"]);
  });

  it("both: the card is as it was", async () => {
    const page = await openPage({ labels: [WEB] });
    await page.open("labels");
    await page.tick(/web/, 1);
    await page.tick(/bug/, 2);
    page.server.reads = new Promise(() => {});
    await page.server.writes[0]?.refuse();
    await page.server.writes[1]?.refuse();
    await waitFor(() => expect(page.shown("labels")).toEqual(["area:web"]));
    expect(page.server.labels()).toEqual(["area:web"]);
  });
});

describe("two statuses before the first is answered (T-1120)", () => {
  const choose = async (
    page: Awaited<ReturnType<typeof openPage>>,
    name: string,
  ) => {
    await page.open("status");
    fireEvent.click(await screen.findByRole("menuitemradio", { name }));
  };

  it("ends on the second, though the first is refused late", async () => {
    const page = await openPage();
    await choose(page, "Next");
    await waitFor(() => expect(page.status()).toContain("Next"));
    await choose(page, "Done");
    await waitFor(() => expect(page.status()).toContain("Done"));
    page.server.reads = new Promise(() => {});
    await page.server.writes[0]?.refuse();
    expect(page.status()).toContain("Done");
    await waitFor(() => expect(page.server.writes).toHaveLength(2));
    await page.server.writes[1]?.land();
    expect(page.server.card.status.name).toBe("Done");
    expect(page.status()).toContain("Done");
  });

  it("goes back to where it was when both are refused", async () => {
    const page = await openPage();
    await choose(page, "Next");
    await waitFor(() => expect(page.status()).toContain("Next"));
    await choose(page, "Done");
    page.server.reads = new Promise(() => {});
    await page.server.writes[0]?.refuse();
    await waitFor(() => expect(page.server.writes).toHaveLength(2));
    await page.server.writes[1]?.refuse();
    await waitFor(() => expect(page.status()).toContain("Todo"));
  });
});
