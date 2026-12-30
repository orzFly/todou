import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type Agent,
  type Issue,
  type Macro,
  type Me,
  type Member,
  type Project,
  type Settings,
  type Status,
  type TimelineComment,
  TodouError,
  type TokenListItem,
} from "@todou/shared";
import { type ReactElement, useState } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insightsSettingsQuery } from "../src/api/insights.ts";
import { macrosQuery, projectMacrosQuery } from "../src/api/macros.ts";
import {
  adminProjectsQuery,
  agentsQuery,
  api,
  authModeQuery,
  labelsQuery,
  membersQuery,
  meQuery,
  myTokensQuery,
  projectCreationSettingsQuery,
  projectQuery,
  projectsQuery,
  statusesQuery,
  userProjectLimitQuery,
} from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { AccountEditDialog } from "../src/components/admin/account-edit-dialog.tsx";
import { ProjectLimitSection } from "../src/components/admin/project-limit-section.tsx";
import { SignInSection } from "../src/components/admin/sign-in-section.tsx";
import { StatusesSection } from "../src/components/settings/statuses-section.tsx";
import { ReviewSubmitDialog } from "../src/components/spec/review-submit.tsx";
import { CommentItem } from "../src/components/timeline/comment-item.tsx";
import { AdminProjectsPage } from "../src/pages/admin-projects.tsx";
import { AgentTokensSection } from "../src/pages/agent-settings.tsx";
import { AgentsSettingsPage } from "../src/pages/agents-settings.tsx";
import { BodyBlock, TitleBlock } from "../src/pages/issue-detail.tsx";
import {
  MacrosSection,
  MacrosSettingsPage,
} from "../src/pages/macros-settings.tsx";
import { ProfileSettingsPage } from "../src/pages/profile-settings.tsx";
import {
  LabelsSection,
  MembersSection,
  ProjectSection,
  ReferencesSection,
  SlugSection,
} from "../src/pages/project-settings.tsx";
import { TokensSettingsPage } from "../src/pages/tokens-settings.tsx";
import { adminAccount } from "./admin-server.tsx";
import { cmCount, cmGetValue, cmSetValue } from "./cm.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * T-1180: a save the server refuses is said where it was made for as long as
 * the form is there — under the field it is about, with the focus on it, else
 * over the buttons — and in a toast once the form is closed or gone. T-1195
 * brought the card page's forms to it, and T-1204 a review of a spec and a new
 * card, which is in `new-issue-triage`.
 */

const alice = {
  id: 2,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const ME: Me = {
  ...alice,
  email: null,
  is_instance_admin: true,
  created_at: "2026-01-01T00:00:00Z",
};
const PROJECT: Project = {
  id: 1,
  slug: "todou",
  name: "todou",
  description: "",
  created_at: "2026-08-01T00:00:00.000Z",
  viewer_role: "admin",
};
const TODO: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#6b7280",
  position: 0,
  is_default: true,
  remind_once: false,
};
const NEXT: Status = { ...TODO, id: 2, name: "Next", is_default: false };
const BOT: Agent = {
  id: 5,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine",
  avatar_url: null,
  owner: { id: 2, login: "alice" },
  email: null,
  is_instance_admin: false,
  created_at: "2026-08-28T00:00:00Z",
  disabled_at: null,
};
const TOKEN: TokenListItem = {
  id: 11,
  name: "cli",
  prefix: "todou_pat_fall",
  created_at: "2026-08-01T00:00:00Z",
  last_used_at: null,
  expires_at: null,
  scopes: [],
  revoked_at: null,
  holder: alice,
};
const ACCOUNT = adminAccount(3, "bob", "Bob");
const MACRO: Macro = {
  id: 1,
  kind: "comment",
  project: null,
  personal: true,
  name: "One",
  title: null,
  body: "text",
  position: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const COMMENT: TimelineComment = {
  type: "comment",
  id: 1234,
  author: alice,
  body: "the first draft",
  component: null,
  created_at: "2026-08-11T00:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
};
const ISSUE = {
  id: 11,
  number: 7,
  title: "Fix the potato",
  body: "the first draft",
  status: TODO,
  author: alice,
  assignees: [],
  labels: [],
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
  body_edited_at: null,
} as unknown as Issue;

function client() {
  const all = testQueryClient();
  const statuses = [TODO, NEXT];
  all.setQueryData(meQuery.queryKey, ME);
  all.setQueryData(projectQuery("todou").queryKey, PROJECT);
  all.setQueryData(projectsQuery.queryKey, []);
  all.setQueryData(labelsQuery("todou").queryKey, [
    { id: 1, name: "area:web", color: "#3b82f6" },
  ]);
  all.setQueryData(statusesQuery("todou").queryKey, statuses);
  all.setQueryData(insightsSettingsQuery("todou").queryKey, {
    version: "1",
    source: "default",
    roles: statuses.map((s) => ({ status_id: s.id, role: "remaining" })),
  } as unknown as Settings);
  all.setQueryData(referenceConfigQuery("todou").queryKey, {
    format: { prefix: null, history: [] },
    autolinks: [],
  });
  all.setQueryData(membersQuery("todou").queryKey, [
    { user: ME, role: "admin", created_at: ME.created_at } as Member,
  ]);
  all.setQueryData(agentsQuery.queryKey, [BOT]);
  all.setQueryData(myTokensQuery.queryKey, [TOKEN]);
  all.setQueryData(["agent-tokens", BOT.id], [TOKEN]);
  all.setQueryData(authModeQuery.queryKey, {
    mode: "oidc",
    providers: [{ id: "home", label: "Home SSO" }],
  } as never);
  all.setQueryData(projectCreationSettingsQuery.queryKey, {
    who: "everyone",
    per_user_limit: null,
  });
  all.setQueryData(userProjectLimitQuery(ACCOUNT.id).queryKey, {
    override: null,
  });
  all.setQueryData(adminProjectsQuery.queryKey, []);
  all.setQueryData(macrosQuery.queryKey, [MACRO]);
  all.setQueryData(projectMacrosQuery("todou").queryKey, [
    { ...MACRO, personal: false },
  ]);
  return all;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** Pressed as a pointer does, which puts the focus on it. */
const press = async (name: string | RegExp) => {
  const [first] = await screen.findAllByRole("button", { name });
  first?.focus();
  fireEvent.click(first as HTMLElement);
};
const field = (name: string) =>
  screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = async (name: string, value: string) => {
  fireEvent.change(await screen.findByRole("textbox", { name }), {
    target: { value },
  });
};
const settled = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });

type Case = {
  what: string;
  /** The write that is refused. */
  save: keyof typeof api;
  ui: ReactElement;
  /** Opens the form and types in it. */
  fill: () => Promise<void>;
  submit: string;
  /** The field a refusal can be about, and the one the server gives for it. */
  about?: { field: string; code: string; status: number };
  /** The sentence for a refusal about no field. */
  says: string;
  /** Closes the form; one that is always there has no way to. */
  close?: () => Promise<void>;
};

const cancel = () => press("Cancel");
const dismiss = async () => {
  fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
};

/** A Markdown editor in the timeline, opened by its pencil. */
const editing = (pencil: string): Pick<Case, "fill" | "submit" | "close"> => ({
  fill: async () => {
    await press(pencil);
    await waitFor(() => expect(cmCount(document.body)).toBe(1));
    cmSetValue(document.body, "the second draft");
  },
  submit: "Save",
  close: async () => {
    await cancel();
    await press("Discard");
  },
});

/** The review of a spec, as the button beside its title opens it. */
function Review() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Finish review
      </button>
      <ReviewSubmitDialog
        slug="todou"
        issueNumber={7}
        currentVersion={2}
        drafts={[]}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

const CASES: Case[] = [
  {
    what: "a new label",
    save: "createLabel",
    ui: <LabelsSection slug="todou" />,
    fill: async () => {
      await press("New label");
      await type("Name", "area:cli");
    },
    submit: "Create",
    about: { field: "Name", code: "conflict", status: 409 },
    says: "Couldn't create the label area:cli",
    close: cancel,
  },
  {
    what: "a label",
    save: "updateLabel",
    ui: <LabelsSection slug="todou" />,
    fill: async () => {
      await press("edit label area:web");
      await type("Name", "area:cli");
    },
    submit: "Save",
    about: { field: "Name", code: "conflict", status: 409 },
    says: "Couldn't save the label area:web",
    close: cancel,
  },
  {
    what: "a new status",
    save: "createStatus",
    ui: <StatusesSection slug="todou" />,
    fill: async () => {
      await press("New status");
      await type("Name", "Review");
    },
    submit: "Create",
    about: { field: "Name", code: "conflict", status: 409 },
    says: "Couldn't create the status",
    close: cancel,
  },
  {
    what: "a status",
    save: "updateStatus",
    ui: <StatusesSection slug="todou" />,
    fill: async () => {
      await press("edit status Next");
      await type("Name", "Soon");
    },
    submit: "Save",
    about: { field: "Name", code: "conflict", status: 409 },
    says: "Couldn't save the status",
    close: cancel,
  },
  {
    what: "a project's name",
    save: "updateProject",
    ui: <ProjectSection slug="todou" />,
    fill: () => type("Name", "potato"),
    submit: "Save",
    says: "Couldn't update the project",
  },
  {
    what: "a project's slug",
    save: "updateProject",
    ui: <SlugSection slug="todou" />,
    fill: () => type("Slug", "potato"),
    submit: "Rename",
    about: { field: "Slug", code: "conflict", status: 409 },
    says: "Couldn't rename to potato",
  },
  {
    what: "the reference format",
    save: "setReferenceFormat",
    ui: <ReferencesSection slug="todou" />,
    fill: () => type("Issue reference format", "T"),
    submit: "Save",
    about: {
      field: "Issue reference format",
      code: "validation_failed",
      status: 422,
    },
    says: "Couldn't change the reference format",
  },
  {
    what: "an autolink",
    save: "createAutolink",
    ui: <ReferencesSection slug="todou" />,
    fill: async () => {
      await type("Prefix", "GH-");
      await type("URL template", "https://a.example/<num>");
    },
    submit: "Add",
    about: { field: "Prefix", code: "validation_failed", status: 422 },
    says: "Couldn't add the autolink GH-",
  },
  {
    what: "a person to add",
    save: "addMember",
    ui: <MembersSection slug="todou" />,
    fill: async () => {
      await press("Add person");
      await type("Login", "bob");
    },
    submit: "Add",
    about: { field: "Login", code: "not_found", status: 404 },
    says: "Couldn't add bob",
    close: cancel,
  },
  {
    what: "my profile",
    save: "updateMe",
    ui: <ProfileSettingsPage />,
    fill: () => type("Login", "bob"),
    submit: "Save changes",
    about: { field: "Login", code: "conflict", status: 409 },
    says: "Couldn't update your profile",
  },
  {
    what: "a new agent",
    save: "createAgent",
    ui: <AgentsSettingsPage />,
    fill: async () => {
      await press("New agent");
      await type("Login", "bot-two");
    },
    submit: "Create agent",
    about: { field: "Login", code: "conflict", status: 409 },
    says: "Couldn't create the agent",
    close: dismiss,
  },
  {
    what: "a token of mine",
    save: "createMyToken",
    ui: <TokensSettingsPage />,
    fill: () => type("Name", "ci"),
    submit: "Generate token",
    says: "Couldn't generate the token",
  },
  {
    what: "an agent's token",
    save: "issueAgentToken",
    ui: <AgentTokensSection agent={BOT} />,
    fill: () => type("Name", "ci"),
    submit: "Generate token",
    says: "Couldn't generate the token",
  },
  {
    what: "a token's scopes",
    save: "updateMyToken",
    ui: <TokensSettingsPage />,
    fill: async () => {
      await press("Edit scopes of cli");
      const popover = within(await screen.findByRole("dialog"));
      fireEvent.click(popover.getByRole("checkbox", { name: /^auth/ }));
    },
    submit: "Save scopes",
    says: "Couldn't change the scopes of cli",
    close: dismiss,
  },
  {
    what: "somebody's account",
    save: "updateAdminUser",
    ui: <AccountEditDialog account={ACCOUNT} onRenamed={() => {}} />,
    fill: async () => {
      await press("Edit…");
      await type("Login", "alice");
    },
    submit: "Save changes",
    about: { field: "Login", code: "conflict", status: 409 },
    says: "Couldn't update the profile",
    close: dismiss,
  },
  {
    what: "a sign-in to add",
    save: "bindAdminUserIdentity",
    ui: <SignInSection account={ACCOUNT} self={false} />,
    fill: async () => {
      await press("Add…");
      await type("Subject", "home-42");
    },
    submit: "Add",
    about: { field: "Subject", code: "identity_taken", status: 409 },
    says: "Couldn't add the sign-in",
    close: dismiss,
  },
  {
    what: "somebody's project limit",
    save: "putUserProjectLimit",
    ui: <ProjectLimitSection account={ACCOUNT} />,
    fill: async () => {
      fireEvent.click(await screen.findByRole("radio", { name: "No limit" }));
    },
    submit: "Save",
    says: "Couldn't save the project limit",
  },
  {
    what: "who can create projects",
    save: "putProjectCreationSettings",
    ui: <AdminProjectsPage />,
    fill: async () => {
      fireEvent.click(
        await screen.findByRole("radio", { name: "Instance admins only" }),
      );
    },
    submit: "Save",
    says: "Couldn't save who can create projects",
  },
  {
    what: "a macro of mine",
    save: "createMyMacro",
    ui: <MacrosSettingsPage />,
    fill: async () => {
      await press("New macro");
      await type("Name", "Two");
      cmSetValue(await screen.findByRole("dialog"), "text");
    },
    submit: "Save",
    about: { field: "Where", code: "validation_failed", status: 422 },
    says: "Couldn't save the macro",
    close: dismiss,
  },
  {
    what: "a project's macro",
    save: "updateProjectMacro",
    ui: <MacrosSection slug="todou" />,
    fill: async () => {
      await press("Edit One");
      await type("Name", "Two");
    },
    submit: "Save",
    says: "Couldn't save the macro",
    close: dismiss,
  },
  {
    what: "a card's title",
    save: "updateIssue",
    ui: <TitleBlock slug="todou" issue={ISSUE} />,
    fill: async () => {
      await press("edit title");
      // A new comment does not take the page away from it (T-1311).
      expect(
        screen.getByLabelText("Title").closest("[data-in-hand]"),
      ).not.toBeNull();
      await type("Title", "Fix the potatoes");
    },
    submit: "save title",
    about: { field: "Title", code: "validation_failed", status: 422 },
    says: "Couldn't save the title",
    close: () => press("cancel"),
  },
  {
    what: "a card's description",
    save: "updateIssue",
    ui: <BodyBlock slug="todou" issue={ISSUE} />,
    ...editing("edit body"),
    says: "Couldn't save the body",
  },
  {
    what: "a comment",
    save: "updateComment",
    ui: (
      <CommentItem
        slug="todou"
        issueNumber={7}
        comment={COMMENT}
        viewer={{ id: alice.id, role: "reporter" }}
      />
    ),
    ...editing("edit comment"),
    says: "Couldn't save the comment",
  },
  {
    what: "an action",
    save: "updateComment",
    ui: (
      <CommentItem
        slug="todou"
        issueNumber={7}
        comment={{ ...COMMENT, kind: "action", body: "digs" }}
        viewer={{ id: alice.id, role: "reporter" }}
      />
    ),
    fill: async () => {
      fireEvent.pointerDown(
        await screen.findByRole("button", { name: "Comment actions" }),
        { button: 0, ctrlKey: false },
      );
      fireEvent.click(await screen.findByText("Edit action"));
      await type("Edit action", "digs deep");
    },
    submit: "Save",
    says: "Couldn't save the action",
    close: cancel,
  },
  {
    what: "a review",
    save: "submitSpecReview",
    ui: <Review />,
    fill: async () => {
      await press("Finish review");
      await waitFor(() => expect(cmCount(document.body)).toBe(1));
      cmSetValue(document.body, "the second draft");
    },
    submit: "Comment",
    says: "Couldn't submit the review",
    close: cancel,
  },
];

let refuse: (error: Error) => Promise<void>;

/** The form with its save on the way. */
async function send({ save, ui, fill, submit }: Case) {
  const write = vi
    .spyOn(
      api as unknown as Record<string, () => Promise<unknown>>,
      save as string,
    )
    .mockImplementation(
      () =>
        new Promise((_land, reject) => {
          refuse = (error) => {
            reject(error);
            return settled();
          };
        }),
    );
  const view = renderWithProviders(ui, client());
  await fill();
  const go = await screen.findByRole("button", { name: submit });
  await waitFor(() => expect(go).toHaveProperty("disabled", false));
  go.focus();
  fireEvent.click(go);
  await waitFor(() => expect(write).toHaveBeenCalled());
  return view;
}

const described = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => (id === "" ? "" : document.getElementById(id)?.textContent));

/** The field, whatever kind of control it is. */
const control = (name: string) => screen.getByLabelText(name);

let failed: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  failed = vi.spyOn(toast, "error").mockImplementation(() => 0);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(hasUnsavedWork()).toBe(false);
});

const LOST = new TypeError("Failed to fetch");

describe.each(CASES.filter((c) => c.about !== undefined))("$what", (c) => {
  const { field: name, code, status } = c.about as NonNullable<Case["about"]>;

  it("is marked at the field it is refused for, with the focus on it", async () => {
    await send(c);
    await refuse(new TodouError(status, code, "the server's own words"));
    const box = control(name);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(described(box)).toContain("the server's own words");
    expect(document.activeElement).toBe(box);
    expect(failed).not.toHaveBeenCalled();
    // Nothing else says it: the focus has it read out.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(`${c.says}.`)).toBeNull();
  });
});

describe.each(CASES)("$what", (c) => {
  it("is said over the buttons when no field is to blame", async () => {
    await send(c);
    await refuse(LOST);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(`${c.says}.Failed to fetch`);
    expect(failed).not.toHaveBeenCalled();
    expect(document.querySelector("[aria-invalid=true]")).toBeNull();

    // Gone while it is tried again, and said again.
    await press(c.submit);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await refuse(LOST);
    expect(screen.getByRole("alert")).not.toBe(alert);
  });

  it("is a toast once the page is gone", async () => {
    const { unmount } = await send(c);
    unmount();
    await refuse(LOST);
    expect(failed).toHaveBeenCalledWith(c.says, {
      description: "Failed to fetch",
    });
  });
});

describe.each(CASES.filter((c) => c.close !== undefined))("$what", (c) => {
  it("is a toast once the form is closed, and not in the next one opened", async () => {
    await send(c);
    await c.close?.();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: c.submit })).toBeNull(),
    );
    await refuse(LOST);
    expect(failed).toHaveBeenCalledWith(c.says, {
      description: "Failed to fetch",
    });
    await c.fill();
    expect(screen.queryByText("Failed to fetch")).toBeNull();
  });

  it("is a toast when the form has been closed and opened again", async () => {
    await send(c);
    await c.close?.();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: c.submit })).toBeNull(),
    );
    await c.fill();
    await refuse(LOST);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Failed to fetch")).toBeNull();
  });
});

const LABEL = CASES[0] as Case;
const PROFILE = CASES.find((c) => c.save === "updateMe") as Case;
const TAKEN = new TodouError(409, "conflict", 'login "bob" is already taken');

describe("the mark on a field", () => {
  it("goes with the first edit of that field", async () => {
    await send(PROFILE);
    await refuse(TAKEN);
    await type("Display name", "Bob");
    expect(field("Login").getAttribute("aria-invalid")).toBe("true");
    await type("Login", "bobby");
    expect(field("Login").getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByText(TAKEN.message)).toBeNull();
  });

  it("is on the field the server's schema names, in its words", async () => {
    await send(PROFILE);
    await refuse(
      new TodouError(422, "validation_failed", "✖ prettified", [
        { path: ["login"], message: "this login is reserved" },
        { path: ["display_name"], message: "too long" },
      ]),
    );
    expect(described(field("Login"))).toContain("this login is reserved");
    expect(described(field("Display name"))).toEqual(["too long"]);
    // The first of the two on the page.
    expect(document.activeElement).toBe(field("Display name"));
    expect(screen.queryByText(/prettified/)).toBeNull();
  });

  it("is said aloud where the focus has nowhere to go: it is there already", async () => {
    await send(PROFILE);
    field("Login").focus();
    fireEvent.submit(field("Login").form as HTMLFormElement);
    await settled();
    await refuse(TAKEN);
    expect(screen.getByRole("alert").textContent).toBe(TAKEN.message);
    expect(document.activeElement).toBe(field("Login"));
  });

  it("leaves the focus with a reader who has gone on to something else", async () => {
    await send(PROFILE);
    field("Display name").focus();
    await refuse(TAKEN);
    expect(document.activeElement).toBe(field("Display name"));
    expect(field("Login").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe(TAKEN.message);
  });
});

describe("an editor", () => {
  const cases = CASES.filter(({ what }) =>
    /description|a comment|a review/.test(what),
  );
  const text = () =>
    document.querySelector("[contenteditable=true]") as HTMLElement;

  it.each(cases)(
    "$what has the server's words under it, and the focus",
    async (c) => {
      await send(c);
      await refuse(
        new TodouError(422, "validation_failed", "✖ prettified", [
          { path: ["body"], message: "too long" },
        ]),
      );
      // No description to read them with, so they are said as they appear.
      expect(screen.getByRole("alert").textContent).toBe("too long");
      expect(document.activeElement).toBe(text());
      expect(cmGetValue(document.body)).toBe("the second draft");
      expect(failed).not.toHaveBeenCalled();
      cmSetValue(document.body, "short");
      await waitFor(() => expect(screen.queryByText("too long")).toBeNull());
    },
  );
});

it("takes one failure back when a later save of the same box lands", async () => {
  const c = CASES.find(({ what }) => what === "a card's title") as Case;
  await send(c);
  await refuse(LOST);
  vi.spyOn(api, "updateIssue").mockImplementation(async () => {
    // Typed on while it is on its way, so the box stays.
    await type("Title", "Fix all the potatoes");
    return ISSUE;
  });
  await press("save title");
  await settled();
  expect(field("Title").value).toBe("Fix all the potatoes");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says two saves of one box that fail alike once", async () => {
  await send(CASES.find(({ what }) => what === "a card's title") as Case);
  await press("save title");
  await refuse(LOST);
  // The second waited its turn.
  await waitFor(() => expect(api.updateIssue).toHaveBeenCalledTimes(2));
  await refuse(LOST);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
});

describe("a form that is scrolled out of sight", () => {
  const TITLE = CASES.find(({ what }) => what === "a card's title") as Case;
  /** Lays everything out at `top`, in a window 600 high under a header. */
  function place(at: { top: number }) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, at.top, 300, 40),
    );
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      600,
    );
    document.elementsFromPoint = (_x, y) => [
      ...(y < 50 ? [document.createElement("header")] : []),
      document.documentElement,
    ];
  }
  afterEach(() => {
    delete (document as Partial<Document>).elementsFromPoint;
  });

  it.each([
    ["in view", 100, 0],
    ["over the window", -200, 1],
    ["under the header", 5, 1],
    ["below the window", 700, 1],
  ])("%s: toasts as it has to", async (_where, top, toasts) => {
    const at = { top: 100 };
    place(at);
    await send(TITLE);
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    at.top = top;
    await refuse(new TodouError(422, "validation_failed", "no"));
    expect(described(control("Title"))).toContain("no");
    expect(failed).toHaveBeenCalledTimes(toasts);
    // The focus would take the page along.
    expect(focus).toHaveBeenCalledTimes(toasts === 0 ? 1 : 0);
    if (toasts === 0) {
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    }
  });
});

it("says nothing in the row of another label, opened since", async () => {
  await send(LABEL);
  await press("edit label area:web");
  await refuse(new TodouError(409, "conflict", "taken"));
  expect(failed).toHaveBeenCalledWith(LABEL.says, { description: "taken" });
  expect(field("Name").getAttribute("aria-invalid")).toBeNull();
});

describe("a status and how it counts, two requests", () => {
  const pick = () =>
    fireEvent.click(screen.getByRole("radio", { name: "Completed" }));
  const COUNTS = "Couldn't save how it counts in burn charts.busy";
  const refuseRole = () =>
    vi
      .spyOn(api, "setInsightsRole")
      .mockRejectedValue(new TodouError(409, "conflict", "busy"));

  it("each says its own", async () => {
    refuseRole();
    vi.spyOn(api, "updateStatus").mockRejectedValue(
      new TodouError(409, "conflict", "taken"),
    );
    renderWithProviders(<StatusesSection slug="todou" />, client());
    await press("edit status Next");
    await type("Name", "Soon");
    pick();
    await press("Save");
    await settled();
    // The role is refused with the code a taken name has.
    expect(described(field("Name"))).toEqual(["taken"]);
    expect(screen.getByRole("alert").textContent).toBe(COUNTS);
    expect(failed).not.toHaveBeenCalled();
  });

  it("keeps a new status open for the half that was refused", async () => {
    const role = refuseRole();
    vi.spyOn(api, "createStatus").mockImplementation(async (_slug, input) => ({
      ...NEXT,
      id: 9,
      ...(input as Partial<Status>),
    }));
    renderWithProviders(<StatusesSection slug="todou" />, client());
    await press("New status");
    await type("Name", "Review");
    pick();
    await press("Create");
    await settled();
    expect(screen.getByRole("alert").textContent).toBe(COUNTS);
    role.mockResolvedValue(undefined as never);
    await press("Save");
    await settled();
    expect(role.mock.calls).toEqual([
      ["todou", 9, "completed"],
      ["todou", 9, "completed"],
    ]);
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(button("New status")).toBeTruthy();
  });
});
