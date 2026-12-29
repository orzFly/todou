import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Macro, Project } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { macrosQuery, projectMacrosQuery } from "../src/api/macros.ts";
import { projectQuery, projectsQuery } from "../src/api/queries.ts";
import {
  MacrosSection,
  MacrosSettingsPage,
} from "../src/pages/macros-settings.tsx";
import { cmSetValue } from "./cm.ts";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/** The two places macros are kept (T-1002): the account's and a project's. */

const ALPHA = { id: 1, slug: "alpha", name: "Alpha" };

const macro = (over: Partial<Macro> & { id: number }): Macro => ({
  kind: "comment",
  project: null,
  personal: true,
  name: `macro ${over.id}`,
  title: null,
  body: "text",
  position: over.id,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  ...over,
});

const MINE: Macro[] = [
  macro({ id: 1, name: "LGTM", body: "\n好了好了我知道了\n/approve" }),
  macro({ id: 2, name: "Next please", project: ALPHA, body: "/next" }),
  macro({ id: 3, name: "Weekly", kind: "issue", title: "Weekly sync" }),
];

const SHARED: Macro[] = [
  macro({ id: 7, name: "Triage", project: ALPHA, personal: false }),
  macro({ id: 8, name: "Repro?", project: ALPHA, personal: false }),
];

type Call = { url: string; method: string; body?: unknown };

/** `hold`: writes are never answered, so what shows meanwhile can be read. */
function stubFetch({ hold = false } = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body =
      init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const url = String(input);
    calls.push({ url, method, body });
    if (hold && method !== "GET") return new Promise<Response>(() => {});
    if (method === "DELETE") return new Response(null, { status: 204 });
    const list = url.includes("/projects/") ? SHARED : MINE;
    const payload = method === "GET" || url.endsWith("/order") ? list : list[0];
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
  return calls;
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");

/** Save turns on once the text the editor reports has words in it. */
async function saveWhenReady(dialog: HTMLElement) {
  const save = within(dialog).getByRole("button", { name: "Save" });
  await waitFor(() => expect(save).toHaveProperty("disabled", false));
  fireEvent.click(save);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function section(name: string) {
  return screen.getByRole("region", { name });
}

/** What a section says in place of its rows, or null where it has rows. */
function saysNone(name: string) {
  const title = within(section(name)).queryByText("No macros yet");
  if (title === null) return null;
  expect(within(section(name)).queryByRole("list")).toBeNull();
  expect(hasEmptyStateIcon(title)).toBe(true);
  return partOf(title.closest("[data-slot=empty-state]"), "empty-state")
    .orientation;
}

async function renderAccount(macros = MINE) {
  const client = testQueryClient();
  client.setQueryData(macrosQuery.queryKey, macros);
  client.setQueryData(projectsQuery.queryKey, [
    { ...ALPHA, viewer_role: "writer" } as unknown as Project,
  ]);
  renderWithProviders(<MacrosSettingsPage />, client);
  await screen.findByRole("heading", { name: "Macros" });
}

async function renderProject(
  viewerRole: Project["viewer_role"],
  macros = SHARED,
) {
  const client = testQueryClient();
  client.setQueryData(projectMacrosQuery("alpha").queryKey, macros);
  client.setQueryData(projectQuery("alpha").queryKey, {
    ...ALPHA,
    viewer_role: viewerRole,
  } as unknown as Project);
  renderWithProviders(<MacrosSection slug="alpha" />, client);
  await screen.findByRole("heading", { name: "Macros" });
}

describe("the account's macros", () => {
  it("lists each kind in a section of its own, saying where each applies", async () => {
    stubFetch();
    await renderAccount();
    const comments = section("Comments");
    const rows = within(comments).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "LGTMAll projects好了好了我知道了",
      "Next pleaseAlpha/next",
    ]);
    expect(
      within(section("New issues"))
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["WeeklyAll projectstext"]);
  });

  it("says so when there are none, beside the button that makes one (T-1264)", async () => {
    stubFetch();
    await renderAccount([]);
    for (const name of ["Comments", "New issues"]) {
      expect(saysNone(name)).toBe("horizontal");
      expect(
        within(section(name)).getByRole("button", { name: "New macro" }),
      ).toBeTruthy();
    }
  });

  it("creates one, of the section's kind", async () => {
    const calls = stubFetch();
    await renderAccount();
    fireEvent.click(
      within(section("New issues")).getByRole("button", { name: "New macro" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "New macro" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Bug report" },
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), {
      target: { value: "Bug: " },
    });
    cmSetValue(dialog, "/label kind:bug");
    await saveWhenReady(dialog);
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      url: expect.stringMatching(/\/api\/me\/macros$/),
      method: "POST",
      body: {
        kind: "issue",
        project_id: null,
        name: "Bug report",
        title: "Bug:",
        body: "/label kind:bug",
      },
    });
  });

  it("edits one where it is", async () => {
    const calls = stubFetch();
    await renderAccount();
    fireEvent.click(screen.getByRole("button", { name: "Edit Next please" }));
    const dialog = await screen.findByRole("dialog", { name: "Next please" });
    expect(
      within(dialog).getByRole("combobox", { name: "Where" }).textContent,
    ).toBe("Alpha only");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Next" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      url: expect.stringMatching(/\/api\/me\/macros\/2$/),
      method: "PATCH",
      body: { project_id: 1, name: "Next", body: "/next" },
    });
  });

  it("deletes one once it is confirmed", async () => {
    const calls = stubFetch();
    await renderAccount();
    fireEvent.click(screen.getByRole("button", { name: "Delete LGTM" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Delete LGTM?",
    });
    expect(writes(calls)).toEqual([]);
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      url: expect.stringMatching(/\/api\/me\/macros\/1$/),
      method: "DELETE",
    });
  });

  it("sends a section's whole new order, and shows it before the answer", async () => {
    const calls = stubFetch({ hold: true });
    await renderAccount();
    fireEvent.click(
      within(section("Comments")).getByRole("button", {
        name: "Move Next please up",
      }),
    );
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      url: expect.stringMatching(/\/api\/me\/macros\/order$/),
      method: "PUT",
      body: { kind: "comment", ids: [2, 1] },
    });
    await waitFor(() =>
      expect(
        within(section("Comments"))
          .getAllByRole("listitem")
          .map((row) => row.textContent?.slice(0, 4)),
      ).toEqual(["Next", "LGTM"]),
    );
  });
});

describe("a project's shared macros", () => {
  it("are only read by a reporter", async () => {
    stubFetch();
    await renderProject("reporter");
    const comments = section("Comments");
    expect(
      within(comments)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["Triagetext", "Repro?text"]);
    expect(within(comments).queryAllByRole("button")).toEqual([]);
    expect(comments.querySelector('[data-slot="reorder-handle"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "New macro" })).toBeNull();
  });

  it("say so of the kind there are none of, and only of that one (T-1264)", async () => {
    stubFetch();
    await renderProject("reporter");
    expect(saysNone("Comments")).toBeNull();
    expect(saysNone("New issues")).toBe("horizontal");
  });

  it("say so of both kinds to someone who cannot add any (T-1264)", async () => {
    stubFetch();
    await renderProject("reporter", []);
    expect(saysNone("Comments")).toBe("horizontal");
    expect(saysNone("New issues")).toBe("horizontal");
    expect(screen.queryByRole("button", { name: "New macro" })).toBeNull();
  });

  it("are kept by a writer, through the project's own address", async () => {
    const calls = stubFetch();
    await renderProject("writer");
    fireEvent.click(screen.getByRole("button", { name: "Edit Triage" }));
    const dialog = await screen.findByRole("dialog", { name: "Triage" });
    expect(
      within(dialog).queryByRole("combobox", { name: "Where" }),
    ).toBeNull();
    cmSetValue(dialog, "Needs triage\n/label triage");
    await saveWhenReady(dialog);
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      url: expect.stringMatching(/\/api\/projects\/alpha\/macros\/7$/),
      method: "PATCH",
      body: { name: "Triage", body: "Needs triage\n/label triage" },
    });
    expect(screen.getAllByRole("button", { name: "New macro" })).toHaveLength(
      2,
    );
  });
});
