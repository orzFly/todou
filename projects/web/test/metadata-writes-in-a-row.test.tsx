import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type {
  IssueMetadataEntry,
  IssueMetadataWriteEntry,
  Project,
} from "@todou/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { issueMetadataQuery } from "../src/api/metadata.ts";
import { api, projectQuery } from "../src/api/queries.ts";
import { cmGetValue, cmSetValue } from "./cm.ts";
import { MetadataWithOpener } from "./metadata-opener.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
const { toast } = await import("sonner");

const SLUG = "p";
const NUMBER = 1123;
const writer = {
  id: 7,
  login: "bot-one",
  display_name: "Toolbot",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

/**
 * A server of one card, which keeps to `if_match` as the real one does. Each
 * write waits until the test answers it, in whatever order the test picks.
 */
function serve(values: Record<string, string>) {
  const stored = new Map(Object.entries(values));
  const rows = (): IssueMetadataEntry[] =>
    [...stored]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({
        namespace: "demo",
        key,
        value,
        updated_at: "2026-03-01T00:00:00.000Z",
        updated_by: writer,
      }));
  const sent: { entries: IssueMetadataWriteEntry[]; answer: Answer }[] = [];
  type Answer = (refuse?: Error) => void;
  vi.spyOn(api, "getIssueMetadata").mockImplementation(async () => ({
    entries: rows(),
  }));
  vi.spyOn(api, "writeIssueMetadata").mockImplementation(
    (_slug, _number, { entries }) =>
      new Promise((resolve, reject) => {
        const answer: Answer = (refuse) => {
          if (refuse !== undefined) return reject(refuse);
          const failed = entries
            .filter((e) => (stored.get(e.key) ?? null) !== e.if_match)
            .map(({ namespace, key }) => ({
              namespace,
              key,
              current: stored.get(key) ?? null,
            }));
          if (failed.length > 0) {
            return reject(
              Object.assign(new Error("if_match did not hold"), {
                status: 409,
                code: "metadata_precondition",
                details: { failed },
              }),
            );
          }
          for (const { key, value } of entries) {
            if (value === null) stored.delete(key);
            else stored.set(key, value);
          }
          resolve({ entries: rows() });
        };
        sent.push({ entries, answer });
      }),
  );
  return { stored, sent, rows };
}

async function open(values: Record<string, string>) {
  const server = serve(values);
  const client = testQueryClient();
  client.setQueryData(projectQuery(SLUG).queryKey, {
    id: 1,
    slug: SLUG,
    name: "Project",
    viewer_role: "writer",
  } as unknown as Project);
  client.setQueryData(issueMetadataQuery(SLUG, NUMBER).queryKey, {
    entries: server.rows(),
  });
  const view = renderWithProviders(
    <MetadataWithOpener slug={SLUG} issueNumber={NUMBER} />,
    client,
  );
  await openWindow();
  return { ...server, view };
}

const openWindow = async () => {
  fireEvent.click(await screen.findByTestId("metadata-open"));
  await screen.findByRole("dialog");
};
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const closeWindow = async () => {
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};
const openTab = async (name: "Browse" | "Bulk" | "JSON") => {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
  if (name !== "Browse") await editor();
};
const editor = async (): Promise<HTMLElement> => {
  await waitFor(() =>
    expect(
      screen.getByTestId("metadata-editor-tab").querySelector(".cm-content"),
    ).not.toBeNull(),
  );
  return document.body;
};
const saveButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
const write = async (text: string) => {
  cmSetValue(await editor(), text);
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  fireEvent.click(saveButton());
};
const row = (key: string) =>
  screen.queryByRole("button", { name: `Delete demo/${key}` });
type Told = [string, { action: { label: string; onClick: () => void } }];
const undoOf = (key: string) => {
  const told = vi.mocked(toast).mock.calls as unknown as Told[];
  const found = told.filter(([message]) => message === `demo/${key} deleted`);
  expect(found).toHaveLength(1);
  expect(found[0]?.[1].action.label).toBe("Undo");
  return found[0]?.[1].action.onClick as () => void;
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe("keys deleted one after another (T-1123)", () => {
  it.each([
    ["in the order they were made", [0, 1, 2]],
    ["the last one first", [2, 1, 0]],
  ])("offers an Undo for each, answered %s", async (_, order) => {
    const { sent, stored } = await open({ a: "1", b: "2", c: "3" });
    for (const key of ["a", "b", "c"]) press(`Delete demo/${key}`);
    await waitFor(() => expect(sent).toHaveLength(3));
    for (const at of order) {
      sent[at]?.answer();
      await flush();
    }
    expect(stored.size).toBe(0);
    for (const key of ["a", "b", "c"]) undoOf(key)();
    await waitFor(() => expect(sent).toHaveLength(6));
    for (const { answer } of sent.slice(3)) answer();
    expect([...stored]).toEqual([
      ["a", "1"],
      ["b", "2"],
      ["c", "3"],
    ]);
  });

  it("says that the first one was refused, and keeps its row", async () => {
    const { sent } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    press("Delete demo/b");
    await waitFor(() => expect(sent).toHaveLength(2));
    sent[0]?.answer(new Error("the server is on fire"));
    await flush();
    sent[1]?.answer();
    await waitFor(() => expect(row("b")).toBeNull());
    undoOf("b");
    expect(row("a")).not.toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain(
      "Couldn't save the metadata.",
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "the server is on fire",
    );
  });

  it("keeps a refusal on the screen while another key is deleted", async () => {
    const { sent } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    await waitFor(() => expect(sent).toHaveLength(1));
    sent[0]?.answer(new Error("the server is on fire"));
    await screen.findByText("the server is on fire");
    press("Delete demo/b");
    await waitFor(() => expect(sent).toHaveLength(2));
    sent[1]?.answer();
    await waitFor(() => expect(row("b")).toBeNull());
    expect(screen.queryByText("the server is on fire")).not.toBeNull();
    // Trying the refused one again is what takes it away.
    press("Delete demo/a");
    await waitFor(() =>
      expect(screen.queryByText("the server is on fire")).toBeNull(),
    );
  });

  it("names every key changed elsewhere, and writes over them all", async () => {
    const { sent, stored } = await open({ a: "1", b: "2", c: "3" });
    for (const key of ["a", "b", "c"]) press(`Delete demo/${key}`);
    await waitFor(() => expect(sent).toHaveLength(3));
    stored.set("a", "8").set("b", "9");
    for (const { answer } of sent) answer();
    await waitFor(() => expect(row("c")).toBeNull());
    const notice = screen.getByTestId("metadata-conflict");
    expect(notice.textContent).toContain('demo/a → changed to "8"');
    expect(notice.textContent).toContain('demo/b → changed to "9"');

    press("Write over the new value");
    await waitFor(() => expect(sent).toHaveLength(5));
    for (const { answer } of sent.slice(3)) answer();
    await waitFor(() =>
      expect(screen.queryByTestId("metadata-conflict")).toBeNull(),
    );
    expect(stored.size).toBe(0);
  });

  it("deletes a key once, however often its button is pressed", async () => {
    const { sent } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    press("Delete demo/a");
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    for (const { answer } of sent) answer();
    await waitFor(() => expect(row("a")).toBeNull());
    expect(sent).toHaveLength(1);
    undoOf("a");
    expect(screen.queryByTestId("metadata-conflict")).toBeNull();
  });

  it("leaves a key on its way out to its own delete when the namespace goes", async () => {
    const { sent, stored } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    press("Delete namespace demo");
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: /in \[demo\]/ }),
      ).getByRole("button", {
        name: "Delete",
      }),
    );
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.entries.map((e) => e.key)).toEqual(["b"]);
    sent[1]?.answer();
    sent[0]?.answer();
    await waitFor(() => expect(toast).toHaveBeenCalled());
    undoOf("a");
    expect(toast.success).toHaveBeenCalledWith("Saved 1 entry");
    expect(stored.size).toBe(0);
  });
});

describe("a write answered after the window is closed (T-1123)", () => {
  it("still offers the Undo", async () => {
    const { sent } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    await waitFor(() => expect(sent).toHaveLength(1));
    await closeWindow();
    sent[0]?.answer();
    await waitFor(() => expect(toast).toHaveBeenCalled());
    undoOf("a");
  });

  it.each([
    ["closed", false],
    ["closed, and the card left", true],
  ])("still says that it was refused, %s", async (_, leave) => {
    const { sent, view } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    await waitFor(() => expect(sent).toHaveLength(1));
    await closeWindow();
    if (leave) view.unmount();
    sent[0]?.answer(new Error("the server is on fire"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't save the metadata", {
        description: "the server is on fire",
      }),
    );
  });

  it.each([
    ["lands", undefined],
    ["is refused", new Error("the server is on fire")],
  ])("a Bulk save says that it %s", async (_, refuse) => {
    const { sent } = await open({ a: "1" });
    await openTab("Bulk");
    await write("demo/a = 11");
    await waitFor(() => expect(sent).toHaveLength(1));
    await closeWindow();
    sent[0]?.answer(refuse);
    await waitFor(() =>
      refuse === undefined
        ? expect(toast.success).toHaveBeenCalledWith("Saved 1 entry")
        : expect(toast.error).toHaveBeenCalledWith(
            "Couldn't save the metadata",
            { description: "the server is on fire" },
          ),
    );
  });
});

describe("the document while a write is on its way (T-1123)", () => {
  it("opens without the key being deleted, and does not bring it back", async () => {
    const { sent, stored } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    await waitFor(() => expect(sent).toHaveLength(1));
    await openTab("Bulk");
    expect(cmGetValue(await editor())).toBe("demo/b = 2");
    // Nothing goes out against a value that is about to change.
    expect(saveButton().disabled).toBe(true);
    sent[0]?.answer();
    await write("demo/b = 22");
    await waitFor(() => expect(sent).toHaveLength(2));
    undoOf("a");
    expect(sent[1]?.entries).toEqual([
      { namespace: "demo", key: "b", value: "22", if_match: "2" },
    ]);
    sent[1]?.answer();
    expect([...stored]).toEqual([["b", "22"]]);
  });

  it("leaves a deleted key that Undo has put back alone", async () => {
    const { sent, stored } = await open({ a: "1", b: "2" });
    press("Delete demo/a");
    await waitFor(() => expect(sent).toHaveLength(1));
    sent[0]?.answer();
    await waitFor(() => expect(row("a")).toBeNull());
    await openTab("Bulk");
    undoOf("a")();
    await waitFor(() => expect(sent).toHaveLength(2));
    sent[1]?.answer();
    await flush();
    await write("demo/b = 22");
    await waitFor(() => expect(sent).toHaveLength(3));
    sent[2]?.answer();
    await flush();
    expect(Object.fromEntries(stored)).toEqual({ a: "1", b: "22" });
  });

  it("carries a save under way into the other tab", async () => {
    const { sent, stored } = await open({ a: "1", b: "2" });
    await openTab("Bulk");
    await write("demo/a = 11\ndemo/b = 2");
    await waitFor(() => expect(sent).toHaveLength(1));
    await openTab("JSON");
    expect(saveButton().disabled).toBe(true);
    sent[0]?.answer();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Saved 1 entry"),
    );
    await write('{"demo": {"a": "11", "b": "22"}}');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.entries).toEqual([
      { namespace: "demo", key: "b", value: "22", if_match: "2" },
    ]);
    sent[1]?.answer();
    expect(Object.fromEntries(stored)).toEqual({ a: "11", b: "22" });
  });

  it("says in the other tab that the save was refused, and keeps the text", async () => {
    const { sent } = await open({ a: "1" });
    await openTab("Bulk");
    await write("demo/a = 11");
    await waitFor(() => expect(sent).toHaveLength(1));
    await openTab("JSON");
    sent[0]?.answer(new Error("the server is on fire"));
    await screen.findByText("the server is on fire");
    expect(cmGetValue(await editor())).toContain('"a": "11"');
    // The text still differs from the server's, so it can be sent again.
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    fireEvent.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.entries).toEqual([
      { namespace: "demo", key: "a", value: "11", if_match: "1" },
    ]);
  });

  it("Discard during a save shows what is being saved", async () => {
    const { sent, stored } = await open({ a: "1", b: "2" });
    await openTab("Bulk");
    await write("demo/a = 11\ndemo/b = 2");
    await waitFor(() => expect(sent).toHaveLength(1));
    press("Discard");
    expect(cmGetValue(await editor())).toBe("demo/a = 11\ndemo/b = 2");
    sent[0]?.answer();
    await write("demo/a = 11\ndemo/b = 22");
    await waitFor(() => expect(sent).toHaveLength(2));
    sent[1]?.answer();
    expect(Object.fromEntries(stored)).toEqual({ a: "11", b: "22" });
  });

  it("changes one value again before the card has been read again", async () => {
    const { sent, stored } = await open({ a: "1" });
    vi.mocked(api.getIssueMetadata).mockImplementation(
      () => new Promise(() => {}),
    );
    for (const value of ["11", "12"]) {
      await openTab("Bulk");
      await write(`demo/a = ${value}`);
      await waitFor(() => expect(sent).toHaveLength(Number(value) - 10));
      sent.at(-1)?.answer();
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      await openTab("Browse");
    }
    expect(screen.queryByTestId("metadata-conflict")).toBeNull();
    expect(stored.get("a")).toBe("12");
    expect(screen.getByTestId("metadata-browse-table").textContent).toContain(
      "12",
    );
  });

  it("sends a key's writes in the order they were made", async () => {
    const { sent, stored } = await open({ a: "1", b: "2" });
    await openTab("Bulk");
    await write("demo/a = 11\ndemo/b = 2");
    await waitFor(() => expect(sent).toHaveLength(1));
    await closeWindow();
    await openWindow();
    press("Delete demo/a");
    await flush();
    expect(sent).toHaveLength(1);
    sent[0]?.answer();
    await waitFor(() => expect(sent).toHaveLength(2));
    sent[1]?.answer();
    await flush();
    expect([...stored]).toEqual([["b", "2"]]);
    undoOf("a")();
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]?.entries[0]?.value).toBe("11");
  });
});
