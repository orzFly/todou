import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { useParams } from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Agent,
  Issue,
  Label,
  Macro,
  Me,
  Member,
  Project,
  ReferenceConfig,
  Settings,
  Status,
  TimelineComment,
} from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insightsSettingsQuery } from "../src/api/insights.ts";
import { macrosQuery } from "../src/api/macros.ts";
import {
  agentMembershipsQuery,
  agentsQuery,
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  projectsQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { AccountEditDialog } from "../src/components/admin/account-edit-dialog.tsx";
import { IssueTokenForm } from "../src/components/settings/issue-token-form.tsx";
import { StatusesSection } from "../src/components/settings/statuses-section.tsx";
import { CommentItem } from "../src/components/timeline/comment-item.tsx";
import { Composer } from "../src/components/timeline/composer.tsx";
import { AgentSettings } from "../src/pages/agent-settings.tsx";
import { AgentsSettingsPage } from "../src/pages/agents-settings.tsx";
import { BodyBlock, TitleBlock } from "../src/pages/issue-detail.tsx";
import { MacrosSettingsPage } from "../src/pages/macros-settings.tsx";
import {
  LabelsSection,
  MembersSection,
  ProjectSection,
  ReferencesSection,
  SlugSection,
} from "../src/pages/project-settings.tsx";
import { adminAccount } from "./admin-server.tsx";
import { cmCount, cmDropFiles, cmGetValue, cmSetValue, cmView } from "./cm.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * T-1126: a box takes typing until its save is answered. The answer closes or
 * empties it only while it holds what was sent; what was typed since stays, as
 * work not saved yet.
 */

type Held = {
  args: unknown[];
  land: (answer: unknown) => Promise<void>;
  refuse: () => Promise<void>;
};

const settled = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });

type Write = (...args: unknown[]) => Promise<unknown>;

/** Every call of `name` stays on its way until the case answers it. */
function hold(name: keyof typeof api): Held[] {
  const sent: Held[] = [];
  const held = (args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      sent.push({
        args,
        land: (answer) => {
          resolve(answer);
          return settled();
        },
        refuse: () => {
          reject(new Error("refused"));
          return settled();
        },
      });
    });
  vi.spyOn(
    api as unknown as Record<string, Write>,
    name as string,
  ).mockImplementation((...args) => held(args));
  return sent;
}

const one = async (sent: Held[], at = 0): Promise<Held> => {
  await waitFor(() => expect(sent.length).toBe(at + 1));
  return sent[at] as Held;
};

beforeEach(() => {
  // The refetch after a save is not what these cases wait for.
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
const STATUS: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#6b7280",
  position: 0,
  is_default: true,
  remind_once: false,
};
const ISSUE = {
  id: 11,
  number: 7,
  title: "Fix the potato",
  body: "the first draft",
  status: STATUS,
  author: alice,
  assignees: [],
  labels: [],
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
  body_edited_at: null,
} as unknown as Issue;
const PROJECT: Project = {
  id: 1,
  slug: "todou",
  name: "todou",
  description: "",
  created_at: "2026-08-01T00:00:00.000Z",
  viewer_role: "admin",
};
const PIC = {
  id: 77,
  filename: "shot.png",
  content_type: "image/png",
  size: 1,
  url: "/x/shot.png",
  uploader: alice,
  created_at: "2026-01-01T00:00:00Z",
  aliases: [],
};

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const type = (el: HTMLElement, value: string) =>
  fireEvent.change(el, { target: { value } });
const pic = () => new File(["x"], "shot.png", { type: "image/png" });

function projectClient() {
  const client = testQueryClient();
  client.setQueryData(projectQuery("todou").queryKey, PROJECT);
  client.setQueryData(meQuery.queryKey, ME);
  return client;
}

const EDITORS = [
  {
    what: "a comment",
    save: "updateComment" as const,
    pencil: "edit comment",
    answer: COMMENT,
    ui: (
      <CommentItem
        slug="todou"
        issueNumber={7}
        comment={COMMENT}
        viewer={{ id: alice.id, role: "reporter" }}
      />
    ),
    bodyOf: ({ args }: Held) => args[3],
  },
  {
    what: "a description",
    save: "updateIssue" as const,
    pencil: "edit body",
    answer: ISSUE,
    ui: <BodyBlock slug="todou" issue={ISSUE} />,
    bodyOf: ({ args }: Held) => (args[2] as { body: string }).body,
  },
];

describe.each(EDITORS)("$what", ({ save, pencil, answer, ui, bodyOf }) => {
  async function open() {
    const { container } = renderWithProviders(ui, projectClient());
    fireEvent.click(await screen.findByLabelText(pencil));
    await waitFor(() => expect(cmGetValue(container)).toBe("the first draft"));
    return container;
  }
  const isOpen = (root: HTMLElement) => cmCount(root) > 0;

  it("closes over what was sent", async () => {
    const sent = hold(save);
    const root = await open();
    cmSetValue(root, "saved");
    fireEvent.click(button("Save"));
    expect(hasUnsavedWork()).toBe(true);
    await (await one(sent)).land(answer);
    expect(isOpen(root)).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("keeps what was typed since, as a change of its own", async () => {
    const sent = hold(save);
    const root = await open();
    cmSetValue(root, "saved");
    fireEvent.click(button("Save"));
    cmSetValue(root, "saved, and later");
    await (await one(sent)).land(answer);
    expect(cmGetValue(root)).toBe("saved, and later");
    expect(hasUnsavedWork()).toBe(true);

    // Taken back to what is saved, there is nothing to lose any more.
    cmSetValue(root, "saved");
    expect(hasUnsavedWork()).toBe(false);

    cmSetValue(root, "saved, and later");
    fireEvent.click(button("Save"));
    const second = await one(sent, 1);
    expect(bodyOf(second)).toBe("saved, and later");
    await second.land(answer);
    expect(isOpen(root)).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("keeps all of it when the save is refused", async () => {
    const sent = hold(save);
    const root = await open();
    cmSetValue(root, "saved");
    fireEvent.click(button("Save"));
    cmSetValue(root, "saved, and later");
    await (await one(sent)).refuse();
    expect(cmGetValue(root)).toBe("saved, and later");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save"));
    await (await one(sent, 1)).land(answer);
    expect(isOpen(root)).toBe(false);
  });

  it("sends a second save only once the first is answered", async () => {
    const sent = hold(save);
    const root = await open();
    cmSetValue(root, "one");
    fireEvent.click(button("Save"));
    await one(sent);
    cmSetValue(root, "two");
    fireEvent.click(button("Save"));
    await settled();
    expect(sent).toHaveLength(1);
    await sent[0]?.land(answer);
    expect(cmGetValue(root)).toBe("two");
    const second = await one(sent, 1);
    expect(bodyOf(second)).toBe("two");
    await second.land(answer);
    expect(isOpen(root)).toBe(false);
  });

  it("leaves a saved text its files when the rest is discarded", async () => {
    vi.spyOn(api, "uploadAttachment").mockResolvedValue(PIC);
    const remove = vi.spyOn(api, "deleteAttachment").mockResolvedValue();
    const sent = hold(save);
    const root = await open();
    act(() => {
      cmDropFiles(root, [pic()]);
    });
    fireEvent.click(button("Save"));
    const first = await one(sent);
    expect(bodyOf(first)).toContain("![shot.png](/x/shot.png)");
    cmSetValue(root, `${cmGetValue(root)} and later`);
    await first.land(answer);
    fireEvent.click(button("Cancel"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Discard"),
    );
    await waitFor(() => expect(isOpen(root)).toBe(false));
    cleanup();
    expect(remove).not.toHaveBeenCalled();
  });

  it("leaves a text on its way its files when the edit is dropped", async () => {
    vi.spyOn(api, "uploadAttachment").mockResolvedValue(PIC);
    const remove = vi.spyOn(api, "deleteAttachment").mockResolvedValue();
    const sent = hold(save);
    const root = await open();
    act(() => {
      cmDropFiles(root, [pic()]);
    });
    fireEvent.click(button("Save"));
    const first = await one(sent);
    fireEvent.click(button("Cancel"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Discard"),
    );
    await waitFor(() => expect(isOpen(root)).toBe(false));
    await first.land(answer);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("a card's title", () => {
  async function open() {
    renderWithProviders(
      <TitleBlock slug="todou" issue={ISSUE} />,
      projectClient(),
    );
    fireEvent.click(await screen.findByLabelText("edit title"));
    return screen.getByDisplayValue("Fix the potato");
  }

  it("counts as unsaved from the first key", async () => {
    const box = await open();
    expect(hasUnsavedWork()).toBe(false);
    type(box, "Fix the potato!");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("cancel"));
    expect(hasUnsavedWork()).toBe(false);
  });

  it("keeps what was typed since", async () => {
    const sent = hold("updateIssue");
    const box = await open();
    type(box, "saved");
    fireEvent.click(button("save title"));
    type(box, "saved, and later");
    await (await one(sent)).land(ISSUE);
    expect(screen.getByDisplayValue("saved, and later")).toBe(box);
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("save title"));
    await (await one(sent, 1)).land(ISSUE);
    expect(sent[1]?.args[2]).toEqual({ title: "saved, and later" });
    expect(screen.queryByDisplayValue("saved, and later")).toBeNull();
    expect(hasUnsavedWork()).toBe(false);
  });
});

it("keeps what was typed since in an action being edited", async () => {
  const sent = hold("updateComment");
  renderWithProviders(
    <CommentItem
      slug="todou"
      issueNumber={7}
      comment={{ ...COMMENT, kind: "action", body: "digs" }}
      viewer={{ id: alice.id, role: "reporter" }}
    />,
    projectClient(),
  );
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: "Comment actions" }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(await screen.findByText("Edit action"));
  type(field("Edit action"), "digs deep");
  fireEvent.click(button("Save"));
  type(field("Edit action"), "digs deep, and later");
  await (await one(sent)).land(COMMENT);
  expect(field("Edit action").value).toBe("digs deep, and later");
  expect(hasUnsavedWork()).toBe(true);
  fireEvent.click(button("Save"));
  await (await one(sent, 1)).land(COMMENT);
  expect(screen.queryByLabelText("Edit action")).toBeNull();
});

describe("the comment box, while its commands run", () => {
  function mount({ issueId }: { issueId?: number } = {}) {
    const client = projectClient();
    client.setQueryData(statusesQuery("todou").queryKey, [
      STATUS,
      { ...STATUS, id: 2, name: "Done", category: "closed" },
    ]);
    client.setQueryData(labelsQuery("todou").queryKey, []);
    client.setQueryData(membersQuery("todou").queryKey, []);
    let land = () => {};
    const run = vi.fn(
      () =>
        new Promise<undefined>((done) => {
          land = () => done(undefined);
        }),
    );
    const view = renderWithProviders(
      <Composer
        slug="todou"
        viewerRole="writer"
        issueNumber={7}
        issueId={issueId}
        onSend={vi.fn()}
        onSendWithCommands={run}
        failed={[]}
        onRetry={vi.fn()}
      />,
      client,
    );
    return {
      root: view.container,
      run,
      land: () => {
        land();
        return settled();
      },
    };
  }
  const SENT = "saved\n/close";
  async function send(root: HTMLElement, run: ReturnType<typeof vi.fn>) {
    await waitFor(() => expect(cmCount(root)).toBe(1));
    cmSetValue(root, SENT);
    // Folded, the box has no submit yet.
    const submit = () => root.querySelector("button[type=submit]");
    await waitFor(() => expect(submit()).not.toBeNull());
    fireEvent.click(submit() as HTMLElement);
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
  }
  /** Typed at the end, where the caret is, as the reader's keys land. */
  const typeOn = (root: HTMLElement, insert: string) =>
    act(() => {
      const view = cmView(root);
      const at = view.state.doc.length;
      view.dispatch({
        changes: { from: at, insert },
        selection: { anchor: at + insert.length },
        userEvent: "input.type",
      });
    });

  it("asks before leaving until they have landed", async () => {
    // By its id, so that its text is kept and is not what asks (T-1176).
    const { root, run, land } = mount({ issueId: 7 });
    await waitFor(() => expect(cmCount(root)).toBe(1));
    cmSetValue(root, SENT);
    expect(hasUnsavedWork()).toBe(false);
    await send(root, run);
    expect(hasUnsavedWork()).toBe(true);
    await land();
    expect(hasUnsavedWork()).toBe(false);
  });

  it("empties the box of what was sent", async () => {
    const { root, run, land } = mount();
    await send(root, run);
    await land();
    expect(cmGetValue(root)).toBe("");
  });

  it("leaves what was typed after it, as the next comment", async () => {
    const { root, run, land } = mount();
    await send(root, run);
    typeOn(root, "\n\nthe next one");
    await land();
    expect(cmGetValue(root)).toBe("the next one");
    // The caret stays where the reader is typing.
    expect(cmView(root).state.selection.main.head).toBe("the next one".length);
    act(() => cmSetValue(root, ""));
  });

  it("leaves all of it when what was sent has been changed", async () => {
    const { root, run, land } = mount();
    await send(root, run);
    act(() => cmSetValue(root, "saved, otherwise\n/close"));
    await land();
    expect(cmGetValue(root)).toBe("saved, otherwise\n/close");
    act(() => cmSetValue(root, ""));
  });

  it("waits for the word an input method is making", async () => {
    const { root, run, land } = mount();
    await send(root, run);
    const content = cmView(root).contentDOM;
    fireEvent.compositionStart(content);
    typeOn(root, "ni");
    await land();
    expect(cmGetValue(root)).toBe(`${SENT}ni`);
    fireEvent.compositionEnd(content);
    await settled();
    expect(cmGetValue(root)).toBe("ni");
    act(() => cmSetValue(root, ""));
  });
});

describe("a project's settings", () => {
  it("empties only the field whose value was sent", async () => {
    const sent = hold("updateProject");
    renderWithProviders(<ProjectSection slug="todou" />, projectClient());
    await screen.findByLabelText("Name");
    type(field("Name"), "saved");
    fireEvent.click(button("Save"));
    type(field("Description"), "typed later");
    await (await one(sent)).land({ ...PROJECT, name: "saved" });
    // The saved name, before the refetch has it.
    expect(field("Name").value).toBe("saved");
    expect(field("Description").value).toBe("typed later");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save"));
    const second = await one(sent, 1);
    expect(second.args[1]).toEqual({ description: "typed later" });
    await second.land({
      ...PROJECT,
      name: "saved",
      description: "typed later",
    });
    expect(field("Description").value).toBe("typed later");
    expect(hasUnsavedWork()).toBe(false);
  });

  it("holds the slug still until the answer moves the page", async () => {
    const sent = hold("updateProject");
    renderWithProviders(<SlugSection slug="todou" />, projectClient());
    await screen.findByLabelText("Slug");
    type(field("Slug"), "potato");
    fireEvent.click(button("Rename"));
    await one(sent);
    await waitFor(() => expect(field("Slug").readOnly).toBe(true));
    await sent[0]?.refuse();
    expect(field("Slug").readOnly).toBe(false);
    expect(field("Slug").value).toBe("potato");
  });

  const CONFIG: ReferenceConfig = {
    format: { prefix: null, history: [] },
    autolinks: [],
  };
  async function references() {
    const client = projectClient();
    client.setQueryData(referenceConfigQuery("todou").queryKey, CONFIG);
    renderWithProviders(<ReferencesSection slug="todou" />, client);
    await screen.findByLabelText("Issue reference format");
  }

  it("keeps a prefix typed on", async () => {
    const sent = hold("setReferenceFormat");
    await references();
    type(field("Issue reference format"), "T");
    fireEvent.click(button("Save"));
    type(field("Issue reference format"), "TO");
    await (await one(sent)).land({
      ...CONFIG,
      format: { prefix: "T", history: [] },
    });
    expect(field("Issue reference format").value).toBe("TO");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save"));
    await (await one(sent, 1)).land({
      ...CONFIG,
      format: { prefix: "TO", history: [] },
    });
    expect(field("Issue reference format").value).toBe("TO");
    expect(hasUnsavedWork()).toBe(false);
  });

  it("keeps an autolink typed on, both its fields", async () => {
    const sent = hold("createAutolink");
    await references();
    type(field("Prefix"), "GH-");
    type(field("URL template"), "https://a.example/<num>");
    fireEvent.click(button("Add"));
    type(field("Prefix"), "GL-");
    await (await one(sent)).land({ id: 1 });
    expect(field("Prefix").value).toBe("GL-");
    expect(field("URL template").value).toBe("https://a.example/<num>");
    fireEvent.click(button("Add"));
    await (await one(sent, 1)).land({ id: 2 });
    expect(field("Prefix").value).toBe("");
    expect(field("URL template").value).toBe("");
  });
});

describe("labels", () => {
  const LABELS: Label[] = [
    { id: 1, name: "area:web", color: "#3b82f6" },
    { id: 2, name: "kind:bug", color: "#ef4444" },
  ];
  async function mount() {
    const client = projectClient();
    client.setQueryData(labelsQuery("todou").queryKey, LABELS);
    renderWithProviders(<LabelsSection slug="todou" />, client);
    await screen.findByRole("heading", { name: "Labels" });
  }

  it("keeps another label opened and renamed meanwhile", async () => {
    const sent = hold("updateLabel");
    await mount();
    fireEvent.click(button("edit label area:web"));
    type(field("Name"), "area:frontend");
    fireEvent.click(button("Save"));
    fireEvent.click(button("edit label kind:bug"));
    type(field("Name"), "kind:defect");
    await (await one(sent)).land({ ...LABELS[0], name: "area:frontend" });
    expect(field("Name").value).toBe("kind:defect");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save"));
    const second = await one(sent, 1);
    expect(second.args.slice(1)).toEqual([2, { name: "kind:defect" }]);
    await second.land({ ...LABELS[1], name: "kind:defect" });
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("keeps another label opened while one is being deleted", async () => {
    const sent = hold("deleteLabel");
    await mount();
    fireEvent.click(button("edit label area:web"));
    fireEvent.click(button(/Delete…/));
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete label" }),
    );
    await one(sent);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(button("edit label kind:bug"));
    type(field("Name"), "kind:defect");
    await sent[0]?.land(undefined);
    expect(field("Name").value).toBe("kind:defect");
    fireEvent.click(button("Cancel"));
  });

  it("changes the label it has just made, rather than make a second", async () => {
    const created = hold("createLabel");
    const updated = hold("updateLabel");
    await mount();
    fireEvent.click(button("New label"));
    type(field("Name"), "docs");
    fireEvent.click(button("Create"));
    type(field("Name"), "docs:web");
    await (await one(created)).land({ id: 9, name: "docs", color: "#3b82f6" });
    expect(field("Name").value).toBe("docs:web");
    expect(screen.queryByRole("button", { name: "Create" })).toBeNull();
    fireEvent.click(button("Save"));
    const second = await one(updated);
    expect(second.args[1]).toBe(9);
    expect(second.args[2]).toMatchObject({ name: "docs:web" });
    await second.land({ id: 9, name: "docs:web", color: "#3b82f6" });
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(created).toHaveLength(1);
  });

  it("does not take a second new label for the first one's", async () => {
    const created = hold("createLabel");
    await mount();
    fireEvent.click(button("New label"));
    type(field("Name"), "docs");
    fireEvent.click(button("Create"));
    await one(created);
    fireEvent.click(button("Cancel"));
    fireEvent.click(button("New label"));
    type(field("Name"), "tests");
    await created[0]?.land({ id: 9, name: "docs", color: "#3b82f6" });
    expect(field("Name").value).toBe("tests");
    expect(button("Create")).toBeTruthy();
    fireEvent.click(button("Cancel"));
  });
});

describe("statuses", () => {
  const NEXT = { ...STATUS, id: 2, name: "Next", is_default: false };
  async function mount() {
    const client = projectClient();
    const all = [STATUS, NEXT];
    client.setQueryData(statusesQuery("todou").queryKey, all);
    client.setQueryData(insightsSettingsQuery("todou").queryKey, {
      version: "1",
      source: "default",
      roles: all.map((s) => ({ status_id: s.id, role: "remaining" })),
    } as unknown as Settings);
    renderWithProviders(<StatusesSection slug="todou" />, client);
    await screen.findByText("Next");
  }

  it("keeps a name typed on", async () => {
    const sent = hold("updateStatus");
    await mount();
    fireEvent.click(button("edit status Next"));
    type(field("Name"), "Soon");
    fireEvent.click(button("Save"));
    type(field("Name"), "Soon enough");
    await (await one(sent)).land({ ...NEXT, name: "Soon" });
    expect(field("Name").value).toBe("Soon enough");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save"));
    await (await one(sent, 1)).land({ ...NEXT, name: "Soon enough" });
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("changes the status it has just made, rather than make a second", async () => {
    const created = hold("createStatus");
    const updated = hold("updateStatus");
    await mount();
    fireEvent.click(button("New status"));
    type(field("Name"), "Rev");
    fireEvent.click(button("Create"));
    type(field("Name"), "Review");
    const first = await one(created);
    await first.land({ ...NEXT, id: 9, ...(first.args[1] as object) });
    expect(field("Name").value).toBe("Review");
    fireEvent.click(button("Save"));
    const second = await one(updated);
    expect(second.args[1]).toBe(9);
    expect(second.args[2]).toMatchObject({ name: "Review" });
    await second.land({ ...NEXT, id: 9, name: "Review" });
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(created).toHaveLength(1);
  });
});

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

describe("accounts", () => {
  it("keeps an agent's profile open through its own rename", async () => {
    const sent = hold("updateAgent");
    const client = projectClient();
    client.setQueryData(agentsQuery.queryKey, [BOT]);
    client.setQueryData(agentMembershipsQuery.queryKey, {
      memberships: [],
      manageable_projects: [],
    });
    const { router } = renderWithProviders(<AgentSettingsAt />, client, {
      initialEntry: "/settings/agents/bot-one",
      mountAt: "/settings/agents/$login",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit…" }));
    await screen.findByRole("dialog");
    type(field("Login"), "bot-two");
    fireEvent.click(button("Save changes"));
    type(field("Display name"), "Bot Two");
    await (await one(sent)).land({ ...BOT, login: "bot-two" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/agents/bot-two"),
    );
    expect(field("Display name").value).toBe("Bot Two");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save changes"));
    const second = await one(sent, 1);
    expect(second.args).toEqual([5, { display_name: "Bot Two" }]);
    await second.land({ ...BOT, login: "bot-two", display_name: "Bot Two" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps an account's profile open with what was typed since", async () => {
    const sent = hold("updateAdminUser");
    const account = adminAccount(2, "alice", "Alice");
    renderWithProviders(
      <AccountEditDialog account={account} onRenamed={vi.fn()} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit…" }));
    type(field("Display name"), "Alice E");
    fireEvent.click(button("Save changes"));
    type(field("Display name"), "Alice Example");
    await (await one(sent)).land({ ...account, display_name: "Alice E" });
    expect(field("Display name").value).toBe("Alice Example");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Save changes"));
    await (await one(sent, 1)).land(account);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("takes no typing while an agent is being created", async () => {
    const sent = hold("createAgent");
    const client = projectClient();
    client.setQueryData(agentsQuery.queryKey, []);
    renderWithProviders(<AgentsSettingsPage />, client);
    fireEvent.click(await screen.findByRole("button", { name: "New agent" }));
    type(field("Login"), "bot-two");
    fireEvent.click(button("Create agent"));
    await one(sent);
    await waitFor(() => expect(field("Display name").readOnly).toBe(true));
    expect(field("Login").readOnly).toBe(true);
    await sent[0]?.refuse();
    expect(field("Display name").readOnly).toBe(false);
  });

  it("keeps a token typed on, and asks for a new one with it", async () => {
    let land: () => void = () => {};
    const issue = vi.fn(
      () =>
        new Promise<void>((done) => {
          land = done;
        }),
    );
    renderWithProviders(<IssueTokenForm pending={false} onIssue={issue} />);
    await screen.findByLabelText("Name");
    type(field("Name"), "ci");
    fireEvent.click(button("Generate token"));
    type(field("Name"), "ci, the other one");
    land();
    await settled();
    expect(field("Name").value).toBe("ci, the other one");
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(button("Generate token"));
    land();
    await settled();
    expect(field("Name").value).toBe("");
  });

  it("keeps a person typed on, and says so when the first is refused", async () => {
    const sent = hold("addMember");
    const client = projectClient();
    client.setQueryData(membersQuery("todou").queryKey, [
      { user: ME, role: "admin", created_at: ME.created_at } as Member,
    ]);
    client.setQueryData(agentsQuery.queryKey, []);
    renderWithProviders(<MembersSection slug="todou" />, client);
    fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
    type(field("login to add"), "bob");
    fireEvent.click(button("Add"));
    type(field("login to add"), "bobby");
    await (await one(sent)).refuse();
    expect(screen.getByText("refused")).toBeTruthy();
    expect(field("login to add").value).toBe("bobby");
    fireEvent.click(button("Add"));
    type(field("login to add"), "carol");
    await (await one(sent, 1)).land(undefined);
    expect(field("login to add").value).toBe("carol");
    fireEvent.click(button("Add"));
    await (await one(sent, 2)).land(undefined);
    expect(screen.queryByLabelText("login to add")).toBeNull();
  });
});

/** The agent page at whatever login the address holds. */
function AgentSettingsAt() {
  const { login = "" } = useParams({ strict: false }) as { login?: string };
  return <AgentSettings login={login} />;
}

describe("macros", () => {
  const macro = (id: number, name: string): Macro => ({
    id,
    kind: "comment",
    project: null,
    personal: true,
    name,
    title: null,
    body: "text",
    position: id,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  });
  async function mount() {
    // A macro's save is done once its list has been read again.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json([macro(1, "One"), macro(2, "Two")])),
    );
    const client = projectClient();
    client.setQueryData(macrosQuery.queryKey, [
      macro(1, "One"),
      macro(2, "Two"),
    ]);
    client.setQueryData(projectsQuery.queryKey, []);
    renderWithProviders(<MacrosSettingsPage />, client);
    await screen.findByRole("heading", { name: "Macros" });
  }
  const dialog = () => screen.getByRole("dialog");
  const save = async () => {
    const press = within(dialog()).getByRole("button", { name: "Save" });
    await waitFor(() => expect(press).toHaveProperty("disabled", false));
    fireEvent.click(press);
  };

  it("keeps a text typed on", async () => {
    const sent = hold("updateMyMacro");
    await mount();
    fireEvent.click(button("Edit One"));
    await screen.findByRole("dialog");
    cmSetValue(dialog(), "saved");
    await save();
    cmSetValue(dialog(), "saved, and later");
    await (await one(sent)).land(macro(1, "One"));
    expect(cmGetValue(dialog())).toBe("saved, and later");
    expect(hasUnsavedWork()).toBe(true);
    await save();
    const second = await one(sent, 1);
    expect(second.args[1]).toMatchObject({ body: "saved, and later" });
    await second.land(macro(1, "One"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes the macro it has just made, rather than make a second", async () => {
    const created = hold("createMyMacro");
    const updated = hold("updateMyMacro");
    await mount();
    fireEvent.click(
      within(screen.getByRole("region", { name: "Comments" })).getByRole(
        "button",
        { name: "New macro" },
      ),
    );
    await screen.findByRole("dialog");
    type(within(dialog()).getByRole("textbox", { name: "Name" }), "Three");
    cmSetValue(dialog(), "saved");
    await save();
    cmSetValue(dialog(), "saved, and later");
    await (await one(created)).land(macro(3, "Three"));
    expect(cmGetValue(dialog())).toBe("saved, and later");
    await save();
    const second = await one(updated);
    expect(second.args[0]).toBe(3);
    await second.land(macro(3, "Three"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(created).toHaveLength(1);
  });

  it("leaves another macro's dialog open", async () => {
    const sent = hold("updateMyMacro");
    await mount();
    fireEvent.click(button("Edit One"));
    await screen.findByRole("dialog");
    cmSetValue(dialog(), "saved");
    await save();
    await one(sent);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(button("Edit Two"));
    await screen.findByRole("dialog", { name: "Two" });
    await sent[0]?.land(macro(1, "One"));
    expect(screen.getByRole("dialog", { name: "Two" })).toBeTruthy();
  });
});
