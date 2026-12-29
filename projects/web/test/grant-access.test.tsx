import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type AccessDenial,
  type Agent,
  type AgentMemberships,
  type Me,
  type Member,
  type MemberRole,
  type Project,
  type PublicUser,
  type ReferenceDirectory,
  TodouError,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentMembershipsQuery,
  agentsQuery,
  api,
  meQuery,
  projectsQuery,
} from "../src/api/queries.ts";
import { referenceDirectoryQuery } from "../src/api/references.ts";
import { GrantAccessPage } from "../src/pages/grant-access.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const SINCE = "2026-01-01T00:00:00.000Z";

const me: Me = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: SINCE,
};

const agent = (
  id: number,
  login: string,
  more: Partial<Agent> = {},
): Agent => ({
  id,
  login,
  display_name: `Agent ${id}`,
  kind: "machine",
  avatar_url: null,
  owner: { id: 1, login: "alice" },
  email: null,
  is_instance_admin: false,
  created_at: SINCE,
  disabled_at: null,
  ...more,
});

const keeper: PublicUser = {
  id: 2,
  login: "keeper",
  display_name: "Keeper",
  kind: "human",
  avatar_url: null,
  owner: null,
  created_at: SINCE,
};
/** Looks like one of alice's: the same display name as Agent 5. */
const helper: PublicUser = {
  ...keeper,
  id: 9,
  login: "helper",
  display_name: "Agent 5",
  kind: "machine",
  owner: { id: 2, login: "keeper" },
};

const project = (
  id: number,
  slug: string,
  name: string,
  viewer_role: MemberRole,
): Project => ({
  id,
  slug,
  name,
  description: "",
  icon_url: `/api/projects/${id}/icon?v=grant`,
  created_at: SINCE,
  viewer_role,
  viewer_is_member: true,
});

const DIRECTORY: ReferenceDirectory = {
  entries: [
    { prefix: "MI", slug: "mine", from: SINCE, to: null },
    { prefix: "SH", slug: "shared", from: SINCE, to: null },
  ],
  contested: [],
  slug_entries: [],
};

type World = {
  me: Me;
  agents: Agent[];
  /** Accounts the server would show alice, beyond her own agents. */
  others: PublicUser[];
  projects: Project[];
  /** By slug, then user id; alice's own role is `viewer_role`. */
  roles: Record<string, Record<number, MemberRole>>;
  denied: Record<string, number[]>;
};

/** `mine` is alice's to administer; in `shared` she is a writer. */
const world = (over: Partial<World> = {}): World => ({
  me,
  agents: [agent(5, "bot"), agent(6, "other")],
  others: [keeper, helper],
  projects: [
    project(7, "mine", "Mine", "admin"),
    project(8, "shared", "Shared", "writer"),
  ],
  roles: { mine: { 2: "writer" }, shared: { 2: "admin" } },
  denied: {},
  ...over,
});

const gone = (message: string) => new TodouError(404, "not_found", message);

/** A server small enough to read, whose answers follow from what was written. */
function serve(w: World) {
  const writes: string[] = [];
  const spy = vi.spyOn;
  const rolesOf = (slug: string) => {
    w.roles[slug] ??= {};
    return w.roles[slug];
  };
  spy(api, "me").mockImplementation(async () => w.me);
  spy(api, "listAgents").mockImplementation(async () => w.agents);
  spy(api, "listProjects").mockImplementation(async () => w.projects);
  spy(api, "getReferenceDirectory").mockResolvedValue(DIRECTORY);
  spy(api, "getUser").mockImplementation(async (ref) => {
    const user = w.others.find((u) => String(u.id) === ref || u.login === ref);
    if (user === undefined) throw gone("user not found");
    return user;
  });
  spy(api, "listAgentMemberships").mockImplementation(
    async (): Promise<AgentMemberships> => ({
      memberships: w.projects.flatMap((p) =>
        w.agents.flatMap((a) => {
          const role = rolesOf(p.slug)[a.id];
          return role === undefined
            ? []
            : [{ agent_id: a.id, project: p, role, created_at: SINCE }];
        }),
      ),
      manageable_projects: w.projects.map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
        my_role: p.viewer_role,
      })),
    }),
  );
  spy(api, "listMembers").mockImplementation(
    async (slug): Promise<Member[]> =>
      [...w.agents, ...w.others].flatMap((user) => {
        const role = rolesOf(slug)[user.id];
        return role === undefined ? [] : [{ user, role, created_at: SINCE }];
      }),
  );
  spy(api, "listAccessDenials").mockImplementation(
    async (slug): Promise<AccessDenial[]> =>
      (w.denied[slug] ?? []).map((id) => ({
        user: { ...keeper, id },
        denied_by: keeper,
        created_at: SINCE,
      })),
  );
  spy(api, "setMember").mockImplementation(async (slug, id, role) => {
    writes.push(`set ${slug} ${id} ${role}`);
    rolesOf(slug)[id] = role;
  });
  spy(api, "removeMember").mockImplementation(async (slug, id) => {
    writes.push(`remove ${slug} ${id}`);
    delete rolesOf(slug)[id];
  });
  spy(api, "denyAccess").mockImplementation(async (slug, id) => {
    writes.push(`deny ${slug} ${id}`);
    w.denied[slug] = [...(w.denied[slug] ?? []), id];
  });
  spy(api, "allowAccess").mockImplementation(async (slug, id) => {
    writes.push(`allow ${slug} ${id}`);
    w.denied[slug] = (w.denied[slug] ?? []).filter((one) => one !== id);
  });
  return writes;
}

function open(link: string, over: Partial<World> = {}) {
  const writes = serve(world(over));
  const client = testQueryClient();
  const view = renderWithProviders(<GrantAccessPage />, client, {
    initialEntry: `/${link}`,
  });
  return { ...view, client, writes };
}

const LINK = "?target=mine&login=bot&uid=5";
const button = (name: string | RegExp) => screen.findByRole("button", { name });
/** The card's title: its question, or the answer. */
const title = (name: string | RegExp) =>
  screen.findByRole("heading", { level: 2, name });

async function choose(trigger: string, option: RegExp) {
  fireEvent.click(await button(trigger));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what the page is for", () => {
  it("is said over the card, whatever has become of the question", async () => {
    const said = () =>
      screen.getByRole("heading", { level: 1, name: "Give an agent access" });
    const { unmount } = open(LINK);
    await title("Add this agent to Mine?");
    said();
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 5 is a writer in Mine");
    said();
    unmount();
    vi.restoreAllMocks();

    open("");
    await title("Add an agent to a project");
    said();
  });
});

describe("the role an agent goes over as", () => {
  const way = (container: HTMLElement) =>
    container.querySelector<HTMLElement>(".todou-grant-access-way");

  it("stands between the two, with what each role can do under it", async () => {
    const { container } = open(LINK);
    await title("Add this agent to Mine?");
    const between = within(way(container) as HTMLElement);
    between.getByRole("combobox", { name: "Role in Mine" });
    between.getByRole("button", { name: "What can each role do?" });
    // Between them for a keyboard and a screen reader as well.
    expect(
      screen
        .getAllByRole("button")
        .concat(screen.getAllByRole("combobox"))
        .sort((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
            ? -1
            : 1,
        )
        .slice(0, 4)
        .map((el) => el.getAttribute("aria-label") ?? el.textContent),
    ).toEqual([
      "Change agent",
      "Role in Mine",
      "What can each role do?",
      "Change project",
    ]);
  });

  it("gives its place to the answer, and is not there where none can be given", async () => {
    const { container, unmount } = open(LINK);
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 5 is a writer in Mine");
    expect(way(container)?.dataset.mark).toBe("done");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("What can each role do?")).toBeNull();
    fireEvent.click(await button("Undo"));
    fireEvent.click(await button("Decline"));
    await title("Declined");
    expect(way(container)?.dataset.mark).toBe("no");
    unmount();
    vi.restoreAllMocks();

    const blank = open("");
    await title("Add an agent to a project");
    expect(way(blank.container)?.dataset.mark).toBeUndefined();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("a link opened by the agent's owner", () => {
  it("asks one question, naming the account, its owner, the project and the role", async () => {
    const { writes, container } = open(LINK);
    await title("Add this agent to Mine?");
    for (const said of ["Agent 5", "@bot", "your agent", "Mine", "mine"]) {
      expect(screen.getByText(said)).toBeTruthy();
    }
    await button("Add to Mine as writer");
    await button("Decline");
    // The link has said which agent: no other is on the page until asked for.
    expect(container.textContent).not.toContain("Agent 6");
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    // Opening it writes nothing.
    expect(writes).toEqual([]);
  });

  it("becomes the answer where it stands, says what is next, and can be undone", async () => {
    const copied = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      ...window.navigator,
      clipboard: { writeText: copied },
    });
    const { writes } = open(LINK);
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 5 is a writer in Mine");
    expect(writes).toEqual(["set mine 5 writer"]);
    expect(screen.getByText("Tell it to run the command again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Open Mine" }).getAttribute("href"),
    ).toBe("/projects/mine");
    fireEvent.click(await button("Copy for the agent"));
    await waitFor(() =>
      expect(copied).toHaveBeenCalledWith(
        "You now have writer access to mine. Run the command again.",
      ),
    );

    fireEvent.click(await button("Undo"));
    await title("Add this agent to Mine?");
    expect(writes).toEqual(["set mine 5 writer", "remove mine 5"]);
  });

  it("offers it to a writer too, who needs no admin for an agent of their own", async () => {
    const { writes } = open("?target=shared&login=bot&uid=5");
    fireEvent.click(await button("Add to Shared as writer"));
    await title("Agent 5 is a writer in Shared");
    expect(writes).toEqual(["set shared 5 writer"]);
    expect(screen.queryByText(/not an admin/)).toBeNull();
  });

  it("keeps the question, and says why, when the server refuses", async () => {
    open(LINK);
    const add = await button("Add to Mine as writer");
    vi.spyOn(api, "setMember").mockRejectedValueOnce(new Error("no such luck"));
    fireEvent.click(add);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't add the agent.");
    expect(alert.textContent).toContain("no such luck");
    await title("Add this agent to Mine?");
    await waitFor(() =>
      expect((add as HTMLButtonElement).disabled).toBe(false),
    );
  });
});

describe("a role that is too low", () => {
  const roles = { mine: { 5: "reader" }, shared: {} } as const;

  it("starts at the role it has, says what the link asks for, and writes only a change", async () => {
    const { writes } = open(`${LINK}&role=writer`, { roles });
    await title("Agent 5 is a reader in Mine");
    expect(screen.getByText("The link asks for writer.")).toBeTruthy();
    // Writing back what it holds would say "done" and change nothing.
    const change = await button("Change role");
    expect((change as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("combobox", { name: "Role in Mine" }));
    fireEvent.click(await screen.findByRole("option", { name: "writer" }));
    fireEvent.click(await button("Change to writer"));
    await title("Agent 5 is a writer in Mine");
    // Back to what it had, not out of the project.
    fireEvent.click(await button("Undo"));
    await title("Agent 5 is a reader in Mine");
    expect(writes).toEqual(["set mine 5 writer", "set mine 5 reader"]);
  });

  it("works the same from a link of an older CLI, which names no role", async () => {
    open(LINK, { roles });
    await title("Agent 5 is a reader in Mine");
    expect(screen.queryByText(/The link asks for/)).toBeNull();
    await button("Change role");
  });

  it("says it is done where the agent has what the link asks for", async () => {
    open(`${LINK}&role=writer`, {
      roles: { mine: { 5: "admin" }, shared: {} },
    });
    await title("Agent 5 is an admin in Mine");
    expect(screen.getByText("Tell it to run the command again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("changing the agent or the project", () => {
  it("adds the agent chosen instead, and drops what only the link's request had", async () => {
    const { writes } = open(`${LINK}&role=admin`);
    await screen.findByText("The link asks for admin.");
    await choose("Change agent", /Agent 6/);
    await screen.findByText("@other");
    expect(screen.queryByText(/The link asks for/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 6 is a writer in Mine");
    expect(writes).toEqual(["set mine 6 writer"]);
    // Nothing of that agent's failed, so there is nothing to run again.
    expect(screen.queryByText(/run the command again/)).toBeNull();
  });

  it("adds to the project chosen instead", async () => {
    const { writes } = open(LINK);
    await title("Add this agent to Mine?");
    await choose("Change project", /Shared/);
    await title("Add this agent to Shared?");
    fireEvent.click(await button("Add to Shared as writer"));
    await title("Agent 5 is a writer in Shared");
    expect(writes).toEqual(["set shared 5 writer"]);
  });

  it("goes back to the link's own request once both are its again", async () => {
    open(LINK);
    await choose("Change agent", /Agent 6/);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Decline" })).toBeNull(),
    );
    await choose("Change agent", /Agent 5/);
    await button("Decline");
  });

  it("starts empty without a link, and asks once both are chosen", async () => {
    const { writes } = open("");
    await title("Add an agent to a project");
    const add = await button("Add to project");
    expect((add as HTMLButtonElement).disabled).toBe(true);
    await choose("Choose an agent", /Agent 6/);
    await choose("Choose a project", /Mine/);
    await title("Add this agent to Mine?");
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 6 is a writer in Mine");
    expect(writes).toEqual(["set mine 6 writer"]);
  });

  it("offers active agents, and projects an agent can be brought to", async () => {
    open("", {
      agents: [agent(5, "bot"), agent(6, "other", { disabled_at: SINCE })],
      projects: [
        project(7, "mine", "Mine", "admin"),
        project(8, "shared", "Shared", "guest"),
      ],
    });
    fireEvent.click(await button("Choose an agent"));
    expect(await screen.findAllByRole("option")).toHaveLength(1);
    fireEvent.click(await screen.findByRole("option", { name: /Agent 5/ }));
    fireEvent.click(await button("Choose a project"));
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("Mine"),
    ]);
  });

  it.each([
    ["Create an agent", [], "/settings/agents"],
    [
      "Reactivate an agent",
      [agent(5, "bot", { disabled_at: SINCE })],
      "/settings/agents?state=deactivated",
    ],
  ] as const)(
    "leads to “%s” where there is none to choose",
    async (name, agents, href) => {
      open("", { agents: [...agents] });
      const link = await screen.findByRole("link", { name });
      expect(link.getAttribute("href")).toBe(href);
    },
  );
});

describe("somebody else's agent", () => {
  it("is shown with its owner, and placed by an admin under the owner's role", async () => {
    // Its display name is that of one of alice's own.
    const { writes } = open("?target=mine&login=bot&uid=9", {
      roles: { mine: { 2: "reporter" }, shared: { 9: "reader" } },
    });
    await title("Add this agent to Mine?");
    expect(screen.getByText("@helper")).toBeTruthy();
    expect(screen.getByText("@keeper’s agent")).toBeTruthy();
    expect(screen.queryByText("your agent")).toBeNull();
    fireEvent.click(await button("Add to Mine as reporter"));
    await title("Agent 5 is a reporter in Mine");
    expect(writes).toEqual(["set mine 9 reporter"]);
  });

  it("is not alice's to place where she is no admin, and names whom to ask", async () => {
    const { writes } = open("?target=shared&login=helper&uid=9");
    await title("You can’t add this agent to Shared");
    const ask = screen
      .getByText("You are not an admin of Shared")
      .closest("p") as HTMLElement;
    expect(
      within(ask).getByRole("link", { name: "Keeper" }).getAttribute("href"),
    ).toBe("/users/keeper");
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
    fireEvent.click(await button("Decline"));
    await title("Declined");
    expect(writes).toEqual(["deny shared 9"]);
  });

  it("waits for its owner to be in the project", async () => {
    open("?target=mine&login=helper&uid=9", { roles: {} });
    await title("@keeper, its owner, is not in Mine");
    expect(
      screen.getByRole("link", { name: "Open members" }).getAttribute("href"),
    ).toBe("/projects/mine/settings/members");
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
  });

  it("says that the members could not be read, and reads them again on Retry", async () => {
    open("?target=mine&login=helper&uid=9");
    vi.spyOn(api, "listMembers").mockRejectedValueOnce(
      new Error("members unavailable"),
    );
    await screen.findByText("Couldn't load the members");
    expect(screen.getByText("members unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
    fireEvent.click(await button("Retry"));
    await button("Add to Mine as writer");
  });

  it("is said not to be hers where she cannot see it, by the link's word for it alone", async () => {
    const { writes } = open("?target=mine&login=b0t&uid=41");
    await title("This is not one of your agents");
    expect(screen.getByText("@b0t")).toBeTruthy();
    expect(
      screen.getByText("Only its owner can add it. Send them this link."),
    ).toBeTruthy();
    await button("Copy link");
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
    // Declined against the account in the link, which alice need not see.
    fireEvent.click(await button("Decline"));
    await title("Declined");
    expect(writes).toEqual(["deny mine 41"]);
  });

  it("never lands on a person, the one who opened it included", async () => {
    for (const [link, others] of [
      ["?target=mine&login=keeper&uid=2", [keeper]],
      ["?target=mine&login=alice&uid=1", [{ ...keeper, ...me }]],
    ] as const) {
      const { writes, unmount } = open(link, { others: [...others] });
      await title("This account is not an agent");
      expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
      expect(writes).toEqual([]);
      unmount();
      vi.restoreAllMocks();
    }
  });
});

describe("declining", () => {
  it("says so on the card until it is undone, and again after a reload", async () => {
    const denied = { mine: [] as number[] };
    const { writes, unmount } = open(LINK, { denied });
    fireEvent.click(await button("Decline"));
    await title("Declined");
    expect(
      screen.getByText("Its CLI will stop offering this link."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
    unmount();
    vi.restoreAllMocks();

    const again = open(LINK, { denied });
    await title("Declined");
    fireEvent.click(await button("Undo"));
    await title("Add this agent to Mine?");
    expect([...writes, ...again.writes]).toEqual([
      "deny mine 5",
      "allow mine 5",
    ]);
  });

  it("is taken back by a later yes, or its CLI would stay silent", async () => {
    // Agent 6 was declined some time ago, and is chosen here now.
    const { writes } = open(LINK, { denied: { mine: [6] } });
    await choose("Change agent", /Agent 6/);
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 6 is a writer in Mine");
    expect(writes).toEqual(["allow mine 6", "set mine 6 writer"]);
  });
});

describe("a project the opener cannot see", () => {
  it("is said to be nothing more than that, whether or not it exists", async () => {
    open("?target=hidden&target=no-such&login=bot&uid=5");
    const said = await screen.findAllByText(/^No project you can read/);
    expect(said).toHaveLength(2);
    // The name the link gave is all that may tell the two apart.
    expect(said[0]?.textContent?.replace("hidden", "no-such")).toBe(
      said[1]?.textContent,
    );
    expect(said[0]?.textContent).toBe(
      "No project you can read is called hidden. If it exists, someone in it has to open this link.",
    );
    // Declining would name a project.
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add to/ })).toBeNull();
  });
});

describe("a link that names several things", () => {
  it("asks of each project by itself, under one title", async () => {
    const { writes } = open("?target=mine&target=shared&login=bot&uid=5");
    fireEvent.click(await button("Add to Shared as writer"));
    await title("Agent 5 is a writer in Shared");
    await button("Add to Mine as writer");
    expect(writes).toEqual(["set shared 5 writer"]);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("waits for the opener to say which project a shared prefix means", async () => {
    const { writes } = open("?target=M-1&login=bot&uid=5");
    vi.spyOn(api, "getReferenceDirectory").mockResolvedValue({
      ...DIRECTORY,
      entries: ["mine", "shared"].map((slug) => ({
        prefix: "M",
        slug,
        from: SINCE,
        to: null,
      })),
    });
    await title("Which project?");
    fireEvent.click(await button("mine"));
    fireEvent.click(await button("Add to Mine as writer"));
    await title("Agent 5 is a writer in Mine");
    expect(writes).toEqual(["set mine 5 writer"]);
  });
});

describe("an instance admin", () => {
  const admin = { ...me, is_instance_admin: true };
  const elsewhere = {
    ...project(7, "mine", "Mine", "admin"),
    viewer_is_member: false,
  };
  const sentence = "This also adds you to Mine as writer.";

  it("is told that placing an agent of theirs puts them in the project too", async () => {
    open(LINK, { me: admin, projects: [elsewhere] });
    expect(await screen.findByText(sentence)).toBeTruthy();
  });

  it("is told nothing of the kind where they are in it", async () => {
    open(LINK, { me: admin });
    await button("Add to Mine as writer");
    expect(screen.queryByText(/This also adds you/)).toBeNull();
  });
});

describe("the reason the requester attached", () => {
  it("shows it literally, marked unverified, with no markup of its own", async () => {
    const reason = "**urgent** <b>now</b> [link](http://evil.test)";
    window.location.hash = `#reason=${encodeURIComponent(reason)}`;
    try {
      open(LINK);
      const shown = await screen.findByText(reason);
      // Rendered as text: no element the markup would have produced exists.
      expect(shown.querySelector("b, strong, a")).toBeNull();
      expect(screen.getByText(/not verified/)).toBeTruthy();
    } finally {
      window.location.hash = "";
    }
  });
});

describe("what the page waits for and what it keeps", () => {
  it("draws the page's own shape while it loads, the one its route draws first (T-762)", async () => {
    open(LINK);
    vi.spyOn(api, "listAgents").mockReturnValue(new Promise(() => {}));
    const skeleton = await screen.findByTestId("page-skeleton");
    expect(skeleton.getAttribute("data-kind")).toBe("grant-access");
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("says what could not be loaded, and Retry loads it", async () => {
    open(LINK);
    vi.spyOn(api, "listAgentMemberships").mockRejectedValueOnce(
      Object.assign(new Error("memberships unavailable"), { status: 500 }),
    );
    await screen.findByText("Couldn't load your agents and projects");
    expect(screen.getByText("memberships unavailable")).toBeTruthy();
    fireEvent.click(await button("Retry"));
    await title("Add this agent to Mine?");
  });

  it("does not take an account it failed to read for one it may not see", async () => {
    open("?target=mine&login=helper&uid=9");
    vi.spyOn(api, "getUser").mockRejectedValueOnce(
      Object.assign(new Error("users unavailable"), { status: 500 }),
    );
    await screen.findByText("users unavailable");
    expect(screen.queryByText("This is not one of your agents")).toBeNull();
    fireEvent.click(await button("Retry"));
    await title("Add this agent to Mine?");
  });

  it("keeps the card over a refresh that fails, and does without the directory", async () => {
    const { client } = open(LINK);
    vi.spyOn(api, "getReferenceDirectory").mockRejectedValue(
      Object.assign(new Error("directory unavailable"), { status: 500 }),
    );
    await title("Add this agent to Mine?");
    vi.spyOn(api, "listProjects").mockRejectedValueOnce(
      Object.assign(new Error("projects unavailable"), { status: 500 }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: projectsQuery.queryKey });
    });
    const notice = await screen.findByText(
      /Couldn't refresh your agents and projects/,
    );
    expect(notice.title).toBe("projects unavailable");
    await title("Add this agent to Mine?");
  });

  it("lets a refusal take the place of what was saved", async () => {
    const { client } = open(LINK);
    await title("Add this agent to Mine?");
    vi.spyOn(api, "listProjects").mockRejectedValue(
      Object.assign(new Error("projects forbidden"), { status: 403 }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: projectsQuery.queryKey });
    });
    await screen.findByText("projects forbidden");
    expect(screen.queryByText("Mine")).toBeNull();
  });

  it("keeps the card without a word when the session is what ended", async () => {
    const { client } = open(LINK);
    await title("Add this agent to Mine?");
    vi.spyOn(api, "me").mockRejectedValueOnce(
      Object.assign(new Error("session expired"), { status: 401 }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: meQuery.queryKey });
    });
    await title("Add this agent to Mine?");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("opens at once from what is saved", async () => {
    const w = world();
    serve(w);
    const client = testQueryClient();
    client.setQueryData(meQuery.queryKey, w.me);
    client.setQueryData(agentsQuery.queryKey, w.agents);
    client.setQueryData(projectsQuery.queryKey, w.projects);
    client.setQueryData(referenceDirectoryQuery.queryKey, DIRECTORY);
    client.setQueryData(agentMembershipsQuery.queryKey, {
      memberships: [],
      manageable_projects: [
        { id: 7, slug: "mine", name: "Mine", my_role: "admin" },
      ],
    });
    renderWithProviders(<GrantAccessPage />, client, {
      initialEntry: `/${LINK}`,
    });
    await title("Add this agent to Mine?");
  });
});
