import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  type RenderResult,
  render,
  waitFor,
} from "@testing-library/react";
import type {
  Agent,
  CliAuthGrantCreated,
  CliAuthRequestInfo,
  Me,
} from "@todou/shared";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentsQuery,
  api,
  cliAuthRequestQuery,
  meQuery,
} from "../src/api/queries.ts";
import {
  defaultSelection,
  readLastAgentId,
} from "../src/components/shared/auth-target-picker.tsx";
import {
  CliAuthCard,
  CliAuthCodeCard,
  CliAuthPage,
  callbackDelivery,
  deliverToLoopback,
  parseCliAuthSearch,
} from "../src/pages/cli-auth.tsx";
import { safeRedirect } from "../src/pages/login.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

/** A radio of orz's RadioGroup is a `button role="radio"`, not an input. */
const isChecked = (radio: HTMLElement) =>
  radio.getAttribute("aria-checked") === "true";

function withResolvers<T>() {
  const promiseConstructor = Promise as unknown as {
    withResolvers<U>(): {
      promise: Promise<U>;
      resolve: (value: U | PromiseLike<U>) => void;
      reject: (reason?: unknown) => void;
    };
  };
  return promiseConstructor.withResolvers<T>();
}

const me: Me = {
  id: 1,
  login: "orz",
  display_name: "Orz",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00.000Z",
};

function agent(id: number, login: string, disabled = false): Agent {
  return {
    id,
    login,
    // Deliberately unlike the login: the page has to show both, so a
    // fixture where they coincide would prove nothing (T-149).
    display_name: `Agent ${id}`,
    kind: "machine",
    avatar_url: null,
    owner: { id: 1, login: "orz" },
    email: null,
    is_instance_admin: false,
    created_at: "2026-01-01T00:00:00.000Z",
    disabled_at: disabled ? "2026-02-01T00:00:00.000Z" : null,
  };
}

/** What a CLI puts in the address: 43 characters of base64url. */
const CHALLENGE = "Xo6b_FHNZ8wq2sTC-mXqJm0XWcQ0N1n7tAk4y5fV3gE";

function granted(agentId: number | null = null): CliAuthGrantCreated {
  return { id: 42, secret: "grant-s3cret", expires_in: 120, agent_id: agentId };
}

describe("parseCliAuthSearch", () => {
  const valid = { port: 4321, state: "abc", grant: 1, challenge: CHALLENGE };

  it("accepts a valid request and defaults the name", () => {
    expect(parseCliAuthSearch(valid)).toEqual({
      kind: "loopback",
      port: 4321,
      state: "abc",
      name: "todou CLI",
      challenge: CHALLENGE,
    });
    expect(
      parseCliAuthSearch({ ...valid, port: "4321", name: "cli @ bot-one" }),
    ).toEqual({
      kind: "loopback",
      port: 4321,
      state: "abc",
      name: "cli @ bot-one",
      challenge: CHALLENGE,
    });
  });

  // The router hands over the `1` of a real address as a number.
  it("tells a CLI that takes a grant from one that does not", () => {
    for (const grant of [1, "1"]) {
      expect(parseCliAuthSearch({ ...valid, grant })?.kind).toBe("loopback");
    }
    for (const grant of [undefined, 0, 2, true, "", "yes", "01"]) {
      expect(
        parseCliAuthSearch({ ...valid, grant, delivery: "post" }),
        String(grant),
      ).toEqual({ kind: "outdated" });
    }
  });

  it("rejects a challenge that is missing or of another shape", () => {
    for (const challenge of [
      undefined,
      "",
      1,
      CHALLENGE.slice(1),
      `${CHALLENGE}A`,
      `${CHALLENGE.slice(1)}=`,
    ]) {
      expect(
        parseCliAuthSearch({ ...valid, challenge }),
        String(challenge),
      ).toBeNull();
    }
  });

  it("rejects bad ports and missing state", () => {
    expect(parseCliAuthSearch({ ...valid, port: 0 })).toBeNull();
    expect(parseCliAuthSearch({ ...valid, port: 70000 })).toBeNull();
    expect(parseCliAuthSearch({ ...valid, port: "x" })).toBeNull();
    expect(parseCliAuthSearch({ ...valid, port: undefined })).toBeNull();
    expect(parseCliAuthSearch({ ...valid, state: undefined })).toBeNull();
    expect(parseCliAuthSearch({ port: 4321 })).toBeNull();
  });

  it("asks for a one-time code, whatever the address holds of one", () => {
    expect(parseCliAuthSearch({})).toEqual({ kind: "code" });
    for (const code of ["AB3D-EFGH", "ab3defgh", "AB3D", 12345678, ""]) {
      expect(parseCliAuthSearch({ code })).toEqual({ kind: "code" });
    }
  });

  it("rejects a link that is both", () => {
    expect(parseCliAuthSearch({ code: "AB3DEFGH", port: 4321 })).toBeNull();
    expect(parseCliAuthSearch({ code: "AB3DEFGH", state: "abc" })).toBeNull();
    expect(parseCliAuthSearch({ ...valid, code: "AB3DEFGH" })).toBeNull();
  });
});

describe("deliverToLoopback", () => {
  it("submits the grant, the state and this site's address as a form", () => {
    const submitted: HTMLFormElement[] = [];
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "submit")
      .mockImplementation(function (this: HTMLFormElement) {
        submitted.push(this);
      });
    try {
      deliverToLoopback(
        callbackDelivery(
          { port: 4321, state: "a b", name: "n", challenge: CHALLENGE },
          granted(),
        ),
      );
    } finally {
      submit.mockRestore();
    }
    expect(submitted).toHaveLength(1);
    const form = submitted[0] as HTMLFormElement;
    expect(form.method.toUpperCase()).toBe("POST");
    expect(form.action).toBe("http://127.0.0.1:4321/callback");
    expect(Object.fromEntries(new FormData(form))).toEqual({
      state: "a b",
      issuer: window.location.origin,
      grant_id: "42",
      grant_secret: "grant-s3cret",
    });
    form.remove();
  });
});

describe("defaultSelection", () => {
  const two = [agent(7, "bot-one"), agent(8, "bot-two")];

  it("prefers the last authorized agent", () => {
    expect(defaultSelection(two, 8)).toEqual({ kind: "agent", id: 8 });
  });

  it("falls back to a sole agent, else forces an explicit pick", () => {
    expect(defaultSelection([agent(7, "bot-one")], null)).toEqual({
      kind: "agent",
      id: 7,
    });
    expect(defaultSelection(two, null)).toBeNull();
    expect(defaultSelection(two, 99)).toBeNull();
  });

  it("lands on the create form when there are no agents", () => {
    expect(defaultSelection([], null)).toEqual({ kind: "new" });
  });
});

describe("CliAuthCard", () => {
  const request = {
    port: 4321,
    state: "s3cret",
    name: "cli @ test",
    challenge: CHALLENGE,
  };

  beforeEach(() => {
    window.localStorage.clear();
  });

  it("preselects the only agent, asks for a grant for it, and remembers it", async () => {
    const grant = vi.fn().mockResolvedValue(granted(7));
    const deliver = vi.fn();
    const { getByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        onCancel={() => {}}
        grant={grant}
        deliver={deliver}
      />,
    );
    expect(isChecked(getByRole("radio", { name: "Agent 7 @bot-one" }))).toBe(
      true,
    );
    expect(grant).not.toHaveBeenCalled();

    fireEvent.click(getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith({
      name: "cli @ test",
      target: { kind: "agent", id: 7 },
      challenge: CHALLENGE,
    });
    expect(deliver).toHaveBeenCalledWith({
      url: "http://127.0.0.1:4321/callback",
      fields: {
        state: "s3cret",
        issuer: window.location.origin,
        grant_id: "42",
        grant_secret: "grant-s3cret",
      },
    });
    expect(readLastAgentId()).toBe(7);
  });

  it("preselects the remembered agent and hides disabled ones", () => {
    const { getByRole, queryByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[
          agent(7, "bot-one"),
          agent(8, "bot-two"),
          agent(9, "old", true),
        ]}
        lastAgentId={8}
        onCancel={() => {}}
        grant={vi.fn()}
        deliver={() => {}}
      />,
    );
    expect(isChecked(getByRole("radio", { name: "Agent 8 @bot-two" }))).toBe(
      true,
    );
    expect(queryByRole("radio", { name: "Agent 9 @old" })).toBeNull();
  });

  // Both chips on this page sit inside a `<label>` that owns a radio: a
  // `<label>` may not hold interactive content other than its own control,
  // and an anchor here would turn "pick this account" into "go and read
  // somebody's profile" (T-391).
  it("leaves both account chips unlinked inside their radio labels", () => {
    const { getByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        onCancel={() => {}}
        grant={vi.fn()}
        deliver={() => {}}
      />,
    );
    const rowOf = (name: string) =>
      getByRole("radio", { name }).closest("label") as HTMLElement;

    for (const [row, shown] of [
      [rowOf("Agent 7 @bot-one"), "Agent 7"],
      [rowOf(`${me.display_name} (yourself)`), me.display_name],
    ] as const) {
      expect(row.querySelectorAll('a[href^="/users/"]')).toHaveLength(0);
      // The name is the other half: a row that stopped rendering its chip
      // would satisfy the line above without linking anything either.
      expect(row.textContent).toContain(shown);
    }
  });

  it("requires an explicit pick among several agents with no history", () => {
    const { getByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one"), agent(8, "bot-two")]}
        onCancel={() => {}}
        grant={vi.fn()}
        deliver={() => {}}
      />,
    );
    const button = getByRole("button", { name: "Authorize" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(getByRole("radio", { name: "Agent 7 @bot-one" }));
    expect(button).toHaveProperty("disabled", false);
  });

  it("creates a new agent inline when none exist", async () => {
    const grant = vi.fn().mockResolvedValue(granted(42));
    const deliver = vi.fn();
    const { getByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[]}
        onCancel={() => {}}
        grant={grant}
        deliver={deliver}
      />,
    );
    expect(isChecked(getByRole("radio", { name: "New agent" }))).toBe(true);
    const button = getByRole("button", { name: "Create & authorize" });
    expect(button).toHaveProperty("disabled", true);

    const input = getByRole("textbox", { name: "New agent login" });
    fireEvent.change(input, { target: { value: "Bad Name" } });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.change(input, { target: { value: "123" } });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.change(input, { target: { value: "review-bot" } });
    expect(button).toHaveProperty("disabled", false);

    fireEvent.click(button);
    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith({
      name: "cli @ test",
      target: { kind: "new", login: "review-bot" },
      challenge: CHALLENGE,
    });
    expect(readLastAgentId()).toBe(42);
  });

  it("asks who it is for as one radiogroup, the new agent's login on its row", () => {
    const { getByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        onCancel={() => {}}
        grant={vi.fn()}
        deliver={() => {}}
      />,
    );
    const group = getByRole("radiogroup", { name: "Authorize as" });
    const radios = [...group.querySelectorAll('[role="radio"]')].map((r) =>
      r.getAttribute("aria-label"),
    );
    expect(radios).toEqual(["Agent 7 @bot-one", "New agent", "Orz (yourself)"]);
    const login = getByRole("textbox", { name: "New agent login" });
    const row = getByRole("radio", { name: "New agent" }).closest("label");
    expect(row?.contains(login)).toBe(true);
    // Typing a login picks the row it sits on.
    fireEvent.change(login, { target: { value: "review-bot" } });
    expect(isChecked(getByRole("radio", { name: "New agent" }))).toBe(true);
    expect(isChecked(getByRole("radio", { name: "Agent 7 @bot-one" }))).toBe(
      false,
    );
  });

  it("still allows authorizing yourself", async () => {
    const grant = vi.fn().mockResolvedValue(granted());
    const deliver = vi.fn();
    const { getByRole } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        onCancel={() => {}}
        grant={grant}
        deliver={deliver}
      />,
    );
    fireEvent.click(getByRole("radio", { name: "Orz (yourself)" }));
    fireEvent.click(getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith({
      name: "cli @ test",
      target: { kind: "me" },
      challenge: CHALLENGE,
    });
    expect(readLastAgentId()).toBeNull();
  });

  it("delivers nothing when there is no grant, and cancels via the callback", async () => {
    const deliver = vi.fn();
    const grant = vi.fn().mockRejectedValue(new Error("nope"));
    const onCancel = vi.fn();
    const { getByRole, getByText } = renderWithQuery(
      <CliAuthCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        onCancel={onCancel}
        grant={grant}
        deliver={deliver}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Authorize" }));
    await waitFor(() =>
      expect(getByText("Couldn't generate the token.")).toBeTruthy(),
    );
    expect(deliver).not.toHaveBeenCalled();
    fireEvent.click(getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("CliAuthCodeCard", () => {
  const request: CliAuthRequestInfo = {
    name: "cli @ bot-one",
    code: "AB3DEFGH",
    requester_ip: "203.0.113.7",
    requester_user_agent: "curl/8.9.1",
    created_at: "2026-08-29T10:00:00.000Z",
    expires_at: "2026-08-29T10:15:00.000Z",
  };

  beforeEach(() => {
    window.localStorage.clear();
  });

  it("shows the code to compare, then approves for the picked identity", async () => {
    const approve = vi.fn().mockResolvedValue({ agent_id: 7 });
    const { getByRole, getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        approve={approve}
        refuse={vi.fn()}
      />,
    );
    expect(getByText("AB3D-EFGH")).toBeTruthy();
    expect(getByText(/cli @ bot-one/)).toBeTruthy();

    fireEvent.click(getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(getByText(/Approved/)).toBeTruthy());
    expect(approve).toHaveBeenCalledWith("AB3DEFGH", { kind: "agent", id: 7 });
    expect(readLastAgentId()).toBe(7);
  });

  it("says where the request came from and what approving a stranger's would do", () => {
    const { getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[]}
        approve={vi.fn()}
        refuse={vi.fn()}
        now={() => Date.parse("2026-08-29T10:07:30.000Z")}
      />,
    );
    expect(
      getByText("203.0.113.7 · curl/8.9.1 · started 7 minutes ago"),
    ).toBeTruthy();
    expect(getByText(/^Approve only/).textContent).toBe(
      `Approve only a login you started yourself, in a terminal showing this same code and a link to ${window.location.host}. If someone sent you this link, deny it — approving gives them a token that acts as the identity below until it is revoked.`,
    );
  });

  it("leaves out what the server could not tell", () => {
    const { getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={{ ...request, requester_ip: null, requester_user_agent: null }}
        me={me}
        agents={[]}
        approve={vi.fn()}
        refuse={vi.fn()}
        now={() => Date.parse("2026-08-29T10:00:20.000Z")}
      />,
    );
    expect(getByText("started this minute")).toBeTruthy();
  });

  it("remembers an agent created at approval time", async () => {
    const approve = vi.fn().mockResolvedValue({ agent_id: 42 });
    const { getByRole, getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[]}
        approve={approve}
        refuse={vi.fn()}
      />,
    );
    fireEvent.change(getByRole("textbox", { name: "New agent login" }), {
      target: { value: "review-bot" },
    });
    fireEvent.click(getByRole("button", { name: "Create & authorize" }));
    await waitFor(() => expect(getByText(/Approved/)).toBeTruthy());
    expect(approve).toHaveBeenCalledWith("AB3DEFGH", {
      kind: "new",
      login: "review-bot",
    });
    expect(readLastAgentId()).toBe(42);
  });

  it("does not remember anything when authorizing yourself", async () => {
    const approve = vi.fn().mockResolvedValue({ agent_id: null });
    const { getByRole, getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        approve={approve}
        refuse={vi.fn()}
      />,
    );
    fireEvent.click(getByRole("radio", { name: "Orz (yourself)" }));
    fireEvent.click(getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(getByText(/Approved/)).toBeTruthy());
    expect(approve).toHaveBeenCalledWith("AB3DEFGH", { kind: "me" });
    expect(readLastAgentId()).toBeNull();
  });

  it("denies without issuing anything", async () => {
    const approve = vi.fn();
    const refuse = vi.fn().mockResolvedValue(undefined);
    const { getByRole, getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        approve={approve}
        refuse={refuse}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(getByText(/Denied/)).toBeTruthy());
    expect(refuse).toHaveBeenCalledWith("AB3DEFGH");
    expect(approve).not.toHaveBeenCalled();
  });

  it("says a failed deny is a failed deny, not a token that was not issued", async () => {
    const refuse = vi.fn().mockRejectedValue(new Error("request gone"));
    const { getByRole, getByText, queryByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        approve={vi.fn()}
        refuse={refuse}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(getByText("Couldn't deny the request.")).toBeTruthy(),
    );
    expect(getByText("request gone")).toBeTruthy();
    expect(queryByText(/Couldn't generate the token/)).toBeNull();
    expect(getByRole("button", { name: "Authorize" })).toBeTruthy();
  });

  it("surfaces a refused approval and stays on the form", async () => {
    const approve = vi.fn().mockRejectedValue(new Error("already taken"));
    const { getByRole, getByText } = renderWithQuery(
      <CliAuthCodeCard
        request={request}
        me={me}
        agents={[agent(7, "bot-one")]}
        approve={approve}
        refuse={vi.fn()}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(getByText(/already taken/)).toBeTruthy());
    expect(getByRole("button", { name: "Deny" })).toBeTruthy();
  });
});

const pageRequest: CliAuthRequestInfo = {
  name: "cli @ bot-one",
  code: "AB3DEFGH",
  requester_ip: null,
  requester_user_agent: null,
  created_at: "2026-08-29T10:00:00.000Z",
  expires_at: "2026-08-29T10:15:00.000Z",
};
const requestKey = cliAuthRequestQuery(pageRequest.code).queryKey;

const LOOPBACK_LINK = `/?port=4321&state=s3cret&name=cli%20%40%20test&delivery=post&grant=1&challenge=${CHALLENGE}`;

/** Types a code and presses Continue, as somebody at their terminal would. */
async function enterCode(view: RenderResult, code: string) {
  const field = await view.findByRole("textbox", { name: "One-time code" });
  fireEvent.change(field, { target: { value: code } });
  fireEvent.click(view.getByRole("button", { name: "Continue" }));
}

function cliPage(entry: "loopback" | "code") {
  const client = testQueryClient();
  const meRead = vi.spyOn(api, "me").mockResolvedValue(me);
  const agentsRead = vi
    .spyOn(api, "listAgents")
    .mockResolvedValue([agent(7, "bot-one")]);
  const requestRead = vi
    .spyOn(api, "getCliAuthRequestByCode")
    .mockResolvedValue(pageRequest);
  return {
    client,
    meRead,
    agentsRead,
    requestRead,
    render: async () => {
      const view = renderWithProviders(<CliAuthPage />, client, {
        initialEntry: entry === "code" ? "/" : LOOPBACK_LINK,
      });
      if (entry === "code") await enterCode(view, "ab3d-efgh");
      return view;
    },
  };
}

function httpError(message: string, status: number) {
  return Object.assign(new Error(message), { status });
}

describe("CliAuthPage while its reads are on the way (T-762)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it.each([
    ["loopback", false],
    ["code", true],
  ] as const)(
    "draws the %s card's own shape, code block: %s",
    async (entry, code) => {
      const page = cliPage(entry);
      page.agentsRead.mockReturnValue(new Promise(() => {}));
      const view = await page.render();
      const skeleton = await view.findByTestId("page-skeleton");
      expect(skeleton.getAttribute("data-kind")).toBe("cli-auth");
      expect(view.queryAllByTestId("cli-auth-skeleton-code")).toHaveLength(
        code ? 1 : 0,
      );
    },
  );
});

describe("CliAuthPage read failures", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  describe.each([
    { entry: "loopback", content: "cli @ test" },
    { entry: "code", content: "AB3D-EFGH" },
  ] as const)("$entry identity reads", ({ entry, content }) => {
    it("keeps cached identities on a 500 refresh and scoped Retry replaces them", async () => {
      const page = cliPage(entry);
      page.client.setQueryData(meQuery.queryKey, me);
      page.client.setQueryData(agentsQuery.queryKey, [agent(7, "bot-one")]);
      if (entry === "code") page.client.setQueryData(requestKey, pageRequest);
      const view = await page.render();
      await view.findByText(content);
      expect(
        view.getByRole("radio", { name: "Agent 7 @bot-one" }),
      ).toBeTruthy();
      await waitFor(() =>
        expect(
          page.client.getQueryState(agentsQuery.queryKey)?.fetchStatus,
        ).toBe("idle"),
      );

      page.agentsRead.mockRejectedValue(httpError("agents offline", 500));
      await act(async () => {
        await page.client.refetchQueries({ queryKey: agentsQuery.queryKey });
      });
      const notice = await view.findByText(/Couldn't refresh your agents/);
      expect(notice.title).toBe("agents offline");
      partOf(notice.closest('[role="status"]'), "refresh-failure");
      expect(view.getByText(content)).toBeTruthy();
      expect(
        view.getByRole("radio", { name: "Agent 7 @bot-one" }),
      ).toBeTruthy();
      expect(
        view.queryByText(/Couldn't refresh this request|Couldn't load/),
      ).toBeNull();
      expect(view.queryByText(/expired/i)).toBeNull();

      page.agentsRead.mockResolvedValue([agent(8, "bot-two")]);
      const meCalls = page.meRead.mock.calls.length;
      const requestCalls = page.requestRead.mock.calls.length;
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
      await view.findByRole("radio", { name: "Agent 8 @bot-two" });
      expect(
        view.queryByRole("radio", { name: "Agent 7 @bot-one" }),
      ).toBeNull();
      expect(view.queryByText(/Couldn't refresh your agents/)).toBeNull();
      await waitFor(() =>
        expect(page.meRead).toHaveBeenCalledTimes(meCalls + 1),
      );
      expect(page.requestRead).toHaveBeenCalledTimes(requestCalls);
    });

    it("keeps a cold 500 load failure visible during deferred Retry, then shows identities", async () => {
      const page = cliPage(entry);
      page.client.setQueryData(meQuery.queryKey, me);
      if (entry === "code") page.client.setQueryData(requestKey, pageRequest);
      page.agentsRead.mockRejectedValue(httpError("agents unavailable", 500));
      const view = await page.render();
      expect(await view.findByText("Couldn't load your agents")).toBeTruthy();
      // What failed is the title; the server's own words sit under it.
      expect(view.getByText("agents unavailable")).toBeTruthy();
      expect(
        view.queryByText(
          /Couldn't refresh your agents|Couldn't refresh this request/,
        ),
      ).toBeNull();
      expect(view.queryByText(/expired/i)).toBeNull();

      const retry = withResolvers<Agent[]>();
      page.agentsRead.mockReturnValue(retry.promise);
      const requestCalls = page.requestRead.mock.calls.length;
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(
          (view.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
            .disabled,
        ).toBe(true),
      );
      expect(view.getByText("Couldn't load your agents")).toBeTruthy();
      await act(async () => retry.resolve([agent(8, "bot-two")]));
      expect(await view.findByText(content)).toBeTruthy();
      expect(
        view.getByRole("radio", { name: "Agent 8 @bot-two" }),
      ).toBeTruthy();
      expect(view.queryByText(/Couldn't load your agents/)).toBeNull();
      expect(page.requestRead).toHaveBeenCalledTimes(requestCalls);
    });

    it("silences a cached-me 401 without hiding concrete content", async () => {
      const page = cliPage(entry);
      page.client.setQueryData(meQuery.queryKey, me);
      page.client.setQueryData(agentsQuery.queryKey, [agent(7, "bot-one")]);
      if (entry === "code") page.client.setQueryData(requestKey, pageRequest);
      const view = await page.render();
      await view.findByText(content);
      page.meRead.mockRejectedValue(httpError("session lost", 401));
      await act(async () => {
        await page.client.refetchQueries({ queryKey: meQuery.queryKey });
      });

      await waitFor(() =>
        expect(page.client.getQueryState(meQuery.queryKey)?.status).toBe(
          "error",
        ),
      );
      await waitFor(() => expect(view.getByText(content)).toBeTruthy());
      expect(
        view.getByRole("radio", { name: "Agent 7 @bot-one" }),
      ).toBeTruthy();
      expect(view.queryByText(/Couldn't refresh|Couldn't load/)).toBeNull();
      expect(view.queryByText(/expired/i)).toBeNull();
    });
  });

  it("keeps a cached code request on a 500 refresh and retries only that request", async () => {
    const page = cliPage("code");
    page.client.setQueryData(meQuery.queryKey, me);
    page.client.setQueryData(agentsQuery.queryKey, [agent(7, "bot-one")]);
    page.client.setQueryData(requestKey, pageRequest);
    const view = await page.render();
    await view.findByText("AB3D-EFGH");
    await waitFor(() =>
      expect(page.client.getQueryState(requestKey)?.fetchStatus).toBe("idle"),
    );

    page.requestRead.mockRejectedValue(httpError("request offline", 500));
    await act(async () => {
      await page.client.refetchQueries({ queryKey: requestKey });
    });
    const notice = await view.findByText(/Couldn't refresh this request/);
    expect(notice.title).toBe("request offline");
    partOf(notice.closest('[role="status"]'), "refresh-failure");
    expect(view.getByText("AB3D-EFGH")).toBeTruthy();
    expect(view.getByText("cli @ bot-one")).toBeTruthy();
    expect(
      view.queryByText(/Couldn't refresh your agents|Couldn't load/),
    ).toBeNull();
    expect(view.queryByText(/expired/i)).toBeNull();

    page.requestRead.mockResolvedValue({
      ...pageRequest,
      name: "cli @ renewed",
    });
    const meCalls = page.meRead.mock.calls.length;
    const agentsCalls = page.agentsRead.mock.calls.length;
    const requestCalls = page.requestRead.mock.calls.length;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(await view.findByText("cli @ renewed")).toBeTruthy();
    expect(view.queryByText("cli @ bot-one")).toBeNull();
    expect(view.queryByText(/Couldn't refresh this request/)).toBeNull();
    expect(page.requestRead).toHaveBeenCalledTimes(requestCalls + 1);
    expect(page.meRead).toHaveBeenCalledTimes(meCalls);
    expect(page.agentsRead).toHaveBeenCalledTimes(agentsCalls);
  });

  it("keeps a cold code-request 500 visible during deferred Retry, then shows the card", async () => {
    const page = cliPage("code");
    page.client.setQueryData(meQuery.queryKey, me);
    page.client.setQueryData(agentsQuery.queryKey, [agent(7, "bot-one")]);
    page.requestRead.mockRejectedValue(httpError("request unavailable", 500));
    const view = await page.render();
    expect(await view.findByText("Couldn't load this request")).toBeTruthy();
    expect(view.getByText("request unavailable")).toBeTruthy();
    expect(
      view.queryByText(
        /Couldn't refresh this request|Couldn't refresh your agents/,
      ),
    ).toBeNull();
    expect(view.queryByText(/expired/i)).toBeNull();

    const retry = withResolvers<CliAuthRequestInfo>();
    page.requestRead.mockReturnValue(retry.promise);
    const meCalls = page.meRead.mock.calls.length;
    const agentsCalls = page.agentsRead.mock.calls.length;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        (view.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    expect(view.getByText("Couldn't load this request")).toBeTruthy();
    await act(async () => retry.resolve(pageRequest));
    expect(await view.findByText("AB3D-EFGH")).toBeTruthy();
    expect(view.getByText("cli @ bot-one")).toBeTruthy();
    expect(view.queryByText(/Couldn't load this request/)).toBeNull();
    expect(page.meRead).toHaveBeenCalledTimes(meCalls);
    expect(page.agentsRead).toHaveBeenCalledTimes(agentsCalls);
  });

  it.each(["cold", "cached"] as const)(
    "replaces a %s refused code request with expired guidance",
    async (state) => {
      const page = cliPage("code");
      page.client.setQueryData(meQuery.queryKey, me);
      page.client.setQueryData(agentsQuery.queryKey, [agent(7, "bot-one")]);
      if (state === "cached") page.client.setQueryData(requestKey, pageRequest);
      else page.requestRead.mockRejectedValue(httpError("gone", 404));
      const view = await page.render();
      if (state === "cached") {
        await view.findByText("AB3D-EFGH");
        await waitFor(() =>
          expect(page.client.getQueryState(requestKey)?.fetchStatus).toBe(
            "idle",
          ),
        );
        page.requestRead.mockRejectedValue(httpError("gone", 404));
        await act(async () => {
          await page.client.refetchQueries({ queryKey: requestKey });
        });
      }

      expect(await view.findByText(/unknown or has expired/)).toBeTruthy();
      expect(view.queryByText("AB3D-EFGH")).toBeNull();
      expect(view.queryByText("cli @ bot-one")).toBeNull();
      expect(view.queryByRole("button", { name: "Authorize" })).toBeNull();
      expect(view.queryByText(/Couldn't refresh|Couldn't load/)).toBeNull();
    },
  );
});

describe("CliAuthPage and what the address holds (T-1041)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  const NOTE =
    "Enter the code from the terminal where you ran todou login --no-browser. A code that reached you any other way belongs to someone else's login.";
  const UNKNOWN =
    "This authorization request is unknown or has expired. Re-run todou login --no-browser in your terminal for a fresh code.";

  function open(initialEntry: string) {
    const page = cliPage("loopback");
    const grant = vi.spyOn(api, "createCliAuthGrant");
    const mints = [
      vi.spyOn(api, "createMyToken"),
      vi.spyOn(api, "issueAgentToken"),
    ];
    const view = renderWithProviders(<CliAuthPage />, page.client, {
      initialEntry,
    });
    return { ...page, view, grant, mints };
  }
  const field = async (view: RenderResult) =>
    (await view.findByRole("textbox", {
      name: "One-time code",
    })) as HTMLInputElement;

  it("tells a CLI that takes no grant to upgrade, and issues nothing", async () => {
    const { view, grant, mints } = open(
      "/?port=4321&state=s3cret&name=cli&delivery=post",
    );
    // Drawn as a card that is not there is (T-1184).
    const title = await view.findByRole("heading", {
      level: 1,
      name: "This todou CLI is too old to log in here",
    });
    const said = title.closest("[data-slot=empty-state]");
    expect(said?.textContent).toContain(
      "Run todou upgrade, then todou login again.",
    );
    const out = view.getByRole("link", { name: "All projects" });
    expect(out.getAttribute("href")).toBe("/projects");
    expect(partOf(out, "button").variant).toBe("outline");
    expect(view.queryByRole("button")).toBeNull();
    for (const call of [grant, ...mints]) expect(call).not.toHaveBeenCalled();
  });

  it.each([
    ["without a challenge", "/?port=4321&state=s3cret&grant=1"],
    ["with half a one", "/?port=4321&state=s3cret&grant=1&challenge=abc"],
    ["with a code as well", `${LOOPBACK_LINK}&code=AB3D-EFGH`],
  ])("calls a link %s invalid", async (_name, link) => {
    const { view, grant } = open(link);
    expect(
      await view.findByRole("heading", {
        level: 1,
        name: "Invalid CLI authorization request",
      }),
    ).toBeTruthy();
    expect(
      view.getByText(/Re-run/).closest("[data-slot=empty-state]")?.textContent,
    ).toContain("Re-run todou login and follow the link it prints.");
    expect(view.queryByRole("button")).toBeNull();
    expect(grant).not.toHaveBeenCalled();
  });

  it("reads grant=1 off a real address, and sends its challenge along", async () => {
    const submitted: HTMLFormElement[] = [];
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (
      this: HTMLFormElement,
    ) {
      submitted.push(this);
    });
    const { view, grant, mints } = open(LOOPBACK_LINK);
    grant.mockResolvedValue(granted(7));
    fireEvent.click(await view.findByRole("button", { name: "Authorize" }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(grant).toHaveBeenCalledWith({
      name: "cli @ test",
      target: { kind: "agent", id: 7 },
      challenge: CHALLENGE,
    });
    const form = submitted[0] as HTMLFormElement;
    expect([...new FormData(form).keys()].sort()).toEqual([
      "grant_id",
      "grant_secret",
      "issuer",
      "state",
    ]);
    for (const call of mints) expect(call).not.toHaveBeenCalled();
    form.remove();
  });

  it.each(["/", "/?code=AB3D-EFGH", "/?code=AB3DEFGH"])(
    "%s asks for the code, with none filled in or looked up",
    async (entry) => {
      const { view, requestRead } = open(entry);
      const input = await field(view);
      expect(input.value).toBe("");
      expect(input.placeholder).toBe("XXXX-XXXX");
      expect(view.container.textContent).toContain(NOTE);
      expect(view.queryByText("AB3D-EFGH")).toBeNull();
      expect(view.queryByRole("button", { name: "Authorize" })).toBeNull();
      expect(requestRead).not.toHaveBeenCalled();
    },
  );

  it("marks a code of the wrong shape and asks the server nothing", async () => {
    const { view, requestRead } = open("/");
    const input = await field(view);
    expect(input.getAttribute("aria-invalid")).toBeNull();
    // I, L, O and U are in no code.
    for (const code of ["", "AB3D", "AB3D-EFGO", "AB3D-EFGH9"]) {
      await enterCode(view, code);
      expect(input.getAttribute("aria-invalid"), code).toBe("true");
      expect(document.activeElement).toBe(input);
    }
    expect(requestRead).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "ab3d efgh" } });
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("shows the card for the code that was typed, and keeps it out of the address", async () => {
    const { view, requestRead } = open("/");
    const before = window.location.href;
    await enterCode(view, "ab3d-efgh");
    expect(await view.findByText("AB3D-EFGH")).toBeTruthy();
    expect(requestRead).toHaveBeenCalledWith("AB3DEFGH");
    expect(view.getByRole("button", { name: "Authorize" })).toBeTruthy();
    expect(view.queryByRole("textbox", { name: "One-time code" })).toBeNull();
    expect(window.location.href).toBe(before);
    expect(view.router.state.location.href).toBe("/");
  });

  it("says a code is unknown where it was typed, and takes the corrected one", async () => {
    const { view, requestRead } = open("/");
    requestRead.mockRejectedValue(httpError("gone", 404));
    await enterCode(view, "AB3D-EFGJ");
    await view.findByText(/unknown or has expired/);
    expect(view.container.textContent).toContain(UNKNOWN);
    const input = await field(view);
    expect(input.value).toBe("AB3D-EFGJ");
    expect(input.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(input, { target: { value: "AB3D-EFGH" } });
    expect(view.container.textContent).not.toContain(UNKNOWN);
    requestRead.mockResolvedValue(pageRequest);
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    expect(await view.findByRole("button", { name: "Authorize" })).toBeTruthy();
  });

  it("asks again for the same code when Continue is pressed again", async () => {
    const { view, requestRead } = open("/");
    requestRead.mockRejectedValue(httpError("gone", 404));
    await enterCode(view, "AB3D-EFGH");
    await view.findByText(/unknown or has expired/);
    requestRead.mockResolvedValue(pageRequest);
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    expect(await view.findByRole("button", { name: "Authorize" })).toBeTruthy();
    expect(requestRead).toHaveBeenCalledTimes(2);
  });
});

describe("safeRedirect", () => {
  it("allows only same-site paths", () => {
    expect(safeRedirect("/cli-auth?port=1&state=x")).toBe(
      "/cli-auth?port=1&state=x",
    );
    expect(safeRedirect("//evil.example")).toBeUndefined();
    expect(safeRedirect("https://evil.example")).toBeUndefined();
    expect(safeRedirect(42)).toBeUndefined();
  });
});
