import { formatTimestamp } from "@orz/ui/components/timestamp";
import { readPart } from "@orz/ui/names";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Agent,
  Me,
  MePrefs,
  TokenCreated,
  TokenListItem,
  TokenScope,
} from "@todou/shared";
import { toast } from "sonner";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import {
  agentsQuery,
  api,
  meQuery,
  projectsQuery,
} from "../src/api/queries.ts";
import { AgentTokensSection } from "../src/pages/agent-settings.tsx";
import { router } from "../src/router.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

// `toast(...)` itself is a call to watch, its methods (`toast.error`) stay
// spy-able as they were.
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast) };
});

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const prefs: MePrefs = {
  show_weak_unread: true,
  ref_placement_list: "before",
  ref_placement_board: "own_line",
  ref_placement_detail: "before",
  ref_placement_reference: "before",
  boxed_ref_links: true,
  truncate_ref_title: true,
  show_repeated_ref_title: false,
  open_external_links_in_new_tab: false,
  project_icon_fallback: "colorful_text",
  user_avatar_fallback: "monochrome_text",
  board_column_tint: "header",
  load_external_images: false,
  html_network_access: false,
};

function agent(id: number, login: string, disabled = false): Agent {
  return {
    id,
    login,
    display_name: login,
    kind: "machine",
    avatar_url: null,
    owner: { id: me.id, login: me.login },
    email: null,
    is_instance_admin: false,
    created_at: "2026-08-28T00:00:00Z",
    disabled_at: disabled ? "2026-09-01T00:00:00Z" : null,
  };
}

const BOT = agent(7, "bot-one");
const HELPER = agent(8, "bot-two");

function token(id: number, name: string, holder: Me | Agent): TokenListItem {
  return {
    id,
    name,
    prefix: `td_${id}`,
    created_at: "2026-09-01T12:00:00Z",
    expires_at: null,
    scopes: [],
    revoked_at: null,
    last_used_at: null,
    holder,
  };
}

// The same name under two holders, so a revoke button can only be found by
// naming whose token it is.
const MINE = token(11, "cli", me);
const BOTS = token(12, "cli", BOT);
const HELPERS = token(13, "ci", HELPER);
const ALL = [MINE, BOTS, HELPERS];

/** The app's own route tree, entered at `path`, with a stubbed API. */
function mountAt(
  path: string,
  agents: Agent[] = [BOT, HELPER],
  tokens: TokenListItem[] = ALL,
) {
  const listMyTokens = vi.spyOn(api, "listMyTokens").mockResolvedValue(tokens);
  const listAgentTokens = vi.spyOn(api, "listAgentTokens");
  vi.spyOn(api, "listAgents").mockResolvedValue(agents);
  const client = testQueryClient();
  client.setQueryData(meQuery.queryKey, me);
  client.setQueryData(prefsQuery.queryKey, prefs);
  client.setQueryData(projectsQuery.queryKey, []);
  client.setQueryData(agentsQuery.queryKey, agents);
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  void router.navigate({ href: path, replace: true }).catch(() => undefined);
  return { listMyTokens, listAgentTokens };
}

const page = async () =>
  within(
    (
      await screen.findByRole("heading", {
        level: 1,
        name: "Personal access tokens",
      })
    ).closest("div.space-y-10") as HTMLElement,
  );

const segment = (view: Awaited<ReturnType<typeof page>>, name: string) =>
  view.getByRole("button", { name });

/** The three subtitles that defined a token (T-799 deleted them). */
const SUBTITLES =
  /Tokens act as you|acts as its agent, not as you|acts as its holder/;

/** Asks before revoking: the row's button, then the dialog's. */
async function revokeVia(view: Awaited<ReturnType<typeof page>>, row: string) {
  fireEvent.click(await view.findByRole("button", { name: row }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Revoke" }));
}

const rowNames = (view: Awaited<ReturnType<typeof page>>) =>
  view
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent);

afterEach(() => {
  vi.restoreAllMocks();
  restoreAppRouterPage();
});
afterAll(() => teardownAppRouter());

describe("personal tokens by holder (T-560)", () => {
  it("opens on User: only my tokens, no Holder column", async () => {
    mountAt("/settings/tokens");
    const view = await page();
    await waitFor(() =>
      expect(segment(view, "User 1").getAttribute("aria-pressed")).toBe("true"),
    );
    expect(view.queryByRole("columnheader", { name: "Holder" })).toBeNull();
    const rows = rowNames(view);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("td_11");
    expect(view.queryByText(SUBTITLES)).toBeNull();
    // Created to the minute, not `toLocaleString()` seconds; the token has
    // never been used and never expires, so those two have no time (T-756).
    expect(
      Array.from(view.getAllByRole("row")[1].querySelectorAll("time"), (t) => [
        t.textContent,
        t.getAttribute("datetime"),
      ]),
    ).toEqual([
      [
        formatTimestamp(MINE.created_at),
        new Date(MINE.created_at).toISOString(),
      ],
    ]);
  });

  it("an unknown ?holder= falls back to User", async () => {
    mountAt("/settings/tokens?holder=everyone");
    const view = await page();
    await waitFor(() =>
      expect(segment(view, "User 1").getAttribute("aria-pressed")).toBe("true"),
    );
    expect(view.queryByRole("columnheader", { name: "Holder" })).toBeNull();
    const rows = rowNames(view);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("td_11");
  });

  it("is one segmented control whose pressed segment a screen reader hears", async () => {
    mountAt("/settings/tokens?holder=agents");
    const view = await page();
    const group = await view.findByRole("group", { name: "Token holder" });
    const pressed = await waitFor(() => {
      const found = ["User 1", "Agents 2", "All 3"].map((name) =>
        within(group).getByRole("button", { name }),
      );
      expect(found[1]?.getAttribute("aria-pressed")).toBe("true");
      return found;
    });
    expect(pressed.map((b) => b.getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    // Drawn by orz's count part, not typed into the words (T-755).
    expect(
      pressed.map((b) =>
        b
          .querySelector("[data-slot=segmented-control-count]")
          ?.textContent?.trim(),
      ),
    ).toEqual(["1", "2", "3"]);
  });

  it("writes ?holder= in place, leaving no history entry per flip", async () => {
    mountAt("/settings/tokens");
    const view = await page();
    await waitFor(() =>
      expect(segment(view, "User 1").getAttribute("aria-pressed")).toBe("true"),
    );
    const entries = window.history.length;

    fireEvent.click(segment(view, "All 3"));
    await waitFor(() => expect(window.location.search).toBe("?holder=all"));
    await waitFor(() => expect(rowNames(view)).toHaveLength(3));
    fireEvent.click(segment(view, "User 1"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(window.history.length).toBe(entries);
  });

  it("has a level-one heading and no subtitle under it", async () => {
    mountAt("/settings/tokens?holder=all");
    const view = await page();
    const heading = view.getByRole("heading", { level: 1 });
    expect(heading.className).toContain("font-heading");
    expect(heading.className).toContain("text-title");
    await waitFor(() => expect(rowNames(view)).toHaveLength(3));
    expect(view.queryByText(SUBTITLES)).toBeNull();
  });

  it("Agents shows only agents' tokens, each with its holder", async () => {
    mountAt("/settings/tokens?holder=agents");
    const view = await page();
    await waitFor(() =>
      expect(view.getByRole("columnheader", { name: "Holder" })).toBeTruthy(),
    );
    const rows = rowNames(view);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("bot-one");
    expect(rows[1]).toContain("bot-two");
    expect(rows.join()).not.toContain("td_11");
  });

  it("loads every row with one holder=all request, never per agent", async () => {
    const { listMyTokens, listAgentTokens } = mountAt(
      "/settings/tokens?holder=all",
    );
    const view = await page();
    await waitFor(() => expect(rowNames(view)).toHaveLength(3));
    expect(listMyTokens).toHaveBeenCalledWith("all");
    expect(listAgentTokens).not.toHaveBeenCalled();
  });

  it("revokes an agent's token through the agent endpoint, mine through /me", async () => {
    mountAt("/settings/tokens?holder=all");
    const revokeAgent = vi
      .spyOn(api, "revokeAgentToken")
      .mockResolvedValue(undefined);
    const revokeMine = vi.spyOn(api, "revokeMyToken").mockResolvedValue();
    const view = await page();

    await revokeVia(view, "Revoke cli of bot-one…");
    await waitFor(() => expect(revokeAgent).toHaveBeenCalledWith(7, 12));
    expect(revokeMine).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await revokeVia(view, "Revoke cli of user…");
    await waitFor(() => expect(revokeMine).toHaveBeenCalledWith(11));
    expect(revokeAgent).toHaveBeenCalledTimes(1);
  });

  it("asks before revoking, names the token, and sends nothing on Cancel", async () => {
    mountAt("/settings/tokens?holder=agents");
    const revokeAgent = vi
      .spyOn(api, "revokeAgentToken")
      .mockResolvedValue(undefined);
    const view = await page();

    fireEvent.click(
      await view.findByRole("button", { name: "Revoke ci of bot-two…" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke ci of @bot-two?",
    });
    expect(dialog.textContent).toContain(
      "Anything that signs in with it stops working at once. A revoked token cannot be restored.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(revokeAgent).not.toHaveBeenCalled();
  });

  it("names my own token without a holder on User", async () => {
    mountAt("/settings/tokens");
    vi.spyOn(api, "revokeMyToken").mockResolvedValue();
    const view = await page();
    fireEvent.click(await view.findByRole("button", { name: "Revoke cli…" }));
    expect(
      await screen.findByRole("dialog", { name: "Revoke cli?" }),
    ).toBeTruthy();
  });

  it("issues for an agent through the agent endpoint", async () => {
    mountAt("/settings/tokens");
    const issueAgent = vi.spyOn(api, "issueAgentToken").mockResolvedValue({
      id: 99,
      token: "todou_pat_fallback",
      prefix: "td_99",
      name: "deploy",
      expires_at: null,
      scopes: [],
    });
    const createMine = vi.spyOn(api, "createMyToken");
    const view = await page();

    fireEvent.click(await view.findByRole("button", { name: /^Issue for/ }));
    fireEvent.click(await screen.findByRole("option", { name: /@bot-two/ }));
    fireEvent.change(view.getByRole("textbox", { name: "Name" }), {
      target: { value: "deploy" },
    });
    fireEvent.click(view.getByRole("button", { name: "Issue token" }));

    await waitFor(() =>
      expect(issueAgent).toHaveBeenCalledWith(8, {
        name: "deploy",
        expires_at: null,
      }),
    );
    expect(createMine).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("heading", {
        name: "Token created for @bot-two",
      }),
    ).toBeTruthy();
  });

  it("offers only active agents to issue for", async () => {
    mountAt("/settings/tokens", [BOT, agent(9, "retired-bot", true)]);
    const view = await page();
    fireEvent.click(await view.findByRole("button", { name: /^Issue for/ }));
    // The login is the row's third child, after the avatar and the name.
    const options = (await screen.findAllByRole("option")).map(
      (o) => o.children[2]?.textContent,
    );
    expect(options).toEqual(["@user", "@bot-one"]);
  });

  it("draws Issue for as orz's SelectButton, named by its label and the pick (T-751, T-918)", async () => {
    mountAt("/settings/tokens");
    const view = await page();
    const trigger = await view.findByRole("button", {
      name: "Issue for User",
    });
    // Drawn as the Expiration select beside it, not as a Button.
    expect(trigger.dataset.slot).toBe("select-button");
    expect(readPart(trigger, "button")).toBeNull();
    // Inside the form: as a submit button, opening it would issue the token.
    expect(trigger.getAttribute("type")).toBe("button");

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("option", { name: /@bot-two/ }));
    expect(
      await view.findByRole("button", { name: "Issue for bot-two" }),
    ).toBeTruthy();
  });

  it("without agents there is nothing to filter or issue for", async () => {
    mountAt("/settings/tokens?holder=agents", [], [MINE]);
    const view = await page();
    await waitFor(() => expect(rowNames(view)).toHaveLength(1));
    expect(view.queryByRole("group", { name: "Token holder" })).toBeNull();
    expect(view.queryByRole("button", { name: /^Issue for/ })).toBeNull();
  });
});

describe("token scopes (T-693)", () => {
  const scopeBox = (view: Awaited<ReturnType<typeof page>>, scope: string) =>
    view.queryByRole("checkbox", { name: new RegExp(`^${scope}`) });
  const ticked = (box: Element | null) =>
    box?.getAttribute("aria-checked") === "true";
  const created = (scopes: TokenCreated["scopes"]): TokenCreated => ({
    id: 98,
    token: "todou_pat_fallback",
    prefix: "td_98",
    name: "proxy",
    expires_at: null,
    scopes,
  });

  it("issues my token with the scopes ticked, none by default", async () => {
    mountAt("/settings/tokens");
    const createMine = vi
      .spyOn(api, "createMyToken")
      .mockResolvedValue(created(["agents:act", "agents:create"]));
    const view = await page();
    const act = await waitFor(() => {
      const found = scopeBox(view, "agents:act");
      expect(found).not.toBeNull();
      expect(ticked(found)).toBe(false);
      return found as HTMLElement;
    });
    expect(ticked(scopeBox(view, "agents:create"))).toBe(false);

    // Creating implies acting: ticking it ticks agents:act too.
    fireEvent.click(scopeBox(view, "agents:create") as HTMLElement);
    expect(ticked(act)).toBe(true);
    fireEvent.change(view.getByRole("textbox", { name: "Name" }), {
      target: { value: "proxy" },
    });
    fireEvent.click(view.getByRole("button", { name: "Issue token" }));

    await waitFor(() =>
      expect(createMine).toHaveBeenCalledWith({
        name: "proxy",
        expires_at: null,
        scopes: ["agents:act", "agents:create"],
      }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "Token created" }),
    );
    expect(dialog.getByTestId("token-plaintext").textContent).toBe(
      "todou_pat_fallback",
    );
    // Reset for the next token, once the plaintext is dismissed.
    fireEvent.click(dialog.getByRole("button", { name: "Done" }));
    await waitFor(() => {
      expect(scopeBox(view, "agents:act")).not.toBeNull();
      expect(ticked(scopeBox(view, "agents:act"))).toBe(false);
    });
  });

  it("unticking agents:act unticks agents:create", async () => {
    mountAt("/settings/tokens");
    const view = await page();
    const create = await waitFor(() => {
      const found = scopeBox(view, "agents:create");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(create);
    expect(ticked(scopeBox(view, "agents:act"))).toBe(true);
    fireEvent.click(scopeBox(view, "agents:act") as HTMLElement);
    expect(ticked(scopeBox(view, "agents:act"))).toBe(false);
    expect(ticked(create)).toBe(false);
  });

  it("hides the scopes while issuing for an agent, and forgets them", async () => {
    mountAt("/settings/tokens");
    const issueAgent = vi.spyOn(api, "issueAgentToken").mockResolvedValue({
      ...created([]),
      id: 99,
      name: "deploy",
    });
    const createMine = vi.spyOn(api, "createMyToken");
    const view = await page();
    fireEvent.click(
      await waitFor(() => {
        const found = scopeBox(view, "agents:act");
        expect(found).not.toBeNull();
        return found as HTMLElement;
      }),
    );
    expect(ticked(scopeBox(view, "agents:act"))).toBe(true);

    fireEvent.click(view.getByRole("button", { name: /^Issue for/ }));
    fireEvent.click(await screen.findByRole("option", { name: /@bot-two/ }));
    await waitFor(() => expect(scopeBox(view, "agents:act")).toBeNull());
    fireEvent.change(view.getByRole("textbox", { name: "Name" }), {
      target: { value: "deploy" },
    });
    fireEvent.click(view.getByRole("button", { name: "Issue token" }));
    await waitFor(() =>
      expect(issueAgent).toHaveBeenCalledWith(8, {
        name: "deploy",
        expires_at: null,
      }),
    );

    // Back on myself, the earlier tick did not survive the detour.
    fireEvent.click(
      within(
        await screen.findByRole("dialog", {
          name: "Token created for @bot-two",
        }),
      ).getByRole("button", { name: "Done" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(view.getByRole("button", { name: /^Issue for/ }));
    fireEvent.click(await screen.findByRole("option", { name: /@user/ }));
    await waitFor(() => {
      expect(scopeBox(view, "agents:act")).not.toBeNull();
      expect(ticked(scopeBox(view, "agents:act"))).toBe(false);
    });
    expect(createMine).not.toHaveBeenCalled();
  });

  it("lists each token's scopes, including ones this build does not know", async () => {
    mountAt(
      "/settings/tokens?holder=all",
      [BOT, HELPER],
      [
        { ...MINE, scopes: ["agents:act"] },
        {
          ...token(14, "proxy", me),
          // A newer server's scope, as an older page would receive it.
          scopes: ["agents:act", "issues:read" as TokenScope],
        },
        BOTS,
      ],
    );
    const view = await page();
    await waitFor(() => expect(rowNames(view)).toHaveLength(3));
    expect(view.getByRole("columnheader", { name: "Scopes" })).toBeTruthy();
    const rows = rowNames(view);
    expect(rows[0]).toContain("agents:act");
    expect(rows[1]).toContain("agents:act");
    expect(rows[1]).toContain("issues:read");
    expect(rows[2]).not.toContain("agents:");
  });
});

describe("the auth scope and editing a token's scopes (T-640)", () => {
  const AUTH_GRANTS =
    "Manage your tokens and your agents' tokens, and approve CLI logins. Revoking this token does not revoke the ones it issued.";
  const box = (scope: ReturnType<typeof within>, name: string) =>
    scope.getByRole("checkbox", { name: new RegExp(`^${name}$`) });
  const ticked = (element: Element) =>
    element.getAttribute("aria-checked") === "true";
  const pencils = (view: Awaited<ReturnType<typeof page>>) =>
    view
      .queryAllByRole("button", { name: /^Edit scopes of / })
      .map((b) => b.getAttribute("aria-label"));

  /** Opens the pencil on my `cli` row; resolves to the popover. */
  async function openEditor(view: Awaited<ReturnType<typeof page>>) {
    fireEvent.click(
      await view.findByRole("button", { name: "Edit scopes of cli" }),
    );
    return within(await screen.findByRole("dialog"));
  }

  it("offers auth in the issue form, with what it grants, and sends it", async () => {
    mountAt("/settings/tokens");
    const createMine = vi.spyOn(api, "createMyToken").mockResolvedValue({
      id: 98,
      token: "todou_pat_fallback",
      prefix: "td_98",
      name: "manager",
      expires_at: null,
      scopes: ["auth"],
    });
    const view = await page();
    const form = within(
      (await view.findByRole("button", { name: "Issue token" })).closest(
        "form",
      ) as HTMLElement,
    );
    const auth = await waitFor(() => box(form, "auth"));
    expect(ticked(auth)).toBe(false);
    expect(
      document.getElementById(auth.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(AUTH_GRANTS);

    fireEvent.click(auth);
    fireEvent.change(view.getByRole("textbox", { name: "Name" }), {
      target: { value: "manager" },
    });
    fireEvent.click(view.getByRole("button", { name: "Issue token" }));
    await waitFor(() =>
      expect(createMine).toHaveBeenCalledWith({
        name: "manager",
        expires_at: null,
        scopes: ["auth"],
      }),
    );
  });

  it("puts the pencil on my own rows only, under User", async () => {
    mountAt("/settings/tokens");
    const view = await page();
    await waitFor(() => expect(pencils(view)).toEqual(["Edit scopes of cli"]));
  });

  it("puts the pencil on my own rows only, under All", async () => {
    mountAt("/settings/tokens?holder=all");
    const view = await page();
    await waitFor(() => expect(rowNames(view)).toHaveLength(3));
    expect(pencils(view)).toEqual(["Edit scopes of cli"]);
    // Beside my row's Revoke…, not on bot-one's token of the same name.
    const row = view
      .getByRole("button", { name: "Revoke cli of user…" })
      .closest("tr") as HTMLElement;
    expect(
      within(row).getByRole("button", { name: "Edit scopes of cli" }),
    ).toBeTruthy();
  });

  it("puts no pencil on an agent's own page", async () => {
    vi.spyOn(api, "listAgentTokens").mockResolvedValue([BOTS]);
    renderWithProviders(<AgentTokensSection agent={BOT} />);
    const region = within(
      await screen.findByRole("region", { name: `Tokens for ${BOT.login}` }),
    );
    expect(
      await region.findByRole("button", { name: "Revoke cli…" }),
    ).toBeTruthy();
    expect(region.queryByRole("button", { name: /^Edit scopes/ })).toBeNull();
  });

  it("starts from the row's scopes and saves the normalized set", async () => {
    vi.mocked(toast).mockClear();
    const { listMyTokens } = mountAt(
      "/settings/tokens",
      [BOT, HELPER],
      [{ ...MINE, scopes: ["agents:act"] }, BOTS, HELPERS],
    );
    const update = vi
      .spyOn(api, "updateMyToken")
      .mockResolvedValue({ ...MINE, scopes: ["agents:act", "auth"] });
    const view = await page();
    const popover = await openEditor(view);
    expect(
      ["agents:act", "agents:create", "auth"].map((s) =>
        ticked(box(popover, s)),
      ),
    ).toEqual([true, false, false]);

    fireEvent.click(box(popover, "auth"));
    const loads = listMyTokens.mock.calls.length;
    fireEvent.click(popover.getByRole("button", { name: "Save scopes" }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(11, {
        scopes: ["agents:act", "auth"],
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(listMyTokens.mock.calls.length).toBeGreaterThan(loads),
    );
    expect(toast).toHaveBeenCalledWith("Changed the scopes of cli");
  });

  it("keeps the popover and its ticks when the save fails", async () => {
    vi.mocked(toast).mockClear();
    const failure = vi.spyOn(toast, "error");
    mountAt("/settings/tokens");
    vi.spyOn(api, "updateMyToken").mockRejectedValue(new Error("nope"));
    const view = await page();
    const popover = await openEditor(view);
    fireEvent.click(box(popover, "auth"));
    const save = popover.getByRole("button", { name: "Save scopes" });
    fireEvent.click(save);

    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith(
        "Couldn't change the scopes of cli",
        { description: "nope" },
      ),
    );
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(ticked(box(popover, "auth"))).toBe(true);
    expect(toast).not.toHaveBeenCalledWith("Changed the scopes of cli");
  });

  it("unticks agents:create with agents:act in the popover too", async () => {
    mountAt(
      "/settings/tokens",
      [BOT, HELPER],
      [{ ...MINE, scopes: ["agents:act", "agents:create"] }, BOTS, HELPERS],
    );
    const view = await page();
    const popover = await openEditor(view);
    expect(ticked(box(popover, "agents:create"))).toBe(true);
    fireEvent.click(box(popover, "agents:act"));
    expect(ticked(box(popover, "agents:act"))).toBe(false);
    expect(ticked(box(popover, "agents:create"))).toBe(false);
  });
});
