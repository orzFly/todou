import { TimestampProvider } from "@orz/ui/components/timestamp";
import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Invite, MemberRole } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, invitesQuery, projectQuery } from "../src/api/queries.ts";
import { expiresIn } from "../src/lib/expires-in.ts";
import { InviteLinksSection } from "../src/pages/project-settings.tsx";
import { renderWithProviders } from "./render.tsx";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const invite = (id: number, over: Partial<Invite> = {}): Invite => ({
  id,
  prefix: `abcde${id}`,
  role: "reporter",
  single_use: true,
  joined: 0,
  created_by: {
    id: 1,
    login: "alice",
    display_name: "Alice Weber",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  created_at: new Date(NOW).toISOString(),
  expires_at: new Date(NOW + 7 * 24 * HOUR - 1000).toISOString(),
  ...over,
});

async function renderSection(role: MemberRole, invites?: Invite[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(projectQuery("todou").queryKey, {
    id: 1,
    slug: "todou",
    name: "Todou",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  });
  if (invites) client.setQueryData(invitesQuery("todou").queryKey, invites);
  const view = renderWithProviders(
    <TimestampProvider now={NOW}>
      <InviteLinksSection slug="todou" />
      <span data-testid="mounted" />
    </TimestampProvider>,
    client,
  );
  await view.findByTestId("mounted");
  return view;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the invite links of a project (T-674)", () => {
  it("is no group at all while there are none", async () => {
    const { container } = await renderSection("admin", []);
    expect(container.textContent).toBe("");
  });

  it("is an admin's: nobody else is shown it, or asks", async () => {
    const list = vi.spyOn(api, "listInvites").mockResolvedValue([invite(1)]);
    for (const role of ["writer", "reporter", "reader", "guest"] as const) {
      const { container, unmount } = await renderSection(role);
      expect(container.textContent, role).toBe("");
      unmount();
    }
    expect(list).not.toHaveBeenCalled();
    await renderSection("admin");
    expect(
      await screen.findByRole("heading", { level: 2, name: "Invite links" }),
    ).toBeTruthy();
    expect(list).toHaveBeenCalledWith("todou");
  });

  it("says of each what it gives, to how many, until when, and whose it is", async () => {
    await renderSection("admin", [
      invite(3),
      invite(2, { role: "reader", single_use: false, joined: 3 }),
      invite(1, {
        role: "guest",
        single_use: false,
        expires_at: new Date(NOW + 5 * HOUR).toISOString(),
      }),
    ]);
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "reporterOne personabcde3… · expires in 7 days · by Alice Weber",
      "readerAnyone with the link · 3 joinedabcde2… · expires in 7 days · by Alice Weber",
      "guestAnyone with the linkabcde1… · expires in 5 hours · by Alice Weber",
    ]);
  });

  it("asks before it revokes one, and once", async () => {
    const revoke = vi.spyOn(api, "revokeInvite").mockResolvedValue(undefined);
    const list = vi.spyOn(api, "listInvites").mockResolvedValue([invite(2)]);
    await renderSection("admin", [invite(2), invite(1)]);
    const button = () =>
      screen.getByRole("button", { name: "Revoke the link abcde1…" });

    fireEvent.click(button());
    const first = await screen.findByRole("dialog", {
      name: "Revoke the link abcde1…?",
    });
    fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(revoke).not.toHaveBeenCalled();

    fireEvent.click(button());
    const again = await screen.findByRole("dialog");
    fireEvent.click(within(again).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("todou", 1));
    await waitFor(() =>
      expect(screen.getAllByRole("listitem")).toHaveLength(1),
    );
    expect(list).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledTimes(1);
  });
});

describe("expiresIn", () => {
  it.each([
    [30 * 24, "expires in 30 days"],
    [7 * 24 - 0.01, "expires in 7 days"],
    [24 - 0.01, "expires tomorrow"],
    [23, "expires in 23 hours"],
    [1, "expires in 1 hour"],
    [0.4, "expires in 24 minutes"],
    [0.001, "expires in 1 minute"],
    [0, "expired"],
    [-3, "expired"],
  ])("%s hours ahead: %s", (hours, said) => {
    expect(expiresIn(new Date(NOW + hours * HOUR).toISOString(), NOW)).toBe(
      said,
    );
  });
});
