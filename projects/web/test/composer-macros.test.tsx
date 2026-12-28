import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Attachment,
  CommandInput,
  Macro,
  Me,
  Member,
  MemberRole,
  SpecInfo,
  Status,
  TimelineItem,
} from "@todou/shared";
import { TodouError } from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueQuery } from "../src/api/issues.ts";
import { macrosQuery, projectMacrosQuery } from "../src/api/macros.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { specQuery } from "../src/api/spec.ts";
import { allCommentsQuery } from "../src/api/timeline.ts";
import { offlineFetch } from "./offline-fetch.ts";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

import {
  Composer,
  joinMacro,
  type Target,
} from "../src/components/timeline/composer.tsx";
import { cmFocus, cmGetValue, cmPasteFiles, cmSetValue, cmView } from "./cm.ts";
import { forgetUnsent } from "./unsent.ts";

/**
 * Macros in the comment box (T-1002): the submit's ▾ and the folded box's ⚡
 * send a macro after whatever the box holds, through the same path a typed
 * draft takes.
 */

beforeEach(() => forgetUnsent(70));

afterEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.restoreAllMocks();
});

const status = (
  id: number,
  name: string,
  category: "open" | "closed",
  position: number,
  is_default = false,
): Status => ({
  id,
  name,
  category,
  color: "#000000",
  position,
  is_default,
  remind_once: false,
});

const ME: Me = {
  id: 100,
  login: "alice",
  display_name: "Alice",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00.000Z",
};
const AGENT = {
  id: 200,
  login: "claude-agent",
  display_name: "Claude Agent",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};
const MEMBERS: Member[] = [
  { user: ME, role: "writer", created_at: "2026-01-01T00:00:00.000Z" },
];
const WITH_NEXT: Status[] = [
  status(1, "Todo", "open", 0, true),
  status(2, "Next", "open", 1),
  status(3, "Done", "closed", 2),
];
const WITHOUT_NEXT = WITH_NEXT.filter((s) => s.name !== "Next");

const macro = (id: number, name: string, body: string): Macro => ({
  id,
  kind: "comment",
  project: null,
  personal: true,
  name,
  title: null,
  body,
  position: id,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
});

const APPROVE_NEXT = macro(
  1,
  "Approve and move to Next",
  "好了好了我知道了\n/approve\n/next",
);
const LOOKS_GOOD = macro(2, "Looks good", "Looks good");
const HIDE_ALL = macro(3, "Hide them all", "/hide-all");

const hiddenComment = (id: number): TimelineItem => ({
  type: "comment",
  id,
  author: ME,
  body: `body ${id}`,
  component: null,
  created_at: "2026-09-08T12:00:00.000Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: "2026-09-08T13:00:00.000Z",
  agent_context: null,
});

const spec = (over: Partial<SpecInfo> = {}): SpecInfo =>
  ({
    current_version: 3,
    current_version_cursor: "c",
    review_status: "unreviewed",
    viewer_review: { user_id: ME.id, approved_in_current_round: false },
    unresolved_comments: 0,
    versions: [{ number: 3, author: AGENT }],
    ...over,
  }) as unknown as SpecInfo;

function mount(
  options: {
    statuses?: Status[];
    onSend?: (body: string, target: Target) => void;
    onSendWithCommands?: (
      body: string,
      commands: CommandInput[],
      target: Target,
    ) => Promise<unknown>;
    macros?: Macro[];
    /** The project's shared ones. */
    shared?: Macro[];
    /** What the reader is here; a writer, unless a case says. */
    role?: MemberRole;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  client.setQueryData(
    statusesQuery("todou").queryKey,
    options.statuses ?? WITH_NEXT,
  );
  client.setQueryData(labelsQuery("todou").queryKey, []);
  client.setQueryData(membersQuery("todou").queryKey, MEMBERS);
  client.setQueryData(meQuery.queryKey, ME);
  client.setQueryData(allCommentsQuery("todou", 7).queryKey, []);
  client.setQueryData(issueQuery("todou", 7).queryKey, {
    number: 7,
    spec_version: 3,
    spec_review_status: "unreviewed",
  } as never);
  client.setQueryData(specQuery("todou", 7).queryKey, spec());
  client.setQueryData(
    macrosQuery.queryKey,
    options.macros ?? [APPROVE_NEXT, LOOKS_GOOD],
  );
  client.setQueryData(
    projectMacrosQuery("todou").queryKey,
    options.shared ?? [],
  );
  const onSend = options.onSend ?? vi.fn();
  const onSendWithCommands =
    options.onSendWithCommands ?? vi.fn(async () => undefined);
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  const view = render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <Composer
          slug="todou"
          viewerRole={options.role ?? "writer"}
          issueNumber={7}
          issueId={70}
          onSend={onSend}
          onSendWithCommands={onSendWithCommands}
        />
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return { ...view, client, onSend, onSendWithCommands };
}

const submitButton = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('button[type="submit"]');

/** Radix opens on pointerdown, not on click. */
async function openMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  return screen.findByRole("menu");
}

/** Types into the box, which unfolds it, and opens the submit's ▾. */
async function typeAndOpen(view: { container: HTMLElement }, text: string) {
  cmFocus(view.container);
  cmSetValue(view.container, text);
  const arrow = await waitFor(() =>
    within(view.container).getByRole("button", { name: "Macros" }),
  );
  return openMenu(arrow);
}

async function pick(menu: HTMLElement, name: string) {
  const item = await within(menu).findByRole("menuitem", { name });
  act(() => {
    fireEvent.click(item);
  });
}

describe("joinMacro", () => {
  it("is the macro alone after an empty draft", () => {
    expect(joinMacro("", "Looks good")).toBe("Looks good");
    expect(joinMacro("  \n", "Looks good")).toBe("Looks good");
  });

  it("tops the draft's end up to one blank line, never more", () => {
    expect(joinMacro("Read it.", "Fine")).toBe("Read it.\n\nFine");
    expect(joinMacro("Read it.\n", "Fine")).toBe("Read it.\n\nFine");
    expect(joinMacro("Read it.\n\n", "Fine")).toBe("Read it.\n\nFine");
  });
});

describe("a macro sent from the submit's ▾", () => {
  it("goes out after the draft, its commands with it, and empties the box", async () => {
    const view = mount();
    const menu = await typeAndOpen(view, "先看了一遍。");
    await pick(menu, "Approve and move to Next");
    await waitFor(() => expect(view.onSendWithCommands).toHaveBeenCalled());
    expect(view.onSendWithCommands).toHaveBeenCalledWith(
      "先看了一遍。\n\n好了好了我知道了",
      [
        { type: "spec_review", verdict: "approve", version: 3 },
        { type: "status", status_id: 2 },
      ],
      { slug: "todou", issueNumber: 7, issueId: 70 },
      "comment",
    );
    await waitFor(() => expect(cmGetValue(view.container)).toBe(""));
    expect(localStorage.length).toBe(0);
  });

  it("sends the macro alone from an empty box", async () => {
    const view = mount();
    const menu = await typeAndOpen(view, "");
    await pick(menu, "Approve and move to Next");
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "好了好了我知道了",
        expect.any(Array),
        expect.any(Object),
        "comment",
      ),
    );
  });

  it("tops the draft's own trailing newlines up to one blank line", async () => {
    for (const draft of ["Read it.\n", "Read it.\n\n"]) {
      const view = mount();
      const menu = await typeAndOpen(view, draft);
      await pick(menu, "Looks good");
      await waitFor(() =>
        expect(view.onSend).toHaveBeenCalledWith(
          "Read it.\n\nLooks good",
          { slug: "todou", issueNumber: 7, issueId: 70 },
          "comment",
        ),
      );
      view.unmount();
    }
  });

  it("takes the draft's staged files along", async () => {
    const shot: Attachment = {
      id: 5,
      filename: "shot.png",
      content_type: "image/png",
      size: 3,
      url: "/api/projects/todou/attachments/5/download/shot.png",
      uploader: ME,
      created_at: "2026-01-01T00:00:00.000Z",
      aliases: [],
    };
    const upload = vi.spyOn(api, "uploadAttachment").mockResolvedValue(shot);
    const view = mount();
    cmFocus(view.container);
    cmSetValue(view.container, "See this");
    act(() => {
      cmView(view.container).dispatch({
        selection: { anchor: "See this".length },
      });
    });
    cmPasteFiles(view.container, [
      new File(["png"], "shot.png", { type: "image/png" }),
    ]);
    const menu = await openMenu(
      await waitFor(() =>
        within(view.container).getByRole("button", { name: "Macros" }),
      ),
    );
    await pick(menu, "Approve and move to Next");
    await waitFor(() => expect(view.onSendWithCommands).toHaveBeenCalled());
    expect(upload).toHaveBeenCalledOnce();
    expect(vi.mocked(view.onSendWithCommands).mock.calls[0]?.[0]).toBe(
      `See this ![shot.png](${shot.url})\n\n好了好了我知道了`,
    );
  });

  it("sends nothing and says which line fails, leaving the draft as typed", async () => {
    // Each does by itself; the two together are more than a message holds.
    const view = mount();
    const menu = await typeAndOpen(view, "/approve");
    await pick(menu, "Approve and move to Next");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Couldn\'t run "Approve and move to Next"',
        { description: "/approve: one spec review per message" },
      ),
    );
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
    expect(view.onSend).not.toHaveBeenCalled();
    expect(cmGetValue(view.container)).toBe("/approve");
    // Nothing in the box is marked: the line that failed is not in it.
    expect(view.container.querySelector(".cm-command-broken")).toBeNull();
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  // T-1188: said before the press, where the press used to be the way to
  // find out.
  const greyed = async (view: ReturnType<typeof mount>, reason: string) => {
    const menu = await typeAndOpen(view, "先看了一遍。");
    const item = within(menu).getByRole("menuitem", {
      name: "Approve and move to Next",
    });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(item.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(`${reason} ${APPROVE_NEXT.body}`);
    fireEvent.click(item);
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
    expect(view.onSend).not.toHaveBeenCalled();
    expect(cmGetValue(view.container)).toBe("先看了一遍。");
    // The rest of the menu goes on.
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Looks good" })
        .hasAttribute("aria-disabled"),
    ).toBe(false);
  };

  it("greys a macro whose command this project does not have", () =>
    greyed(mount({ statuses: WITHOUT_NEXT }), "/next: no such command here"));

  it("greys one whose verdict the spec's rules refuse", async () => {
    const view = mount();
    view.client.setQueryData(
      specQuery("todou", 7).queryKey,
      spec({ versions: [{ number: 3, author: ME }] } as never),
    );
    await greyed(view, "/approve: v3 was pushed by you");
  });

  it("greys one that needs a spec on a card with none, naming it once (T-1013)", async () => {
    const view = mount();
    view.client.setQueryData(issueQuery("todou", 7).queryKey, {
      number: 7,
      spec_version: null,
      spec_review_status: null,
    } as never);
    await greyed(view, "/approve: this card has no spec");
  });

  const previews = () =>
    [...document.querySelectorAll('[data-slot="hover-card-content"]')].map(
      (card) => [...card.children].map((part) => part.textContent),
    );

  it("previews the one the arrows are on, as it is written (T-1188)", async () => {
    const view = mount();
    const menu = await typeAndOpen(view, "");
    expect(previews()).toEqual([]);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    await waitFor(() => expect(previews()).toEqual([[APPROVE_NEXT.body]]));
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
    await waitFor(() => expect(previews()).toEqual([["Looks good"]]));
  });

  describe("held by a finger (T-1188)", () => {
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());
    const finger = {
      button: 0,
      pointerType: "touch",
      clientX: 50,
      clientY: 50,
    };
    const looksGood = async (view: ReturnType<typeof mount>) =>
      within(await typeAndOpen(view, "")).getByRole("menuitem", {
        name: "Looks good",
      });
    const hold = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const lift = (item: HTMLElement) => {
      fireEvent.pointerUp(item, finger);
      fireEvent.click(item);
    };

    it("is previewed, and not sent as the finger lifts", async () => {
      const view = mount();
      const item = await looksGood(view);
      fireEvent.pointerDown(item, finger);
      await hold(600);
      expect(previews()).toEqual([["Looks good"]]);
      lift(item);
      expect(view.onSend).not.toHaveBeenCalled();
      expect(screen.getByRole("menu")).toBeTruthy();
      // The next tap is a tap.
      fireEvent.pointerDown(item, finger);
      lift(item);
      await waitFor(() => expect(view.onSend).toHaveBeenCalledOnce());
    });

    it("is left alone by one that slides, to scroll the menu", async () => {
      const item = await looksGood(mount());
      fireEvent.pointerDown(item, finger);
      fireEvent.pointerMove(item, { ...finger, clientY: 90 });
      await hold(600);
      expect(previews()).toEqual([]);
    });
  });

  it("says there is nothing to hide when every comment already is (T-1013)", async () => {
    const view = mount({ macros: [HIDE_ALL] });
    view.client.setQueryData(allCommentsQuery("todou", 7).queryKey, [
      hiddenComment(101),
      hiddenComment(102),
    ]);
    const menu = await typeAndOpen(view, "");
    await pick(menu, "Hide them all");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Couldn\'t run "Hide them all"',
        {
          description:
            "/hide-all: nothing to hide — every comment here is already hidden or held back",
        },
      ),
    );
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("toasts what the server refuses of one sent from the folded box", async () => {
    const view = mount({
      onSendWithCommands: vi.fn(async () => Promise.reject(new Error("no"))),
    });
    const menu = await openMenu(
      await within(view.container).findByRole("button", { name: "Macros" }),
    );
    await pick(menu, "Approve and move to Next");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Couldn\'t run "Approve and move to Next"',
        { description: "no" },
      ),
    );
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the draft and reads the card again when the server says it moved on", async () => {
    const conflict = new TodouError(
      409,
      "conflict",
      "the spec moved to v4 while you were reviewing v3 — reload and review the current version",
    );
    const view = mount({
      onSendWithCommands: vi.fn(async () => Promise.reject(conflict)),
    });
    const invalidate = vi.spyOn(view.client, "invalidateQueries");
    const menu = await typeAndOpen(view, "先看了一遍。");
    await pick(menu, "Approve and move to Next");
    // By the box it left, which keeps the draft (T-1195).
    expect((await view.findByRole("alert")).textContent).toBe(
      `Couldn't run "Approve and move to Next".${conflict.message}`,
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(cmGetValue(view.container)).toBe("先看了一遍。");
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["spec", "todou", 7],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["issue", "todou", 7],
    });
  });

  it("holds the box open while its menu is, with nothing typed", async () => {
    const view = mount();
    cmFocus(view.container);
    const arrow = await waitFor(() =>
      within(view.container).getByRole("button", { name: "Macros" }),
    );
    // From the keyboard, so that no press is held down: a tap has let go by
    // the time a phone's sheet takes the focus, which is what folded the box.
    act(() => arrow.focus());
    fireEvent.keyDown(arrow, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(menu.contains(document.activeElement)).toBe(true),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(
      view.container.firstElementChild?.hasAttribute("data-collapsed"),
    ).toBe(false);
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("offers to save the draft only when there is one", async () => {
    const view = mount();
    let menu = await typeAndOpen(view, "");
    expect(
      within(menu).queryByRole("menuitem", { name: "Save draft as macro…" }),
    ).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    menu = await typeAndOpen(view, "\nShip it once CI is green.\n/next");
    await pick(menu, "Save draft as macro…");
    const dialog = await screen.findByRole("dialog", {
      name: "Save draft as macro",
    });
    expect(
      within(dialog).getByRole("textbox", { name: "Name" }),
    ).toHaveProperty("value", "Ship it once CI is green.");
    expect(cmGetValue(dialog)).toBe("\nShip it once CI is green.\n/next");
  });

  it("disables the submit and its ▾ while a submission is in flight", async () => {
    let release: () => void = () => {};
    const view = mount({
      onSendWithCommands: vi.fn(
        () =>
          new Promise<undefined>((resolve) => {
            release = () => resolve(undefined);
          }),
      ),
    });
    const menu = await typeAndOpen(view, "x");
    await pick(menu, "Approve and move to Next");
    await waitFor(() =>
      expect(submitButton(view.container)?.disabled).toBe(true),
    );
    expect(
      within(view.container).getByRole("button", { name: "Macros" }),
    ).toHaveProperty("disabled", true);
    await act(async () => release());
  });
});

describe("macros with a command the reader's role does not run (T-1092)", () => {
  const CLOSE = macro(4, "Close it", "Thanks!\n/close");
  const WAVE = macro(5, "Wave", "/me waves");
  // Broken for everyone: said when it is picked, as it is for a writer.
  const GONE = macro(6, "To a gone status", "/gone");
  const macros = [APPROVE_NEXT, LOOKS_GOOD, CLOSE, WAVE, GONE];
  const names = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);

  it("are left out for a reporter, and there for a writer", async () => {
    for (const [role, offered] of [
      ["reporter", ["Looks good", "Wave", "To a gone status"]],
      [
        "writer",
        [
          "Approve and move to Next",
          "Looks good",
          "Close it",
          "Wave",
          "To a gone status",
        ],
      ],
    ] as const) {
      const view = mount({ macros, role });
      const menu = await typeAndOpen(view, "");
      expect(names(menu)).toEqual([...offered, "Manage macros…"]);
      view.unmount();
    }
  });

  it("are left out of the folded box's ⚡ too, which stays for Manage macros…", async () => {
    const view = mount({ macros: [CLOSE], role: "reporter" });
    const menu = await openMenu(
      within(view.container).getByRole("button", { name: "Macros" }),
    );
    expect(names(menu)).toEqual(["Manage macros…"]);
    // No rule above it with nothing over the rule.
    expect(within(menu).queryByRole("separator")).toBeNull();
  });

  it("take the heading of their group with them", async () => {
    const shared = [
      { ...CLOSE, id: 7, name: "Close it for everyone", personal: false },
    ];
    const view = mount({ macros: [LOOKS_GOOD], shared, role: "reporter" });
    const menu = await typeAndOpen(view, "");
    expect(names(menu)).toEqual(["Looks good", "Manage macros…"]);
    expect(within(menu).queryByText("Yours")).toBeNull();
  });
});

describe("the folded box's ⚡", () => {
  const lightning = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>("[data-composer-macros]");

  it("opens the macros without unfolding the box, and sends one", async () => {
    const view = mount();
    const button = lightning(view.container);
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe("Macros");
    expect(submitButton(view.container)).toBeNull();

    act(() => button?.focus());
    const menu = await openMenu(button as HTMLElement);
    expect(
      view.container.firstElementChild?.hasAttribute("data-collapsed"),
    ).toBe(true);
    expect(
      within(menu).queryByRole("menuitem", { name: "Save draft as macro…" }),
    ).toBeNull();
    expect(
      within(menu).getByRole("menuitem", { name: "Manage macros…" }),
    ).toHaveProperty("href", expect.stringContaining("/settings/macros"));

    await pick(menu, "Approve and move to Next");
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "好了好了我知道了",
        [
          { type: "spec_review", verdict: "approve", version: 3 },
          { type: "status", status_id: 2 },
        ],
        { slug: "todou", issueNumber: 7, issueId: 70 },
        "comment",
      ),
    );
  });

  it("opens once the lists have arrived, so it is placed for all of them", async () => {
    vi.stubGlobal("fetch", (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/macros")) return offlineFetch(input);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const body = url.endsWith("/me/macros") ? [LOOKS_GOOD] : [];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch);
    const view = mount();
    view.client.removeQueries({ queryKey: macrosQuery.queryKey });
    view.client.removeQueries({
      queryKey: projectMacrosQuery("todou").queryKey,
    });
    const button = lightning(view.container) as HTMLElement;
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    const menu = await screen.findByRole("menu");
    // The first render of the menu already holds the macro.
    expect(
      within(menu).getByRole("menuitem", { name: "Looks good" }),
    ).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("gives way to the submit's ▾ once the box unfolds", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(submitButton(view.container)).not.toBeNull());
    expect(lightning(view.container)).toBeNull();
    expect(
      within(view.container).getByRole("button", { name: "Macros" }),
    ).toBeTruthy();
  });
});
