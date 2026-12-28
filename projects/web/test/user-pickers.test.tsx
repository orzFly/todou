import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { completionRowClass } from "@orz/ui-codemirror/extensions/completion";
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { IssueCounts, Me, Member } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentsQuery, membersQuery, meQuery } from "../src/api/queries.ts";
import { FilterBar } from "../src/components/issue/filter-bar.tsx";
import {
  AVATAR_SLOT,
  UserOption,
} from "../src/components/shared/user-picker.tsx";
import { commandCompletion } from "../src/lib/editor/slash-commands.ts";
import {
  userAvatarOption,
  userOf,
  userOptionClass,
  withUser,
} from "../src/lib/editor/user-completion.tsx";
import { buildCommandRegistry } from "../src/lib/slash-commands.ts";
import { MembersSection } from "../src/pages/project-settings.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithClient, renderWithProviders } from "./render.tsx";

const member = (
  id: number,
  login: string,
  displayName: string,
  kind: "human" | "machine" = "human",
): Member => ({
  user: {
    id,
    login,
    display_name: displayName,
    kind,
    avatar_url: null,
    owner: kind === "machine" ? { id: 1, login: "user" } : null,
  },
  role: "admin",
  created_at: "2026-01-01T00:00:00Z",
});

const MEMBERS: Member[] = [
  member(1, "user", "User"),
  member(2, "alice", "Alice Example"),
  member(3, "bot-one", "Bot One", "machine"),
];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the list filter's assignee picker (T-677)", () => {
  const counts: IssueCounts = { open: 1, closed: 0, by_status: {} };

  function renderBar(assignee: number | undefined) {
    const onChange = vi.fn();
    renderWithClient(
      <FilterBar
        slug="alpha"
        isAdmin={false}
        search={assignee === undefined ? {} : { assignee }}
        counts={counts}
        statuses={[]}
        labels={[]}
        members={MEMBERS}
        typed=""
        onTyped={() => {}}
        onChange={onChange}
      />,
    );
    return onChange;
  }

  it("writes the picked person and closes", () => {
    const onChange = renderBar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    expect(screen.getByRole("listbox", { name: "Assignees" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Alice Example/ }));
    expect(onChange).toHaveBeenCalledWith({ assignee: 2 });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("clears the filter from the Any assignee row, which stands first", () => {
    const onChange = renderBar(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Assignee Alice Example" }),
    );
    const [first] = screen.getAllByRole("option");
    expect(first?.textContent).toBe("Any assignee");
    // Alice is the committed row; Any assignee is not checked.
    expect(first?.hasAttribute("data-selected")).toBe(false);
    expect(
      screen
        .getByRole("option", { name: /Alice Example/ })
        .hasAttribute("data-selected"),
    ).toBe(true);
    fireEvent.click(first as HTMLElement);
    expect(onChange).toHaveBeenCalledWith({ assignee: undefined });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("checks Any assignee when nobody is picked", () => {
    renderBar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    const [first] = screen.getAllByRole("option");
    expect(first?.hasAttribute("data-selected")).toBe(true);
  });

  it("closes on Escape without picking", () => {
    const onChange = renderBar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter people" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("starts every row's text in one column, Any assignee included", () => {
    // happy-dom lays nothing out, so the column is checked as the class that
    // makes it: every row leads with the same slot, avatar or not.
    renderBar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    const tokens = AVATAR_SLOT.split(" ");
    expect(tokens.length).toBeGreaterThan(0);
    for (const row of screen.getAllByRole("option")) {
      expect(
        (row.firstElementChild as HTMLElement).className.split(" "),
      ).toEqual(expect.arrayContaining(tokens));
    }
    expect(screen.getAllByRole("option")).toHaveLength(MEMBERS.length + 1);
  });

  it("drops the Any assignee row while filtering", () => {
    renderBar(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Filter people" }), {
      target: { value: "bot" },
    });
    expect(
      screen.getAllByRole("option").map((o) => o.children[2]?.textContent),
    ).toEqual(["@bot-one"]);
  });
});

describe("Add person's preview of the account a login names (T-677)", () => {
  const ME: Me = {
    ...MEMBERS[0]!.user,
    email: null,
    is_instance_admin: false,
    created_at: "2026-01-01T00:00:00Z",
  };

  async function openForm() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(membersQuery("todou").queryKey, MEMBERS);
    client.setQueryData(agentsQuery.queryKey, []);
    client.setQueryData(meQuery.queryKey, ME);
    renderWithProviders(<MembersSection slug="todou" />, client);
    fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
    return screen.getByLabelText("login to add");
  }

  it("shows the account once the typed login settles", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", (async (input: unknown) => {
      seen.push(String(input));
      return Response.json({
        id: 9,
        login: "newcomer",
        display_name: "Newcomer Example",
        kind: "human",
        avatar_url: null,
        owner: null,
        created_at: "2026-01-01T00:00:00Z",
      });
    }) as typeof fetch);

    fireEvent.change(await openForm(), { target: { value: "newcomer" } });
    expect(await screen.findByText("Newcomer Example")).toBeTruthy();
    expect(screen.getByText("@newcomer")).toBeTruthy();
    expect(seen.filter((url) => url.includes("/users/"))).toEqual([
      expect.stringContaining("/users/newcomer"),
    ]);
  });

  // A 404 is also what an account sharing no project with you answers, and
  // Add still finds that one (T-799): the form says nothing either way.
  it("says nothing when the lookup finds no account", async () => {
    const lookups = vi.fn();
    vi.stubGlobal("fetch", (async (input: unknown) => {
      lookups(String(input));
      return Response.json(
        { error: { code: "not_found", message: "user not found" } },
        { status: 404 },
      );
    }) as typeof fetch);
    const input = await openForm();
    const form = input.closest("form") as HTMLFormElement;
    const before = form.textContent;
    fireEvent.change(input, { target: { value: "nobody" } });
    await waitFor(() =>
      expect(
        lookups.mock.calls.filter(([url]) => String(url).includes("/users/")),
      ).toHaveLength(1),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(form.textContent).toBe(before);
  });

  it("never looks up an all-digit entry, which would read as a user id", async () => {
    const lookups = vi.fn();
    vi.stubGlobal("fetch", (async (input: unknown) => {
      lookups(String(input));
      return new Response(null, { status: 204 });
    }) as typeof fetch);
    fireEvent.change(await openForm(), { target: { value: "1234" } });
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(
      lookups.mock.calls.filter(([url]) => String(url).includes("/users/")),
    ).toEqual([]);
  });
});

describe("person rows in text completion (T-677)", () => {
  it("draws the avatar for a person's row and nothing for any other", async () => {
    const option = userAvatarOption(new QueryClient());
    const person = withUser({ label: "@bot-one" }, MEMBERS[2]!.user);
    const host = option.render(person) as HTMLElement;
    await act(async () => {});
    expect(host.querySelector("[data-slot=avatar]")).toBeTruthy();
    expect(host.querySelector('[aria-label="agent"]')).toBeTruthy();
    expect(userOptionClass(person)).toBe(completionRowClass.drawn);

    const plain = { label: "#12" };
    expect(option.render(plain)).toBeNull();
    expect(userOptionClass(plain)).toBe("");
  });

  // The row sizes the `Avatar`, which a box around it would be sized in place
  // of (T-881), so what says "agent" to a screen reader is inside it. Hiding
  // the initials must not take that label with them.
  it("draws an agent as a hexagon and a person round, the agent's label still exposed", async () => {
    const option = userAvatarOption(new QueryClient());
    const agent = option.render(
      withUser({ label: "bot-one" }, MEMBERS[2]!.user),
    ) as HTMLElement;
    const human = option.render(
      withUser({ label: "user" }, MEMBERS[0]!.user),
    ) as HTMLElement;
    await act(async () => {});

    const avatar = agent.querySelector("[data-slot=avatar]");
    const label = agent.querySelector('[aria-label="agent"]');
    expect(partOf(avatar, "avatar").shape).toBe("hexagon");
    expect(label?.parentElement).toBe(avatar);
    expect(label?.closest('[aria-hidden="true"]')).toBeNull();
    expect(
      agent
        .querySelector("[data-slot=avatar-fallback]")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(agent.querySelectorAll('[aria-label="agent"]')).toHaveLength(1);

    expect(
      partOf(human.querySelector("[data-slot=avatar]"), "avatar").shape,
    ).toBe("circle");
    expect(human.querySelector('[aria-label="agent"]')).toBeNull();
    expect(
      human.querySelector("[data-slot=avatar]")?.getAttribute("aria-hidden"),
    ).toBe("true");
  });

  it("attaches the member to each /assign candidate, the reader once and first", () => {
    const registry = buildCommandRegistry({
      statuses: [],
      labels: [],
      members: MEMBERS,
      me: { id: 1, login: "user" },
      surface: "comment",
      role: "writer",
    });
    const doc = "/assign ";
    const result = commandCompletion(() => registry)(
      new CompletionContext(EditorState.create({ doc }), doc.length, false),
    );
    if (result instanceof Promise) throw new Error("a synchronous panel");
    const rows = result?.options ?? [];
    expect(rows.map((o) => [o.label, userOf(o)?.id, o.detail])).toEqual([
      ["user", 1, "User"],
      ["alice", 2, "Alice Example"],
      ["bot-one", 3, "Bot One"],
    ]);
  });
});

describe("Escape and Enter in the shared picker", () => {
  it("closes on Escape from the filter", async () => {
    const onChange = vi.fn();
    renderWithClient(
      <FilterBar
        slug="alpha"
        isAdmin={false}
        search={{}}
        counts={{ open: 0, closed: 0, by_status: {} }}
        statuses={[]}
        labels={[]}
        members={MEMBERS}
        typed=""
        onTyped={() => {}}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    const input = screen.getByRole("combobox", { name: "Filter people" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    // Row 0 is Any assignee, so one step down is the first person.
    expect(onChange).toHaveBeenCalledWith({ assignee: 1 });
    // The search here is fixed, so the trigger still reads as unfiltered.
    fireEvent.click(screen.getByRole("button", { name: "Assignee" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter people" }), {
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });
});

// A login longer than the row ran out of its card on a phone (T-1085).
describe("a row short of room", () => {
  it.each(["name", "login"] as const)(
    "gives up the name before the login, and cuts both, led by the %s",
    async (lead) => {
      renderWithProviders(
        <UserOption
          user={{
            id: 9,
            login: "bot-one",
            display_name: "Bot One",
            kind: "machine",
            avatar_url: null,
          }}
          lead={lead}
        />,
      );
      const words = [
        await screen.findByText("@bot-one"),
        screen.getByText("Bot One"),
      ];
      for (const el of words) {
        const classes = el.className.split(" ");
        expect(classes).toEqual(
          expect.arrayContaining(["min-w-0", "truncate"]),
        );
        expect(classes.includes("shrink-[1000000]")).toBe(
          el.textContent === "Bot One",
        );
      }
    },
  );
});
