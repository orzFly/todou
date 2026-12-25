import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Agent,
  AgentMembership,
  AgentMemberships,
  ManageableProject,
  MemberRole,
  ProjectBrief,
} from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentMembershipsQuery, agentsQuery, api } from "../src/api/queries.ts";
import { AgentProjectsSection } from "../src/components/shared/agent-projects.tsx";
import { AgentsSettingsPage } from "../src/pages/agents-settings.tsx";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { expectVisible } from "./visibility.ts";

const look = await todouLook();

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
const { toast } = await import("sonner");

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast).mockClear();
});

const BOT: Agent = {
  id: 42,
  login: "probe-bot",
  display_name: "Probe Bot",
  kind: "machine",
  avatar_url: null,
  owner: { id: 1, login: "user" },
  email: null,
  is_instance_admin: false,
  created_at: "2026-08-28T00:00:00Z",
  disabled_at: null,
};
const OTHER_BOT: Agent = {
  ...BOT,
  id: 43,
  login: "other-bot",
  display_name: "Other Bot",
};

const ALPHA: ProjectBrief = { id: 1, slug: "alpha", name: "Alpha" };
const BETA: ProjectBrief = { id: 2, slug: "beta", name: "Beta" };
const GAMMA: ProjectBrief = { id: 3, slug: "gamma", name: "Gamma" };
// A project the owner is not in — listed, but not editable from here.
const OUTSIDE: ProjectBrief = { id: 9, slug: "bobland", name: "Bobland" };

/**
 * A manageable entry carries the ceiling with it (T-340). Spelled at each
 * call site rather than defaulted, because a fixture that forgets it is the
 * rolling-release case — and the page is meant to go read-only there.
 */
const manageable = (
  project: ProjectBrief,
  my_role: MemberRole = "admin",
): ManageableProject => ({ ...project, my_role });

const membership = (
  ...args:
    | [project: ProjectBrief, role: MemberRole]
    | [agent: Agent, project: ProjectBrief, role: MemberRole]
): AgentMembership => {
  const [agent, project, role]: [Agent, ProjectBrief, MemberRole] =
    args.length === 2 ? [BOT, args[0], args[1]] : args;
  return {
    agent_id: agent.id,
    project,
    role,
    created_at: "2026-08-28T00:00:00Z",
  };
};

function renderPage(
  data: AgentMemberships | "error",
  agents: Agent[] = [BOT],
): QueryClient {
  const client = testQueryClient();
  // Seeded, not fetched: useSuspenseQuery would otherwise suspend on a
  // boundary this bare render does not provide.
  client.setQueryData(agentsQuery.queryKey, agents);
  if (data === "error") {
    vi.spyOn(api, "listAgentMemberships").mockRejectedValue(
      new Error("upstream is down"),
    );
  } else {
    client.setQueryData(agentMembershipsQuery.queryKey, data);
  }
  renderWithProviders(<ListAndAgentPage agents={agents} />, client);
  return client;
}

/**
 * The list beside one agent's Projects section, both live at once, the way
 * the two pages share one cache entry across a navigation. A row's link
 * would unmount the list, so the section is opened from a test-only button.
 */
function ListAndAgentPage({ agents }: { agents: Agent[] }) {
  const [open, setOpen] = useState<Agent | null>(null);
  return (
    <>
      <AgentsSettingsPage />
      {agents.map((agent) => (
        <button key={agent.id} type="button" onClick={() => setOpen(agent)}>
          Open {agent.login}'s page
        </button>
      ))}
      {open !== null && <AgentProjectsSection agent={open} />}
    </>
  );
}

async function openAgentPage(login = "probe-bot") {
  fireEvent.click(
    await screen.findByRole("button", { name: `Open ${login}'s page` }),
  );
  return within(
    await screen.findByRole("region", { name: `Projects for ${login}` }),
  );
}

const invalidatedKeys = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((call) =>
    JSON.stringify((call[0] as { queryKey?: unknown } | undefined)?.queryKey),
  );

async function failWarmMemberships(
  client: QueryClient,
  status: number,
  message: string,
) {
  await waitFor(() =>
    expect(
      client.getQueryState(agentMembershipsQuery.queryKey)?.fetchStatus,
    ).toBe("idle"),
  );
  const memberships = vi
    .spyOn(api, "listAgentMemberships")
    .mockRejectedValue(Object.assign(new Error(message), { status }));
  await act(async () => {
    await client.refetchQueries({
      queryKey: agentMembershipsQuery.queryKey,
      exact: true,
    });
  });
  expect(memberships).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(client.getQueryState(agentMembershipsQuery.queryKey)?.status).toBe(
      "error",
    ),
  );
  return memberships;
}

function agentRow(login: string) {
  return within(screen.getByText(`@${login}`).closest("li") as HTMLElement);
}

/** The agents list and the notice above it, apart from the agent's page. */
async function tableSurface() {
  const row = await screen.findByText("@probe-bot");
  return within(row.closest(".space-y-4") as HTMLElement);
}

/** The project icons a row of the agents list draws; the agent's is round. */
const iconsIn = (login: string) =>
  squaresIn(screen.getByText(`@${login}`).closest("li") as HTMLElement);

const squaresIn = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-slot="avatar"]')].filter(
    (avatar) => partOf(avatar, "avatar").shape === "square",
  );

/** Opens Add to project on the agent's page; its rows are options. */
async function openAddToProject(dialog: ReturnType<typeof within>) {
  fireEvent.click(dialog.getByRole("button", { name: "Add to project" }));
  await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
}

describe("agent projects column (T-227)", () => {
  it("keeps a legal long login in the title and adds the project picked", async () => {
    const longAgent = { ...BOT, login: "a".repeat(64) };
    const setMember = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    renderPage(
      {
        memberships: [
          membership(longAgent, ALPHA, "writer"),
          membership(longAgent, OUTSIDE, "reader"),
        ],
        manageable_projects: [manageable(ALPHA), manageable(BETA)],
      },
      [longAgent],
    );
    const dialog = await openAgentPage(longAgent.login);
    expect(dialog.getByText("read-only")).toBeTruthy();
    expect(
      dialog.queryByRole("combobox", { name: "Role in Bobland" }),
    ).toBeNull();
    await openAddToProject(dialog);
    expect(setMember).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("option", { name: /^Beta/ }));
    await waitFor(() =>
      expect(setMember).toHaveBeenCalledExactlyOnceWith(
        BETA.slug,
        longAgent.id,
        "writer",
      ),
    );
  });

  it("draws an icon per project, and counts past four", async () => {
    const DELTA: ProjectBrief = { id: 4, slug: "delta", name: "Delta" };
    renderPage({
      memberships: [
        membership(ALPHA, "admin"),
        membership(BETA, "writer"),
        membership(GAMMA, "reader"),
        membership(OUTSIDE, "writer"),
        membership(DELTA, "reporter"),
      ],
      manageable_projects: [ALPHA, BETA, GAMMA].map((p) => manageable(p)),
    });

    expect(
      await waitFor(() => agentRow("probe-bot").getByText("5 projects")),
    ).toBeTruthy();
    // The fifth is in the count, not drawn.
    expect(iconsIn("probe-bot")).toHaveLength(4);
    // No icon carries a hover-only title (T-799): the count says it.
    expect(iconsIn("probe-bot").filter((i) => i.title !== "")).toEqual([]);
  });

  it("names the project when there is only one", async () => {
    renderPage({
      memberships: [membership(ALPHA, "writer")],
      manageable_projects: [manageable(ALPHA)],
    });

    expect(
      await waitFor(() => agentRow("probe-bot").getByText("Alpha")),
    ).toBeTruthy();
    expect(iconsIn("probe-bot")).toHaveLength(1);
  });

  it("says so when the agent is in no project", async () => {
    renderPage({ memberships: [], manageable_projects: [] });

    expect(await screen.findByText("Not in any project")).toBeTruthy();
  });

  // T-704: the empty row was plain grey text the user could not tell was
  // clickable. Every row — the empty one included — is a link to the
  // agent's page, so the gesture and the browser's link affordances agree.
  it("links every row to the agent's page, the empty one included", async () => {
    renderPage(
      {
        memberships: [membership(OTHER_BOT, ALPHA, "writer")],
        manageable_projects: [manageable(ALPHA)],
      },
      [BOT, OTHER_BOT],
    );
    await screen.findByText("Not in any project");

    const hrefsIn = (login: string) =>
      [
        ...(
          screen.getByText(`@${login}`).closest("li") as HTMLElement
        ).querySelectorAll("a"),
      ].map((a) => a.getAttribute("href"));

    // One link per row: one stop for keyboard and screen-reader users.
    expect(hrefsIn("probe-bot")).toEqual(["/settings/agents/probe-bot"]);
    expect(hrefsIn("other-bot")).toEqual(["/settings/agents/other-bot"]);
  });

  it("degrades to a dash when the endpoint fails, without taking the page down", async () => {
    renderPage("error");

    const cell = await screen.findByTitle(/^Couldn't load projects: /);
    expect(cell.textContent).toBe("—");
    // The rest of the row is untouched.
    expect(screen.getByText("@probe-bot")).toBeTruthy();
  });

  it("keeps each agent's project badges after a warm-cache transient refetch failure", async () => {
    const client = renderPage(
      {
        memberships: [
          membership(BOT, ALPHA, "admin"),
          membership(OTHER_BOT, ALPHA, "admin"),
        ],
        manageable_projects: [manageable(ALPHA)],
      },
      [BOT, OTHER_BOT],
    );
    const tableSurface = within(
      (await screen.findByText("@probe-bot")).closest(
        ".space-y-4",
      ) as HTMLElement,
    );
    const probeRow = within(
      screen.getByText("@probe-bot").closest("li") as HTMLElement,
    );
    const otherRow = within(
      screen.getByText("@other-bot").closest("li") as HTMLElement,
    );
    await waitFor(() => expect(probeRow.getByText("Alpha")).toBeTruthy());
    expect(otherRow.getByText("Alpha")).toBeTruthy();
    await waitFor(() =>
      expect(
        client.getQueryState(agentMembershipsQuery.queryKey)?.fetchStatus,
      ).toBe("idle"),
    );

    const memberships = vi.spyOn(api, "listAgentMemberships").mockRejectedValue(
      Object.assign(new Error("memberships temporarily unavailable"), {
        status: 500,
      }),
    );
    await act(async () => {
      await client.refetchQueries({
        queryKey: agentMembershipsQuery.queryKey,
        exact: true,
      });
    });
    expect(memberships).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(client.getQueryState(agentMembershipsQuery.queryKey)?.status).toBe(
        "error",
      ),
    );

    // Both rows name the same project: one row's cannot accidentally
    // satisfy the assertion for the other.
    expectVisible(probeRow.getByText("Alpha"));
    expectVisible(otherRow.getByText("Alpha"));
    const notice = await tableSurface.findByRole("status");
    expect(notice.textContent).toMatch(/Couldn't refresh.*projects/i);
    expect(
      within(notice).getByTitle("memberships temporarily unavailable"),
    ).toBeTruthy();
    expect(tableSurface.getAllByRole("status")).toHaveLength(1);
    expect(tableSurface.getAllByRole("button", { name: "Retry" })).toHaveLength(
      1,
    );
  });

  it("keeps the agent page's own project and role after a warm-cache transient refetch failure", async () => {
    const client = renderPage(
      {
        memberships: [
          membership(BOT, ALPHA, "writer"),
          membership(OTHER_BOT, ALPHA, "admin"),
        ],
        manageable_projects: [manageable(ALPHA)],
      },
      [BOT, OTHER_BOT],
    );
    const dialog = await openAgentPage();
    expect(dialog.getByText("Alpha")).toBeTruthy();
    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }).textContent,
    ).toContain("writer");
    await waitFor(() =>
      expect(
        client.getQueryState(agentMembershipsQuery.queryKey)?.fetchStatus,
      ).toBe("idle"),
    );

    const memberships = vi.spyOn(api, "listAgentMemberships").mockRejectedValue(
      Object.assign(new Error("memberships temporarily unavailable"), {
        status: 500,
      }),
    );
    await act(async () => {
      await client.refetchQueries({
        queryKey: agentMembershipsQuery.queryKey,
        exact: true,
      });
    });
    expect(memberships).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(client.getQueryState(agentMembershipsQuery.queryKey)?.status).toBe(
        "error",
      ),
    );

    // A badge in the table or another agent's row does not count as the
    // open dialog's membership surviving this failure.
    expectVisible(dialog.getByText("Alpha"));
    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }).textContent,
    ).toContain("writer");
    const notice = await dialog.findByRole("status");
    expect(
      within(notice).getByTitle("memberships temporarily unavailable"),
    ).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("retries the shared query from the agent page once and updates both rows and the page", async () => {
    const client = renderPage(
      {
        memberships: [
          membership(BOT, ALPHA, "writer"),
          membership(OTHER_BOT, BETA, "admin"),
        ],
        manageable_projects: [manageable(ALPHA), manageable(BETA)],
      },
      [BOT, OTHER_BOT],
    );
    const table = await tableSurface();
    const dialog = await openAgentPage();
    const probeRow = agentRow("probe-bot");
    const otherRow = agentRow("other-bot");
    expect(probeRow.getByText("Alpha")).toBeTruthy();
    expect(otherRow.getByText("Beta")).toBeTruthy();
    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }).textContent,
    ).toContain("writer");

    const memberships = await failWarmMemberships(
      client,
      500,
      "memberships temporarily unavailable",
    );
    expect(dialog.getAllByRole("status")).toHaveLength(1);
    expect(dialog.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    memberships.mockResolvedValue({
      memberships: [
        membership(BOT, ALPHA, "admin"),
        membership(OTHER_BOT, BETA, "reader"),
        membership(OTHER_BOT, GAMMA, "reader"),
      ],
      manageable_projects: [manageable(ALPHA), manageable(BETA)],
    });

    const beforeRetry = memberships.mock.calls.length;
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(memberships.mock.calls.length - beforeRetry).toBe(1),
    );
    await waitFor(() => expect(otherRow.getByText("2 projects")).toBeTruthy());
    expect(otherRow.queryByText("Beta")).toBeNull();
    expect(probeRow.getByText("Alpha")).toBeTruthy();
    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }).textContent,
    ).toContain("admin");
    expect(dialog.queryByRole("status")).toBeNull();
    expect(table.queryByRole("status")).toBeNull();
    expect(memberships.mock.calls.length - beforeRetry).toBe(1);
  });

  it("disables both retry controls during one pending refetch without hiding saved memberships", async () => {
    const client = renderPage(
      {
        memberships: [
          membership(BOT, ALPHA, "writer"),
          membership(OTHER_BOT, BETA, "reader"),
        ],
        manageable_projects: [manageable(ALPHA), manageable(BETA)],
      },
      [BOT, OTHER_BOT],
    );
    const table = await tableSurface();
    const dialog = await openAgentPage();
    const probeRow = agentRow("probe-bot");
    const otherRow = agentRow("other-bot");
    const memberships = await failWarmMemberships(
      client,
      500,
      "temporary outage",
    );
    let finishRetry!: (data: AgentMemberships) => void;
    memberships.mockImplementationOnce(
      () =>
        new Promise<AgentMemberships>((resolve) => {
          finishRetry = resolve;
        }),
    );

    const beforeRetry = memberships.mock.calls.length;
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(memberships.mock.calls.length - beforeRetry).toBe(1),
    );
    await waitFor(() => {
      expect(
        (
          table.getByRole("button", {
            name: "Retry",
            hidden: true,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      expect(
        (dialog.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
    expect(probeRow.getByText("Alpha")).toBeTruthy();
    expect(otherRow.getByText("Beta")).toBeTruthy();
    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }).textContent,
    ).toContain("writer");
    expect(table.getAllByRole("status", { hidden: true })).toHaveLength(1);
    expect(dialog.getAllByRole("status")).toHaveLength(1);
    await act(async () => {
      finishRetry({
        memberships: [
          membership(BOT, ALPHA, "writer"),
          membership(OTHER_BOT, BETA, "reader"),
        ],
        manageable_projects: [manageable(ALPHA), manageable(BETA)],
      });
    });
    await waitFor(() => expect(dialog.queryByRole("status")).toBeNull());
    expect(table.queryByRole("status")).toBeNull();
    expect(memberships.mock.calls.length - beforeRetry).toBe(1);
  });

  it.each([403, 404])(
    "removes both rows' badges and the open dialog's rows on a %i refusal",
    async (status) => {
      const client = renderPage(
        {
          memberships: [
            membership(BOT, ALPHA, "writer"),
            membership(OTHER_BOT, BETA, "admin"),
          ],
          manageable_projects: [manageable(ALPHA), manageable(BETA)],
        },
        [BOT, OTHER_BOT],
      );
      const table = await tableSurface();
      const dialog = await openAgentPage();
      const probeRow = agentRow("probe-bot");
      const otherRow = agentRow("other-bot");
      expect(probeRow.getByText("Alpha")).toBeTruthy();
      expect(otherRow.getByText("Beta")).toBeTruthy();
      expect(
        dialog.getByRole("combobox", { name: "Role in Alpha" }),
      ).toBeTruthy();

      await failWarmMemberships(
        client,
        status,
        `membership access refused (${status})`,
      );
      await waitFor(() => {
        expect(probeRow.queryByText("Alpha")).toBeNull();
        expect(otherRow.queryByText("Beta")).toBeNull();
        expect(
          dialog.queryByRole("combobox", { name: "Role in Alpha" }),
        ).toBeNull();
      });
      expect(probeRow.getByTitle(/^Couldn't load projects:/)).toBeTruthy();
      expect(otherRow.getByTitle(/^Couldn't load projects:/)).toBeTruthy();
      expect(dialog.queryByText("Alpha")).toBeNull();
      expect(
        dialog.getByText(`membership access refused (${status})`),
      ).toBeTruthy();
      expect(dialog.queryByText("Not a member of any project yet")).toBeNull();
      expect(table.queryByRole("status")).toBeNull();
    },
  );

  it("keeps Not in any project and a single table notice after an empty success followed by a 500", async () => {
    const client = renderPage({ memberships: [], manageable_projects: [] }, [
      BOT,
      OTHER_BOT,
    ]);
    const table = await tableSurface();
    const probeRow = agentRow("probe-bot");
    const otherRow = agentRow("other-bot");
    expect(probeRow.getByText("Not in any project")).toBeTruthy();
    expect(otherRow.getByText("Not in any project")).toBeTruthy();

    await failWarmMemberships(
      client,
      500,
      "empty catalog temporarily unavailable",
    );
    expect(probeRow.getByText("Not in any project")).toBeTruthy();
    expect(otherRow.getByText("Not in any project")).toBeTruthy();
    const notice = await table.findByRole("status");
    expect(
      within(notice).getByTitle("empty catalog temporarily unavailable"),
    ).toBeTruthy();
    expect(table.getAllByRole("status")).toHaveLength(1);
    expect(table.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });

  it("has no memberships notice after switching to an empty agent segment", async () => {
    const client = renderPage({
      memberships: [membership(ALPHA, "writer")],
      manageable_projects: [manageable(ALPHA)],
    });
    const table = await tableSurface();
    await failWarmMemberships(
      client,
      500,
      "memberships temporarily unavailable",
    );
    expect(await table.findByRole("status")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Deactivated 0" }));
    expect(await screen.findByText(/No deactivated agents/)).toBeTruthy();
    expect(screen.queryByText("@probe-bot")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("collects the section's retry into the unified control (T-376)", async () => {
    // The column's dash stays as it is (its message lives on the title);
    // Column mount and the section body's error-retryOnMount both read this;
    // every call rejects until Retry, so the failure line is stable.
    const memberships = vi
      .spyOn(api, "listAgentMemberships")
      .mockRejectedValue(new Error("upstream is down"));
    const client = testQueryClient();
    client.setQueryData(agentsQuery.queryKey, [BOT]);
    renderWithProviders(<ListAndAgentPage agents={[BOT]} />, client);

    const dialog = await openAgentPage();
    expect(await dialog.findByText("upstream is down")).toBeTruthy();
    memberships.mockResolvedValueOnce({
      memberships: [],
      manageable_projects: [],
    });
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(memberships.mock.calls.length).toBeGreaterThanOrEqual(3),
    );
    // Recovered: the dialog's own empty-membership state.
    const empty = await dialog.findByText("Not a member of any project yet");
    expect(hasEmptyStateIcon(empty)).toBe(true);
    expect(
      partOf(empty.closest("[data-slot=empty-state]"), "empty-state")
        .orientation,
    ).toBe("horizontal");
    expect(dialog.queryByText("upstream is down")).toBeNull();
  });

  it("edits only the projects I administer", async () => {
    renderPage({
      memberships: [membership(ALPHA, "writer"), membership(OUTSIDE, "reader")],
      manageable_projects: [ALPHA, BETA].map((p) => manageable(p)),
    });
    const dialog = await openAgentPage();

    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("button", { name: "Remove Probe Bot from Alpha" }),
    ).toBeTruthy();
    expect(
      dialog.queryByRole("combobox", { name: "Role in Bobland" }),
    ).toBeNull();
    expect(
      dialog.queryByRole("button", { name: "Remove Probe Bot from Bobland" }),
    ).toBeNull();
    expect(dialog.getByText("read-only")).toBeTruthy();
  });

  it("offers only the projects I administer and have not joined", async () => {
    renderPage({
      memberships: [membership(ALPHA, "writer")],
      manageable_projects: [ALPHA, BETA, GAMMA].map((p) => manageable(p)),
    });
    const dialog = await openAgentPage();

    await openAddToProject(dialog);

    // Each row is the project's icon, its name, then how it is written down.
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "BBetabeta",
      "GGammagamma",
    ]);
  });

  it("adds as writer the moment a project is picked, as Members' Add agent does", async () => {
    const spy = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    renderPage({
      memberships: [membership(ALPHA, "writer")],
      manageable_projects: [ALPHA, BETA].map((p) => manageable(p)),
    });
    const dialog = await openAgentPage();

    await openAddToProject(dialog);
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("option", { name: /^Beta/ }));

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("beta", BOT.id, "writer"),
    );
  });

  it("offers no Add to project for a disabled agent", async () => {
    const retired = { ...BOT, disabled_at: "2026-08-30T00:00:00Z" };
    renderPage(
      {
        memberships: [membership(retired, ALPHA, "writer")],
        manageable_projects: [ALPHA, BETA].map((p) => manageable(p)),
      },
      [retired],
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open probe-bot's page" }),
    );
    const dialog = within(
      await screen.findByRole("region", { name: "Projects for probe-bot" }),
    );
    expect(
      dialog.getByRole("combobox", { name: "Role in Alpha" }),
    ).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Add to project" })).toBeNull();
  });

  it("writes a role change and refreshes both sides of the membership", async () => {
    const spy = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    const client = renderPage({
      memberships: [membership(ALPHA, "writer")],
      manageable_projects: [manageable(ALPHA)],
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const dialog = await openAgentPage();

    // Typeahead lands on the first role starting with the letter, which is
    // reporter now that it sits above reader in the list.
    fireEvent.keyDown(dialog.getByRole("combobox", { name: "Role in Alpha" }), {
      key: "R",
    });

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("alpha", BOT.id, "reporter"),
    );
    await waitFor(() => {
      const keys = invalidatedKeys(invalidate);
      expect(keys).toContain(JSON.stringify(["agent-memberships"]));
      expect(keys).toContain(JSON.stringify(["members", "alpha"]));
    });
  });

  it("adds at my own role when that is below writer", async () => {
    const spy = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    renderPage({
      memberships: [],
      manageable_projects: [manageable(BETA, "reporter")],
    });
    const dialog = await openAgentPage();

    await openAddToProject(dialog);
    fireEvent.click(screen.getByRole("option", { name: /^Beta/ }));

    // A reporter owner asking for writer would only find out at the 409.
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("beta", BOT.id, "reporter"),
    );
  });

  it("keeps the roles above my own out of an existing row", async () => {
    renderPage({
      memberships: [membership(ALPHA, "reader")],
      manageable_projects: [manageable(ALPHA, "reader")],
    });
    const dialog = await openAgentPage();

    // The clamp has to reach the joined row too: widening the manageable set
    // is what first shows a reader their own agent's row, and unclamped it
    // would still offer admin.
    fireEvent.keyDown(dialog.getByRole("combobox", { name: "Role in Alpha" }), {
      key: "ArrowDown",
    });
    const disabled = Object.fromEntries(
      screen
        .getAllByRole("option")
        .map((o) => [o.textContent, o.getAttribute("aria-disabled")]),
    );
    // Greyed, and saying why after the name, never in a hover title.
    expect(disabled).toMatchObject({
      "admin — above your role": "true",
      "writer — above your role": "true",
      "reporter — above your role": "true",
      reader: null,
      "guest — can open issues": "true",
    });
    expect(
      screen.getByRole("combobox", { name: "Role in Alpha", hidden: true })
        .title,
    ).toBe("");
  });

  it("goes read-only when the server never said what my role is", async () => {
    const spy = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    renderPage({
      memberships: [membership(ALPHA, "writer")],
      // A server from before `my_role`: nothing parses this at runtime, so
      // the missing field has to be caught by hand or the page computes a
      // ceiling from undefined.
      manageable_projects: [ALPHA, BETA] as never,
    });
    const dialog = await openAgentPage();

    expect(
      (
        dialog.getByRole("combobox", {
          name: "Role in Alpha",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    await openAddToProject(dialog);
    const beta = screen.getByRole("option", { name: /^Beta/ });
    expect(beta.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(beta);
    expect(spy).not.toHaveBeenCalled();
  });

  it("removes a membership and refreshes both sides", async () => {
    const spy = vi.spyOn(api, "removeMember").mockResolvedValue(undefined);
    const client = renderPage({
      memberships: [membership(ALPHA, "admin")],
      manageable_projects: [manageable(ALPHA)],
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const dialog = await openAgentPage();

    fireEvent.click(
      dialog.getByRole("button", { name: "Remove Probe Bot from Alpha" }),
    );

    await waitFor(() => expect(spy).toHaveBeenCalledWith("alpha", BOT.id));
    await waitFor(() => {
      const keys = invalidatedKeys(invalidate);
      expect(keys).toContain(JSON.stringify(["agent-memberships"]));
      expect(keys).toContain(JSON.stringify(["members", "alpha"]));
    });
  });

  // Taking an agent out of a project asks nothing: the toast's Undo is the
  // way back, and it has to land on the role the agent held, not a default.
  it("takes the agent out at once, and Undo puts it back at its old role", async () => {
    const remove = vi.spyOn(api, "removeMember").mockResolvedValue(undefined);
    const setMember = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    renderPage({
      memberships: [membership(ALPHA, "reporter")],
      manageable_projects: [manageable(ALPHA)],
    });
    const dialog = await openAgentPage();

    fireEvent.click(
      dialog.getByRole("button", { name: "Remove Probe Bot from Alpha" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(remove).toHaveBeenCalledWith("alpha", BOT.id));
    const call = await waitFor(() => {
      const found = vi
        .mocked(toast)
        .mock.calls.find(([message]) => message === "Removed from Alpha");
      expect(found).toBeDefined();
      return found;
    });
    const options = call?.[1] as {
      action: { label: string; onClick: () => void };
    };
    expect(options.action.label).toBe("Undo");
    expect(setMember).not.toHaveBeenCalled();

    options.action.onClick();
    await waitFor(() =>
      expect(setMember).toHaveBeenCalledExactlyOnceWith(
        "alpha",
        BOT.id,
        "reporter",
      ),
    );
  });
});

describe("the agent's projects while they load (T-762)", () => {
  it("draws two rows in a membership row's frame and shape", async () => {
    vi.spyOn(api, "listAgentMemberships").mockReturnValue(
      new Promise(() => {}),
    );
    const view = renderWithProviders(<AgentProjectsSection agent={BOT} />);
    const skeleton = await view.findByTestId("agent-projects-skeleton");
    expect(skeleton.getAttribute("aria-hidden")).toBe("true");
    expect(skeleton.getAttribute("data-slot")).toBe("list");
    // Nothing for the first half second, frame included (T-877).
    expect(skeleton.parentElement?.dataset.slot).toBe("delayed-skeleton");
    const rows = skeleton.querySelectorAll("li");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(look.on(row)).toMatchObject(look.words("min-h-12"));
    }
  });
});

describe("project icons on the agents list and the agent's page", () => {
  it("draws a square icon for every project in the list, uploaded or not", async () => {
    // The fallback is what the project switcher and every other project list
    // draw, so a project without an upload is still recognisably itself.
    renderPage({
      memberships: [
        membership(
          { ...ALPHA, icon_url: "/api/projects/1/icon?v=a" },
          "writer",
        ),
        membership(BETA, "reader"),
      ],
      manageable_projects: [manageable(ALPHA), manageable(BETA)],
    });
    await waitFor(() =>
      expect(agentRow("probe-bot").getByText("2 projects")).toBeTruthy(),
    );
    const icons = iconsIn("probe-bot");
    expect(icons).toHaveLength(2);
    // Beta has no upload: its fallback still draws something.
    expect(icons[1]?.textContent).not.toBe("");
  });

  it("draws an icon on every row of the agent's Projects section", async () => {
    renderPage({
      memberships: [membership(ALPHA, "writer"), membership(BETA, "reader")],
      manageable_projects: [manageable(ALPHA), manageable(BETA)],
    });
    await openAgentPage();
    const section = screen.getByRole("region", {
      name: "Projects for probe-bot",
    });
    expect(squaresIn(section)).toHaveLength(2);
  });
});
