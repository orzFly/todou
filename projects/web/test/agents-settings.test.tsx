import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Agent, TokenListItem } from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentMembershipsQuery, agentsQuery, api } from "../src/api/queries.ts";
import {
  AgentSettings,
  AgentTokensSection,
} from "../src/pages/agent-settings.tsx";
import { AgentsSettingsPage } from "../src/pages/agents-settings.tsx";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { expectVisible } from "./visibility.ts";

afterEach(() => vi.restoreAllMocks());

function makeAgent(
  login: string,
  displayName: string,
  overrides: Partial<Agent> = {},
): Agent {
  return {
    id: login.length + login.charCodeAt(0),
    login,
    display_name: displayName,
    kind: "machine",
    avatar_url: null,
    owner: { id: 1, login: "user" },
    email: null,
    is_instance_admin: false,
    created_at: "2026-08-28T00:00:00Z",
    disabled_at: null,
    ...overrides,
  };
}

const PROBE = makeAgent("probe-bot", "Probe Bot 探针");
const HELPER = makeAgent("helper-bot", "helper-bot");
const RETIRED = makeAgent("retired-bot", "Retired Bot", {
  disabled_at: "2026-08-30T00:00:00Z",
});

const AUTOMATION = {
  id: 41,
  name: "automation",
  prefix: "td_ab12cd34",
  created_at: "2026-09-01T12:00:00Z",
  expires_at: null,
  scopes: [],
  revoked_at: null,
  last_used_at: "2026-09-16T08:30:00Z",
  holder: PROBE,
} satisfies TokenListItem;

function renderAgents(agents: Agent[], initialEntry = "/") {
  const client = testQueryClient();
  // Seeded, not fetched: useSuspenseQuery would otherwise suspend on a
  // boundary this bare render does not provide.
  client.setQueryData(agentsQuery.queryKey, agents);
  const { container } = renderWithProviders(<AgentsSettingsPage />, client, {
    initialEntry,
  });
  return within(container);
}

/** One agent's page, with its memberships and tokens settled and empty. */
function renderAgent(agents: Agent[], login: string) {
  const client = testQueryClient();
  client.setQueryData(agentsQuery.queryKey, agents);
  client.setQueryData(agentMembershipsQuery.queryKey, {
    memberships: [],
    manageable_projects: [],
  });
  vi.spyOn(api, "listAgentTokens").mockResolvedValue([]);
  // Mounted on `/`, the way back to Agents could never be taken for the page
  // the reader is on; that question needs the page's real address.
  const rendered = renderWithProviders(
    <AgentSettings login={login} />,
    client,
    {
      initialEntry: `/settings/agents/${login}`,
      mountAt: "/settings/agents/$login",
    },
  );
  return { view: within(rendered.container), router: rendered.router };
}

describe("agents settings page (T-205)", () => {
  it("shows only active agents by default, with both segment counts", async () => {
    const view = renderAgents([PROBE, HELPER, RETIRED]);

    // Drawn by orz's count part, not typed into the words (T-755).
    const count = (button: HTMLElement) =>
      button
        .querySelector("[data-slot=segmented-control-count]")
        ?.textContent?.trim();
    expect(count(await view.findByRole("button", { name: "Active 2" }))).toBe(
      "2",
    );
    expect(count(view.getByRole("button", { name: "Deactivated 1" }))).toBe(
      "1",
    );
    expect(view.getByText("@probe-bot")).toBeTruthy();
    expect(view.getByText("@helper-bot")).toBeTruthy();
    expect(view.queryByText("@retired-bot")).toBeNull();
  });

  it("puts the display name first and the login beside it", async () => {
    const view = renderAgents([PROBE, RETIRED]);

    const name = await view.findByText("Probe Bot 探针");
    // Both halves of the identity share one row, as on Members.
    expect(name.closest("li")).toBe(view.getByText("@probe-bot").closest("li"));
    expect(view.queryByText("Handle")).toBeNull();
    // The duplicated display-name column and the State column are gone.
    expect(view.queryByText("Display name")).toBeNull();
    expect(view.queryByText("State")).toBeNull();
    expect(view.queryByText("active")).toBeNull();
    expect(view.queryByText("disabled")).toBeNull();
  });

  it("switches to the deactivated agents", async () => {
    const view = renderAgents([PROBE, RETIRED]);

    fireEvent.click(await view.findByRole("button", { name: "Deactivated 1" }));

    await waitFor(() => expect(view.queryByText("@probe-bot")).toBeNull());
    expect(view.getByText("@retired-bot")).toBeTruthy();
  });

  it("is one segmented control: the shown state pressed, a flip written in place", async () => {
    const client = testQueryClient();
    client.setQueryData(agentsQuery.queryKey, [PROBE, RETIRED]);
    const rendered = renderWithProviders(<AgentsSettingsPage />, client);
    const view = within(rendered.container);
    const group = await view.findByRole("group", { name: "Agent state" });
    const active = within(group).getByRole("button", { name: "Active 1" });
    const off = within(group).getByRole("button", { name: "Deactivated 1" });
    expect(active.getAttribute("aria-pressed")).toBe("true");
    expect(off.getAttribute("aria-pressed")).toBe("false");

    const before = rendered.router.history.length;
    fireEvent.click(off);
    await waitFor(() =>
      expect(rendered.router.state.location.search).toEqual({
        state: "deactivated",
      }),
    );
    expect(rendered.router.history.length).toBe(before);
    expect(off.getAttribute("aria-pressed")).toBe("true");
  });

  it("lands on the segment named by the URL", async () => {
    const view = renderAgents([PROBE, RETIRED], "/?state=deactivated");

    expect(await view.findByText("@retired-bot")).toBeTruthy();
    expect(view.queryByText("@probe-bot")).toBeNull();
  });

  it("explains what an empty Deactivated segment means", async () => {
    const view = renderAgents([PROBE, HELPER]);

    fireEvent.click(await view.findByRole("button", { name: "Deactivated 0" }));

    expect(
      hasEmptyStateIcon(await view.findByText(/No deactivated agents/)),
    ).toBe(true);
    expect(view.queryByText("@probe-bot")).toBeNull();
  });

  it("says so when every agent is deactivated", async () => {
    const view = renderAgents([RETIRED]);

    expect(hasEmptyStateIcon(await view.findByText("No active agents"))).toBe(
      true,
    );
    expect(view.queryByText("@retired-bot")).toBeNull();
  });

  it("keeps the whole-page empty state, with no segment to choose from", async () => {
    const view = renderAgents([]);

    expect(hasEmptyStateIcon(await view.findByText("No agents yet"))).toBe(
      true,
    );
    expect(view.queryByText(/^Active /)).toBeNull();
    expect(view.queryByText(/^Deactivated /)).toBeNull();
  });

  // Each row is searched on its own and the two agents carry different
  // logins, so one row's anchor cannot stand in for the other's.
  it("links each row to that agent's settings page (T-704)", async () => {
    const view = renderAgents([PROBE, HELPER]);
    await view.findByText("@probe-bot");

    const linksIn = (login: string) =>
      [
        ...(
          view.getByText(`@${login}`).closest("li") as HTMLElement
        ).querySelectorAll("a"),
      ].map((a) => a.getAttribute("href"));

    expect(linksIn("probe-bot")).toEqual(["/settings/agents/probe-bot"]);
    expect(linksIn("helper-bot")).toEqual(["/settings/agents/helper-bot"]);
  });

  it("has a focused row ringed once, by the list, whose corners it has (T-1113)", async () => {
    const look = await todouLook({ orz: ["list"] });
    const view = renderAgents([PROBE, HELPER]);
    const link = await view.findByRole("link", { name: /probe/i });
    const focused = { state: ":focus-visible", at: link };
    expect(look.on(link, focused)["outline-style"]).toBe("none");
    expect(look.on(link.closest("li")!, focused)["outline-style"]).toBe(
      "var(--orz-focus-style)",
    );
  });

  // The whole row is one real link, so a middle click opens it in a tab, and
  // what the row says about projects reaches a screen reader with it.
  it("makes each row one link whose name carries its project summary (T-799)", async () => {
    const client = testQueryClient();
    client.setQueryData(agentsQuery.queryKey, [PROBE, HELPER]);
    client.setQueryData(agentMembershipsQuery.queryKey, {
      memberships: [
        {
          agent_id: PROBE.id,
          project: { id: 1, slug: "alpha", name: "Alpha", icon_url: null },
          role: "writer",
          created_at: "2026-08-28T00:00:00Z",
        },
      ],
      manageable_projects: [],
    });
    const { container } = renderWithProviders(<AgentsSettingsPage />, client);
    const view = within(container);
    const probe = await view.findByRole("link", { name: /@probe-bot/ });
    expect(probe.tagName).toBe("A");
    expect(probe.getAttribute("href")).toBe("/settings/agents/probe-bot");
    expect(probe.closest("li")).not.toBeNull();
    await waitFor(() =>
      expect(
        view.getByRole("link", { name: /@probe-bot.*Alpha/ }),
      ).toBeTruthy(),
    );
    expect(
      view.getByRole("link", { name: /@helper-bot.*Not in any project/ }),
    ).toBeTruthy();
  });

  it("opens a new agent's page once it is created, and the dialog has a Cancel", async () => {
    const BUILT = makeAgent("dig-bot", "Dig Bot");
    const create = vi.spyOn(api, "createAgent").mockResolvedValue(BUILT);
    const client = testQueryClient();
    client.setQueryData(agentsQuery.queryKey, [PROBE]);
    const rendered = renderWithProviders(<AgentsSettingsPage />, client);
    fireEvent.click(
      await within(rendered.container).findByRole("button", {
        name: "New agent",
      }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "New agent" }),
    );
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "Login" }), {
      target: { value: "dig-bot" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Create agent" }));
    await waitFor(() =>
      expect(rendered.router.state.location.pathname).toBe(
        "/settings/agents/dig-bot",
      ),
    );
    expect(create).toHaveBeenCalledWith({
      login: "dig-bot",
      display_name: "dig-bot",
    });
  });

  it("heads the page with a level-one title", async () => {
    const view = renderAgents([PROBE]);
    const heading = await view.findByRole("heading", {
      level: 1,
      name: "Agents",
    });
    expect(heading.className).toBe("todou-page-title");
  });
});

describe("one agent's page (T-704)", () => {
  // Owning an agent is enough to read its public page (T-410); the row on
  // the list now leads here, so this heading is what keeps that link (T-391).
  it("links the agent's name to its public page", async () => {
    const { view } = renderAgent([PROBE, HELPER], "helper-bot");

    const heading = await view.findByRole("heading", { level: 1 });
    expect(heading.querySelector("a")?.getAttribute("href")).toBe(
      "/users/helper-bot",
    );
    expect(view.getByText("@helper-bot")).toBeTruthy();
  });

  // The heading beside it says who this is; left in the accessibility tree,
  // the initials fallback is read as an image named "PB" first (T-817). The
  // badge sits outside the avatar and keeps its label.
  it("draws the avatar's initials without exposing them", async () => {
    const { view } = renderAgent([PROBE], "probe-bot");
    await view.findByRole("heading", { level: 1 });
    expect(view.getByText("PB")).toBeTruthy();
    expect(view.queryByRole("img", { name: "PB" })).toBeNull();
    // lucide's SVG has no `img` role in testing-library: found by label.
    expect(
      view.getByLabelText("agent").closest('[aria-hidden="true"]'),
    ).toBeNull();
  });

  it("lays out projects, tokens and Deactivate… for an active agent", async () => {
    const disable = vi.spyOn(api, "disableAgent").mockResolvedValue(undefined);
    const { view } = renderAgent([PROBE], "probe-bot");

    expect(
      await view.findByRole("region", { name: "Projects for probe-bot" }),
    ).toBeTruthy();
    expect(
      view.getByRole("region", { name: "Tokens for probe-bot" }),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: "Reactivate" })).toBeNull();
    expect(view.queryByText("Deactivated")).toBeNull();
    // Beside Edit…, where Reactivate is once it is off, and the form for a token
    // under a heading of its own (T-1184).
    const off = view.getByRole("button", { name: "Deactivate…" });
    expect(off.nextElementSibling).toBe(
      view.getByRole("button", { name: "Edit…" }),
    );
    expect(
      within(view.getByRole("region", { name: "New token" })).getByLabelText(
        "Name",
      ),
    ).toBeTruthy();
    fireEvent.click(off);
    const dialog = await screen.findByRole("dialog", {
      name: "Deactivate probe-bot?",
    });
    expect(dialog.textContent).toContain(
      "Deactivating revokes every token at once. Reactivating does not bring them back.",
    );
    expect(disable).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Deactivate" }));
    await waitFor(() =>
      expect(disable).toHaveBeenCalledExactlyOnceWith(PROBE.id),
    );
  });

  it("sends nothing when Deactivate is cancelled", async () => {
    const disable = vi.spyOn(api, "disableAgent").mockResolvedValue(undefined);
    const { view } = renderAgent([PROBE], "probe-bot");
    fireEvent.click(await view.findByRole("button", { name: "Deactivate…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Deactivate probe-bot?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disable).not.toHaveBeenCalled();
  });

  it("offers Reactivate instead of tokens and Deactivate for a deactivated agent", async () => {
    const enable = vi.spyOn(api, "enableAgent").mockResolvedValue(RETIRED);
    const { view } = renderAgent([PROBE, RETIRED], "retired-bot");
    expect(await view.findByText("Deactivated")).toBeTruthy();

    fireEvent.click(await view.findByRole("button", { name: "Reactivate" }));
    await waitFor(() =>
      expect(enable).toHaveBeenCalledExactlyOnceWith(RETIRED.id),
    );
    expect(
      view.getByRole("region", { name: "Projects for retired-bot" }),
    ).toBeTruthy();
    expect(view.queryByRole("region", { name: /^Tokens/ })).toBeNull();
    expect(view.queryByRole("button", { name: "Deactivate…" })).toBeNull();
    // Back goes to the segment this agent is listed under.
    expect(
      view.getByRole("link", { name: "Agents" }).getAttribute("href"),
    ).toBe("/settings/agents?state=deactivated");
  });

  it("says so when the login names none of my agents", async () => {
    const { view } = renderAgent([PROBE], "someone-else");

    expect(
      hasEmptyStateIcon(
        await view.findByText("You have no agent called @someone-else"),
      ),
    ).toBe(true);
  });

  it("never marks the way back to Agents as the page the reader is on (T-984)", async () => {
    const { view } = renderAgent([PROBE], "probe-bot");

    const back = await view.findByRole("link", { name: "Agents" });
    expect(back.getAttribute("href")).toBe("/settings/agents");
    expect([
      back.getAttribute("aria-current"),
      back.getAttribute("data-status"),
    ]).toEqual([null, null]);
  });

  it("never marks the way back to Agents as the page the reader is on, where no agent of mine has the login (T-984)", async () => {
    const { view } = renderAgent([PROBE], "someone-else");

    const back = await view.findByRole("link", { name: "Agents" });
    expect(back.getAttribute("href")).toBe("/settings/agents");
    expect([
      back.getAttribute("aria-current"),
      back.getAttribute("data-status"),
    ]).toEqual([null, null]);
  });

  it("follows a rename to the new address", async () => {
    vi.spyOn(api, "updateAgent").mockResolvedValue({
      ...PROBE,
      login: "probe-two",
    });
    const { view, router } = renderAgent([PROBE], "probe-bot");

    fireEvent.click(await view.findByRole("button", { name: "Edit…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Edit probe-bot" }),
    );
    expect(
      dialog.getByText(
        "Its old login stops working at once. CLI profiles that act as it, and scripts that name it, need updating.",
      ),
    ).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "Login" }), {
      target: { value: "probe-two" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/agents/probe-two"),
    );
  });
});

describe("agent forms with a legal 64-character login", () => {
  const longAgent = makeAgent("a".repeat(64), "Long Login Bot");

  it("keeps the complete edit title and saves only the changed field", async () => {
    const update = vi
      .spyOn(api, "updateAgent")
      .mockResolvedValue({ ...longAgent, display_name: "Renamed Bot" });
    const { view } = renderAgent([longAgent], longAgent.login);
    fireEvent.click(await view.findByRole("button", { name: "Edit…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: `Edit ${longAgent.login}` }),
    );
    expect(
      (dialog.getByRole("textbox", { name: "Login" }) as HTMLInputElement)
        .value,
    ).toBe(longAgent.login);
    const save = dialog.getByRole("button", {
      name: "Save changes",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(dialog.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Renamed Bot" },
    });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(update).toHaveBeenCalledExactlyOnceWith(longAgent.id, {
        display_name: "Renamed Bot",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("issues with the selected expiration without changing the agent target", async () => {
    const now = Date.parse("2026-09-18T00:00:00Z");
    vi.spyOn(Date, "now").mockReturnValue(now);
    vi.spyOn(api, "listAgentTokens").mockResolvedValue([]);
    const issue = vi.spyOn(api, "issueAgentToken").mockResolvedValue({
      id: 73,
      name: "ci",
      prefix: "fake_ci",
      token: "todou_at_fake_ci",
      expires_at: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      scopes: [],
    });
    renderWithProviders(
      <AgentTokensSection agent={longAgent} />,
      testQueryClient(),
    );
    const dialog = within(
      await screen.findByRole("region", {
        name: `Tokens for ${longAgent.login}`,
      }),
    );
    fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
      target: { value: "ci" },
    });
    fireEvent.keyDown(
      dialog.getByRole("combobox", { name: "Token expiration" }),
      { key: "ArrowDown" },
    );
    fireEvent.click(await screen.findByRole("option", { name: "30 days" }));
    fireEvent.click(dialog.getByRole("button", { name: "Generate token" }));
    await waitFor(() =>
      expect(issue).toHaveBeenCalledExactlyOnceWith(longAgent.id, {
        name: "ci",
        expires_at: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
      }),
    );
  });
});

describe("agent tokens section · load failure (T-376)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("offers Retry and shows the empty state after a cold failure", async () => {
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockRejectedValueOnce(new Error("token store unreachable"))
      .mockResolvedValueOnce([]);
    const client = testQueryClient();
    renderWithProviders(<AgentTokensSection agent={PROBE} />, client);
    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    const failure = await within(dialog).findByRole("status");
    expect(failure.textContent).toContain("token store unreachable");

    fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
    expect(
      hasEmptyStateIcon(await within(dialog).findByText("No active tokens")),
    ).toBe(true);
    expect(within(dialog).queryByRole("status")).toBeNull();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id]]);
  });
});

describe("agent tokens section · refresh failure", () => {
  it("keeps a warm token list visible and offers a section-local retry", async () => {
    const token = AUTOMATION;
    const queryKey = ["agent-tokens", PROBE.id] as const;
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([token]);
    const client = testQueryClient();
    renderWithProviders(<AgentTokensSection agent={PROBE} />, client);

    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(
      await within(dialog).findByRole("cell", { name: token.name }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("cell", { name: `${token.prefix}…` }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(client.getQueryState(queryKey)?.fetchStatus).toBe("idle"),
    );

    list.mockRejectedValueOnce(
      Object.assign(new Error("token refresh unavailable"), { status: 500 }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() =>
      expect(
        within(dialog)
          .queryByRole("status")
          ?.querySelector("[title]")
          ?.getAttribute("title"),
      ).toBe("token refresh unavailable"),
    );

    expectVisible(within(dialog).getByRole("cell", { name: token.name }));
    expectVisible(
      within(dialog).getByRole("cell", { name: `${token.prefix}…` }),
    );
    const refreshFailure = within(dialog).getByRole("status");
    expect(refreshFailure.textContent).toContain("Couldn't refresh");
    expect(
      within(refreshFailure).getByRole("button", { name: "Retry" }),
    ).toBeTruthy();
  });

  it("keeps an empty successful list and its notice after a warm 500", async () => {
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(
        Object.assign(new Error("empty list refresh failed"), { status: 500 }),
      );
    const client = testQueryClient();
    const queryKey = ["agent-tokens", PROBE.id] as const;
    renderWithProviders(<AgentTokensSection agent={PROBE} />, client);
    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(await within(dialog).findByText("No active tokens")).toBeTruthy();

    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    const notice = await within(dialog).findByRole("status");
    expect(notice.textContent).toContain("Couldn't refresh");
    expect(within(notice).getByTitle("empty list refresh failed")).toBeTruthy();
    expect(within(dialog).getByText("No active tokens")).toBeTruthy();
    expect(within(notice).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id]]);
  });

  it("does not expose a concrete cached token after a warm 403", async () => {
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([AUTOMATION])
      .mockRejectedValueOnce(
        Object.assign(new Error("tokens forbidden"), { status: 403 }),
      );
    const client = testQueryClient();
    const queryKey = ["agent-tokens", PROBE.id] as const;
    renderWithProviders(<AgentTokensSection agent={PROBE} />, client);
    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(
      await within(dialog).findByRole("cell", { name: AUTOMATION.name }),
    ).toBeTruthy();

    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("cell", { name: AUTOMATION.name }),
      ).toBeNull(),
    );
    expect(
      within(dialog).queryByRole("cell", { name: `${AUTOMATION.prefix}…` }),
    ).toBeNull();
    expect(within(dialog).queryByText("No active tokens")).toBeNull();
    expect(within(dialog).queryByText(/showing saved data/)).toBeNull();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id]]);
  });

  it("retains the concrete token without a local notice after a warm 401", async () => {
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([AUTOMATION])
      .mockRejectedValueOnce(
        Object.assign(new Error("session expired"), { status: 401 }),
      );
    const client = testQueryClient();
    const queryKey = ["agent-tokens", PROBE.id] as const;
    renderWithProviders(<AgentTokensSection agent={PROBE} />, client);
    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(
      await within(dialog).findByRole("cell", { name: AUTOMATION.name }),
    ).toBeTruthy();

    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    expect(
      within(dialog).getByRole("cell", { name: AUTOMATION.name }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("cell", { name: `${AUTOMATION.prefix}…` }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("status")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id]]);
  });

  it("disables warm Retry but retains the row until the scoped read succeeds", async () => {
    const updated = {
      ...AUTOMATION,
      id: 42,
      name: "replacement",
      prefix: "td_ef56ab78",
    };
    let resolveRetry: (tokens: TokenListItem[]) => void = () => undefined;
    const pendingRetry = new Promise<TokenListItem[]>((resolve) => {
      resolveRetry = resolve;
    });
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([AUTOMATION])
      .mockRejectedValueOnce(
        Object.assign(new Error("token refresh unavailable"), { status: 500 }),
      )
      .mockImplementationOnce(() => pendingRetry);
    const client = testQueryClient();
    const queryKey = ["agent-tokens", PROBE.id] as const;
    renderWithProviders(<AgentTokensSection agent={PROBE} />, client);
    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(
      await within(dialog).findByRole("cell", { name: AUTOMATION.name }),
    ).toBeTruthy();
    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    const notice = await within(dialog).findByRole("status");
    expect(within(notice).getByTitle("token refresh unavailable")).toBeTruthy();
    const retry = within(notice).getByRole("button", { name: "Retry" });

    fireEvent.click(retry);
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(true));
    expect(
      within(dialog).getByRole("cell", { name: AUTOMATION.name }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("cell", { name: `${AUTOMATION.prefix}…` }),
    ).toBeTruthy();
    expect(
      within(within(dialog).getByRole("status")).getByTitle(
        "token refresh unavailable",
      ),
    ).toBeTruthy();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id], [PROBE.id]]);

    await act(async () => {
      resolveRetry([updated]);
    });
    expect(
      await within(dialog).findByRole("cell", { name: updated.name }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("cell", { name: `${updated.prefix}…` }),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("cell", { name: AUTOMATION.name }),
    ).toBeNull();
    expect(within(dialog).queryByRole("status")).toBeNull();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id], [PROBE.id]]);
  });
});

describe("agent tokens section · identity and one-time secret", () => {
  it("does not carry a token or latched refresh failure to a different agent id", async () => {
    const helperToken = {
      ...AUTOMATION,
      id: 54,
      name: "helper-only",
      prefix: "td_hel98765",
    };
    let resolveHelper: (tokens: TokenListItem[]) => void = () => undefined;
    const pendingHelper = new Promise<TokenListItem[]>((resolve) => {
      resolveHelper = resolve;
    });
    const list = vi
      .spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([AUTOMATION])
      .mockRejectedValueOnce(
        Object.assign(new Error("probe refresh failed"), { status: 500 }),
      )
      .mockImplementationOnce(() => pendingHelper);
    const client = testQueryClient();
    client.setQueryData(agentsQuery.queryKey, [PROBE, HELPER]);
    client.setQueryData(agentMembershipsQuery.queryKey, {
      memberships: [],
      manageable_projects: [],
    });
    // The page itself, so the key that separates two agents' sections is
    // the page's own and not one this test supplies.
    function SwitchableDialog() {
      const [agent, setAgent] = useState(PROBE);
      return (
        <>
          <button type="button" onClick={() => setAgent(HELPER)}>
            Switch agent
          </button>
          <AgentSettings login={agent.login} />
        </>
      );
    }
    renderWithProviders(<SwitchableDialog />, client);
    const probeDialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(
      await within(probeDialog).findByRole("cell", { name: AUTOMATION.name }),
    ).toBeTruthy();
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["agent-tokens", PROBE.id],
        exact: true,
      });
    });
    expect(
      within(await within(probeDialog).findByRole("status")).getByTitle(
        "probe refresh failed",
      ),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Switch agent", hidden: true }),
    );
    const helperDialog = await screen.findByRole("region", {
      name: `Tokens for ${HELPER.login}`,
    });
    expect(
      within(helperDialog).queryByRole("cell", { name: AUTOMATION.name }),
    ).toBeNull();
    expect(
      within(helperDialog).queryByRole("cell", {
        name: `${AUTOMATION.prefix}…`,
      }),
    ).toBeNull();
    expect(within(helperDialog).queryByText("probe refresh failed")).toBeNull();
    expect(within(helperDialog).queryByRole("status")).toBeNull();
    await waitFor(() =>
      expect(
        client.getQueryState(["agent-tokens", HELPER.id])?.fetchStatus,
      ).toBe("fetching"),
    );
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id], [HELPER.id]]);

    await act(async () => {
      resolveHelper([helperToken]);
    });
    expect(
      await within(helperDialog).findByRole("cell", { name: helperToken.name }),
    ).toBeTruthy();
    expect(
      within(helperDialog).getByRole("cell", {
        name: `${helperToken.prefix}…`,
      }),
    ).toBeTruthy();
    expect(
      within(helperDialog).queryByRole("cell", { name: AUTOMATION.name }),
    ).toBeNull();
    expect(within(helperDialog).queryByRole("status")).toBeNull();
    expect(list.mock.calls).toEqual([[PROBE.id], [PROBE.id], [HELPER.id]]);
  });

  it("does not carry one agent's new plaintext onto another agent's page", async () => {
    vi.spyOn(api, "listAgentTokens").mockResolvedValue([]);
    vi.spyOn(api, "issueAgentToken").mockResolvedValueOnce({
      id: 74,
      name: "cli",
      token: "todou_at_probe_only_secret",
      prefix: "td_probe_only",
      expires_at: null,
      scopes: [],
    });
    const client = testQueryClient();
    client.setQueryData(agentsQuery.queryKey, [PROBE, HELPER]);
    client.setQueryData(agentMembershipsQuery.queryKey, {
      memberships: [],
      manageable_projects: [],
    });
    function Switchable() {
      const [login, setLogin] = useState(PROBE.login);
      return (
        <>
          <button type="button" onClick={() => setLogin(HELPER.login)}>
            Switch agent
          </button>
          <AgentSettings login={login} />
        </>
      );
    }
    renderWithProviders(<Switchable />, client);
    const probe = within(
      await screen.findByRole("region", { name: `Tokens for ${PROBE.login}` }),
    );
    fireEvent.change(probe.getByRole("textbox", { name: "Name" }), {
      target: { value: "cli" },
    });
    fireEvent.click(probe.getByRole("button", { name: "Generate token" }));
    expect((await screen.findByTestId("token-plaintext")).textContent).toBe(
      "todou_at_probe_only_secret",
    );

    // The plaintext's dialog is modal; the switch stands for any way off
    // this agent that does not go through Done, a Back press say.
    fireEvent.click(
      screen.getByRole("button", { name: "Switch agent", hidden: true }),
    );
    const helper = within(
      await screen.findByRole("region", { name: `Tokens for ${HELPER.login}` }),
    );
    expect(screen.queryByTestId("token-plaintext")).toBeNull();
    expect(helper.getByRole("textbox", { name: "Name" })).toHaveProperty(
      "value",
      "",
    );
  });

  it("forgets an issued token's plaintext on leaving while keeping the listed prefix", async () => {
    const listed = {
      ...AUTOMATION,
      id: 73,
      name: "cli",
      prefix: "td_one_time",
    };
    vi.spyOn(api, "listAgentTokens")
      .mockResolvedValueOnce([])
      .mockResolvedValue([listed]);
    vi.spyOn(api, "issueAgentToken").mockResolvedValueOnce({
      id: 73,
      name: "cli",
      token: "todou_at_one_time_secret",
      prefix: "td_one_time",
      expires_at: null,
      scopes: [],
    });
    const client = testQueryClient();
    function LeaveAndReturn() {
      const [here, setHere] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setHere((h) => !h)}>
            {here ? "Leave" : "Return"}
          </button>
          {here && <AgentTokensSection agent={PROBE} />}
        </>
      );
    }
    renderWithProviders(<LeaveAndReturn />, client);
    const dialog = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(await within(dialog).findByText("No active tokens")).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "cli" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Generate token" }),
    );
    expect((await screen.findByTestId("token-plaintext")).textContent).toBe(
      "todou_at_one_time_secret",
    );
    expect(
      await within(dialog).findByRole("cell", { name: "cli", hidden: true }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Leave", hidden: true }),
    );
    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Return" }));
    const reopened = await screen.findByRole("region", {
      name: `Tokens for ${PROBE.login}`,
    });
    expect(screen.queryByTestId("token-plaintext")).toBeNull();
    expect(screen.queryByText("todou_at_one_time_secret")).toBeNull();
    expect(within(reopened).getByRole("cell", { name: "cli" })).toBeTruthy();
    expect(
      within(reopened).getByRole("cell", { name: `${listed.prefix}…` }),
    ).toBeTruthy();
  });
});
