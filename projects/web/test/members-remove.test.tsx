import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type {
  Agent,
  Me,
  Member,
  MemberRole,
  Project,
  UserRef,
} from "@todou/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentsQuery,
  api,
  membersQuery,
  meQuery,
  projectQuery,
} from "../src/api/queries.ts";
import { MembersSection } from "../src/pages/project-settings.tsx";
import { renderWithProviders } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

afterEach(() => vi.clearAllMocks());

const user = (
  id: number,
  login: string,
  display: string,
  owner: UserRef | null = null,
): UserRef => ({
  id,
  login,
  display_name: display,
  kind: owner === null ? "human" : "machine",
  avatar_url: null,
  owner: owner && { id: owner.id, login: owner.login },
});

const ALICE = user(1, "alice", "Alice");
const BOB = user(2, "bob", "Bob");
const CAROL = user(3, "carol", "Carol");
const BOB_BOT = user(12, "bob-bot", "Bob Bot", BOB);
const BOB_HELPER = user(13, "bob-helper", "Bob Helper", BOB);
const ALICE_BOT = user(14, "alice-bot", "Alice Bot", ALICE);

const at = "2026-01-01T00:00:00.000Z";
const member = (u: UserRef, role: MemberRole, owner_role?: MemberRole) => ({
  user: u,
  role,
  created_at: at,
  owner_role: owner_role ?? null,
});

const ROWS: Member[] = [
  member(ALICE, "admin"),
  member(BOB, "writer"),
  member(BOB_BOT, "reporter", "writer"),
  member(BOB_HELPER, "reader", "writer"),
  member(CAROL, "reporter"),
  member(ALICE_BOT, "reporter", "admin"),
];

const ME: Me = {
  ...ALICE,
  email: null,
  is_instance_admin: false,
  created_at: at,
};

async function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(membersQuery("todou").queryKey, ROWS);
  client.setQueryData(agentsQuery.queryKey, [] as Agent[]);
  client.setQueryData(meQuery.queryKey, ME);
  client.setQueryData(projectQuery("todou").queryKey, {
    id: 1,
    slug: "todou",
    name: "Potato field",
    description: "",
    created_at: at,
    viewer_role: "admin",
  } satisfies Project);
  const { container } = renderWithProviders(
    <MembersSection slug="todou" />,
    client,
  );
  await within(container).findByRole("heading", { name: "Members" });
  return container;
}

/** The Undo the last toast offered. */
function undoOfLastToast(): () => void {
  const call = vi.mocked(toast).mock.calls.at(-1);
  const action = (
    call?.[1] as { action?: { label: string; onClick: () => void } }
  )?.action;
  expect(action?.label).toBe("Undo");
  return action?.onClick as () => void;
}

describe("removing a member (T-761)", () => {
  it("asks before removing a person whose agents here leave with them, and sends nothing on Cancel", async () => {
    const remove = vi.spyOn(api, "removeMember").mockResolvedValue(undefined);
    await renderSection();

    fireEvent.click(screen.getByRole("button", { name: "Remove Bob" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Bob from Potato field?",
    });
    expect(dialog.textContent).toContain(
      "Their agents here leave with them: Bob Bot, Bob Helper.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove Bob" }));
    const again = await screen.findByRole("dialog");
    fireEvent.click(within(again).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("todou", 2));
    // Asked first, so no Undo afterwards.
    expect(toast).not.toHaveBeenCalled();
  });

  it("removes a person with no agents here at once, and Undo adds them back at their role", async () => {
    const remove = vi.spyOn(api, "removeMember").mockResolvedValue(undefined);
    const add = vi.spyOn(api, "addMember").mockResolvedValue(ROWS[4] as Member);
    await renderSection();

    fireEvent.click(screen.getByRole("button", { name: "Remove Carol" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("todou", 3));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toast).toHaveBeenCalledWith("Removed Carol", expect.anything());

    undoOfLastToast()();
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith("todou", {
        login: "carol",
        role: "reporter",
      }),
    );
  });

  it("removes somebody else's agent at once, and Undo adds it back by login", async () => {
    const remove = vi.spyOn(api, "removeMember").mockResolvedValue(undefined);
    const add = vi.spyOn(api, "addMember").mockResolvedValue(ROWS[3] as Member);
    const set = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    await renderSection();

    fireEvent.click(screen.getByRole("button", { name: "Remove Bob Helper" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("todou", 13));
    undoOfLastToast()();
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith("todou", {
        login: "bob-helper",
        role: "reader",
      }),
    );
    expect(set).not.toHaveBeenCalled();
  });

  it("removes my own agent at once, and Undo puts it back by id, which takes no admin", async () => {
    const remove = vi.spyOn(api, "removeMember").mockResolvedValue(undefined);
    const add = vi.spyOn(api, "addMember").mockResolvedValue(ROWS[5] as Member);
    const set = vi.spyOn(api, "setMember").mockResolvedValue(undefined);
    await renderSection();

    fireEvent.click(screen.getByRole("button", { name: "Remove Alice Bot" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("todou", 14));
    undoOfLastToast()();
    await waitFor(() =>
      expect(set).toHaveBeenCalledWith("todou", 14, "reporter"),
    );
    expect(add).not.toHaveBeenCalled();
  });

  it("names each role control after its member and gives it no title", async () => {
    const container = await renderSection();
    const role = screen.getByRole("combobox", { name: "Role of Bob Bot" });
    expect(role.getAttribute("title")).toBeNull();
    expect(container.querySelector("[title]")).toBeNull();
  });
});
