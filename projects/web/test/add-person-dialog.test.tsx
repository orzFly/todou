import { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { INVITE_ROLES, type InviteCreated } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  authModeQuery,
  invitesQuery,
  versionQuery,
} from "../src/api/queries.ts";
import { AddPersonDialog } from "../src/components/settings/add-person-dialog.tsx";
import { renderWithProviders } from "./render.tsx";

const TOKEN = "k3Vx9QmT2bWc8LrY5nHs7PdFz4JuGa1E";
const MADE: InviteCreated = {
  id: 7,
  prefix: TOKEN.slice(0, 6),
  token: TOKEN,
  role: "reporter",
  single_use: true,
  joined: 0,
  created_by: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  created_at: "2026-01-01T00:00:00.000Z",
  expires_at: "2026-01-08T00:00:00.000Z",
};

async function openDialog(
  mode: "single" | "oidc" | "forward" = "oidc",
  origin?: string,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(authModeQuery.queryKey, { mode });
  client.setQueryData(versionQuery.queryKey, {
    version: "0",
    ...(origin === undefined ? {} : { public_origin: origin }),
  });
  renderWithProviders(<AddPersonDialog slug="todou" />, client);
  fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
  await screen.findByRole("dialog", { name: "Add a person" });
  return client;
}

const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));

/** Radix's Select opens on a pointer it can follow; a key does as well. */
async function optionsOf(label: string) {
  fireEvent.keyDown(screen.getByLabelText(label), { key: "Enter" });
  const list = await screen.findByRole("listbox");
  const options = within(list).getAllByRole("option");
  return {
    names: options.map((option) => option.textContent),
    pick: (name: string) =>
      fireEvent.click(within(list).getByRole("option", { name })),
    close: () => fireEvent.keyDown(list, { key: "Escape" }),
  };
}

const held = () => {
  let settle: { land: () => void; refuse: (error: Error) => void } | undefined;
  const spy = vi.spyOn(api, "createInvite").mockImplementation(
    () =>
      new Promise((land, refuse) => {
        settle = { land: () => land(MADE), refuse };
      }),
  );
  /** A press sends the request a moment after it. */
  const sent = () =>
    waitFor(() => {
      if (settle === undefined) throw new Error("nothing was sent");
      return settle;
    });
  return {
    spy,
    land: async () => {
      const { land } = await sent();
      await act(async () => land());
    },
    refuse: async () => {
      const { refuse } = await sent();
      await act(async () => refuse(new Error("no room")));
    },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("adding a person (T-674)", () => {
  it("starts with a login, and the other way keeps what was typed", async () => {
    await openDialog();
    const login = () => screen.getByLabelText<HTMLInputElement>("Login");
    expect(button("By login").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(login());
    fireEvent.change(login(), { target: { value: "dana" } });
    press("With a link");
    expect(screen.queryByLabelText("Login")).toBeNull();
    expect(screen.getByLabelText("Role").textContent).toBe("reporter");
    expect(screen.getByLabelText("For").textContent).toBe("One person");
    expect(screen.getByLabelText("Expires").textContent).toBe("In 7 days");
    press("By login");
    expect(login().value).toBe("dana");
    expect(document.activeElement).not.toBe(login());
  });

  it("offers admin to a login and not by a link", async () => {
    await openDialog();
    const byLogin = await optionsOf("Role");
    expect(byLogin.names).toContain("admin");
    byLogin.close();
    press("With a link");
    expect((await optionsOf("Role")).names).toEqual([...INVITE_ROLES]);
  });

  it.each([
    ["single", false],
    ["forward", true],
  ] as const)("in %s mode, links are offered: %s", async (mode, offered) => {
    await openDialog(mode);
    expect(screen.queryByRole("button", { name: "With a link" }) !== null).toBe(
      offered,
    );
    expect(screen.getByLabelText("Login")).toBeTruthy();
  });

  it("sends the three choices as they stand", async () => {
    const { spy } = held();
    await openDialog();
    press("With a link");
    (await optionsOf("Role")).pick("guest");
    (await optionsOf("For")).pick("Anyone with the link");
    const expires = await optionsOf("Expires");
    expect(expires.names).toEqual(["In 1 day", "In 7 days", "In 30 days"]);
    expires.pick("In 1 day");
    press("Create link");
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("todou", {
        role: "guest",
        single_use: false,
        expires_in_days: 1,
      }),
    );
  });

  it("shows the address once, and only Done takes it away", async () => {
    const { land } = held();
    const client = await openDialog("oidc", "https://todou.example");
    client.setQueryData(invitesQuery("todou").queryKey, []);
    press("With a link");
    press("Create link");
    await land();

    const dialog = screen.getByRole("dialog", { name: "Invite link created" });
    const field =
      within(dialog).getByLabelText<HTMLInputElement>("Invite link");
    expect(field.value).toBe(`https://todou.example/invite/${TOKEN}`);
    expect(field.readOnly).toBe(true);
    expect(document.activeElement).toBe(button("Copy link"));
    expect(client.getQueryState(["invites", "todou"])?.isInvalidated).toBe(
      true,
    );

    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.getByLabelText("Invite link")).toBeTruthy();

    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(button("Add person")),
    );
    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
    expect(document.documentElement.outerHTML).not.toContain("invite/");

    press("Add person");
    expect(
      await screen.findByRole("dialog", { name: "Add a person" }),
    ).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  });

  it("goes by this page's own address where the deployment declares none", async () => {
    const { land } = held();
    await openDialog("oidc");
    press("With a link");
    press("Create link");
    await land();
    expect(screen.getByLabelText<HTMLInputElement>("Invite link").value).toBe(
      `${window.location.origin}/invite/${TOKEN}`,
    );
  });

  it("comes back with the address of a link made after it was closed", async () => {
    const { land } = held();
    await openDialog();
    press("With a link");
    press("Create link");
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await land();
    expect(
      await screen.findByRole("dialog", { name: "Invite link created" }),
    ).toBeTruthy();
  });

  it("says why there is no link, and keeps the choices", async () => {
    const { refuse } = held();
    await openDialog();
    press("With a link");
    (await optionsOf("Role")).pick("writer");
    press("Create link");
    await refuse();
    expect(screen.getByText("Couldn't create the link.")).toBeTruthy();
    expect(screen.getByText("no room")).toBeTruthy();
    expect(screen.getByLabelText("Role").textContent).toBe("writer");
    expect(button("Create link").hasAttribute("disabled")).toBe(false);
  });
});
