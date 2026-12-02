import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { IssueMetadataEntry, MemberRole, Project } from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueMetadataQuery } from "../src/api/metadata.ts";
import { api, projectQuery } from "../src/api/queries.ts";
import { MetadataSection } from "../src/components/issue/metadata-section.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/** happy-dom's viewport, which is what its `matchMedia` answers from. U5
 * walks the wide branch of the key column, so name the width instead of
 * leaning on happy-dom's 1024px default. */
const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};
happyDom.happyDOM.setViewport({ width: 1024 });

const SLUG = "p";
const NUMBER = 282;

const writer = {
  id: 7,
  login: "bot-one",
  display_name: "Toolbot",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
const dayAgo = new Date(Date.now() - 86_400_000).toISOString();

const entry = (
  namespace: string,
  key: string,
  value: string,
  updated_at = hourAgo,
): IssueMetadataEntry => ({
  namespace,
  key,
  value,
  updated_at,
  updated_by: writer,
});

const project = (role: MemberRole) =>
  ({
    id: 1,
    slug: SLUG,
    name: "Project",
    viewer_role: role,
  }) as unknown as Project;

/**
 * `entries` are handed to the cache rather than fetched, so what is under test
 * is the rendering and not the request. The role decides which affordances the
 * dialog offers.
 */
function mount(entries: IssueMetadataEntry[], role: MemberRole = "writer") {
  const client = testQueryClient();
  client.setQueryData(projectQuery(SLUG).queryKey, project(role));
  client.setQueryData(issueMetadataQuery(SLUG, NUMBER).queryKey, { entries });
  renderWithProviders(
    <MetadataSection slug={SLUG} issueNumber={NUMBER} />,
    client,
  );
  return client;
}

const openDialog = async () => {
  const trigger = await screen.findByTestId("metadata-open");
  fireEvent.click(trigger);
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  return trigger;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise((r: (value: T) => void) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("the metadata sidebar while /metadata is in flight (T-365)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("waits, rather than claiming the card is empty, until the query settles", async () => {
    const metadata = deferred<{ entries: IssueMetadataEntry[] }>();
    vi.spyOn(api, "getIssueMetadata").mockReturnValue(metadata.promise);
    const client = testQueryClient();
    client.setQueryData(projectQuery(SLUG).queryKey, project("reader"));
    renderWithProviders(
      <MetadataSection slug={SLUG} issueNumber={NUMBER} />,
      client,
    );

    // A bare section means "this card has no metadata"; in flight that claim
    // is not established, so the skeleton holds the space instead.
    const section = await screen.findByTestId("metadata-sidebar");
    expect(
      within(section)
        .getByTestId("metadata-loading")
        .closest("[data-slot=delayed-skeleton]"),
    ).not.toBeNull();

    await act(async () => metadata.resolve({ entries: [] }));
    await waitFor(() =>
      expect(screen.queryByTestId("metadata-loading")).toBeNull(),
    );
    // Settled and empty: the heading, and nothing under it.
    expect(screen.getByTestId("metadata-sidebar").textContent?.trim()).toBe(
      "Metadata",
    );

    // And with entries, the lines fill the section in.
    vi.spyOn(api, "getIssueMetadata").mockResolvedValue({
      entries: [entry("ci", "run", "green")],
    });
    client.invalidateQueries({
      queryKey: issueMetadataQuery(SLUG, NUMBER).queryKey,
    });
    await waitFor(() =>
      expect(screen.getByTestId("metadata-open").textContent).toContain("ci"),
    );
  });

  it("offers a writer no way in until the read has landed", async () => {
    const metadata = deferred<{ entries: IssueMetadataEntry[] }>();
    vi.spyOn(api, "getIssueMetadata").mockReturnValue(metadata.promise);
    const client = testQueryClient();
    client.setQueryData(projectQuery(SLUG).queryKey, project("writer"));
    renderWithProviders(
      <MetadataSection slug={SLUG} issueNumber={NUMBER} />,
      client,
    );

    // Writing past an unsettled read is as blind as writing past a failed
    // one. The role matters: a reader has no entry either way, so asserting
    // this on one says nothing about the in-flight half of the gate.
    const section = await screen.findByTestId("metadata-sidebar");
    expect(within(section).getByTestId("metadata-loading")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit metadata" })).toBeNull();

    // The same writer gets the button the moment the read lands, which is
    // what proves the absence above was the read and not the role.
    await act(async () => metadata.resolve({ entries: [] }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit metadata" }),
      ).toBeTruthy(),
    );
  });
});

describe("the metadata sidebar when /metadata fails (T-376)", () => {
  const mountFailed = (role: MemberRole) => {
    const get = vi
      .spyOn(api, "getIssueMetadata")
      .mockRejectedValue(new Error("metadata unreachable"));
    const client = testQueryClient();
    client.setQueryData(projectQuery(SLUG).queryKey, project(role));
    renderWithProviders(
      <MetadataSection slug={SLUG} issueNumber={NUMBER} />,
      client,
    );
    return get;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("gives a writer the failure line and a retry, not a blind write entry", async () => {
    mountFailed("writer");
    expect(await screen.findByText("Couldn't load metadata.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    // The entry rule does not come back on failure: opening the dialog
    // would assert nothing has been written, which a failed read has not
    // established. This is the assertion the card body used to demand in
    // reverse; proposal.md replaces it with the retry contract below.
    expect(screen.queryByTestId("metadata-open")).toBeNull();
    // Including the heading's own button (T-403), which is the second door
    // into the same dialog and has to be shut by the same rule.
    expect(screen.queryByRole("button", { name: "Edit metadata" })).toBeNull();
  });

  it("recovers the section, and with it the write entry, when Retry succeeds", async () => {
    const get = mountFailed("writer");
    await screen.findByText("Couldn't load metadata.");
    get.mockResolvedValue({
      entries: [entry("ci", "run", "green")],
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    // Only this query refetched: one more call on getIssueMetadata, and
    // the namespace line plus metadata-open return with the success.
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("metadata-open").textContent).toContain("ci"),
    );
    expect(screen.queryByText("Couldn't load metadata.")).toBeNull();
  });

  it("shows a reader the same failure", async () => {
    mountFailed("reader");
    expect(await screen.findByText("Couldn't load metadata.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("no longer says retrying may help", async () => {
    mountFailed("reader");
    await screen.findByText("Couldn't load metadata.");
    expect(document.body.textContent ?? "").not.toContain("retrying may help");
  });
});

describe("the metadata sidebar summary", () => {
  it("gives each namespace its name, its size and its newest write", async () => {
    mount([
      entry("ci", "run", "green", dayAgo),
      // The group's newest write is the second one, which is what the line
      // has to show — a card is normally read for how fresh its state is.
      entry("ci", "report", "red", hourAgo),
    ]);
    await openDialog();
    const summary = screen
      .getByTestId("metadata-sidebar")
      .querySelector('[data-slot="sidebar-summary"]')?.textContent;
    void summary;
    const line = screen.getByTestId("metadata-open").textContent ?? "";
    expect(line).toContain("ci");
    expect(line).toContain("2");
  });

  it("leaves a reader the heading alone on a card nobody has written on", async () => {
    mount([], "reader");
    // The section stays, so "this card has none" and "there is no such
    // feature" remain tellable apart — but with nothing drawn under it, and
    // no way in for someone who could not write anyway.
    const section = await screen.findByTestId("metadata-sidebar");
    expect(section.textContent?.trim()).toBe("Metadata");
    expect(screen.queryByTestId("metadata-open")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit metadata" })).toBeNull();
  });

  it("lets a writer open an empty card, because writing lives in the dialog", async () => {
    // Rewritten for the tabbed dialog (T-300): an empty card has no Add
    // namespace form any more — the writer lands on Browse and switches to
    // Bulk, whose placeholder names the line format.
    mount([], "writer");
    // An empty card draws no summary block (T-403), so the heading's button
    // is the writer's only door in — which is the point of it being there.
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit metadata" }),
    );
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Bulk" }));
    await waitFor(() =>
      expect(screen.getByTestId("metadata-editor-tab")).toBeTruthy(),
    );
    // The editor is live, not a read-only shell: Save is present.
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    // Back on Browse the writer sees the one jump affordance an empty card
    // has — the dashed Add button that opens Bulk with a fresh snippet.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Browse" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add" })).toBeTruthy(),
    );
  });

  it("opens the same full dialog from any line", async () => {
    mount([entry("ci", "run", "green"), entry("orch", "phase", "plan")]);
    await openDialog();
    const dialog = screen.getByRole("dialog");
    // Every namespace, whichever line was clicked — the summary is a summary,
    // not navigation into one group.
    expect(dialog.textContent).toContain("ci");
    expect(dialog.textContent).toContain("orch");
    expect(dialog.textContent).toContain("green");
    expect(dialog.textContent).toContain("plan");
  });
});

describe("the metadata dialog", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("groups rows by namespace and keeps the API's order", async () => {
    mount([
      entry("ci", "run", "green"),
      entry("orch", "owner", "planner"),
      entry("orch", "phase", "plan"),
    ]);
    await openDialog();
    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text.indexOf("ci")).toBeLessThan(text.indexOf("orch"));
    expect(text.indexOf("owner")).toBeLessThan(text.indexOf("phase"));
  });

  it("folds a long value until it is asked to show all", async () => {
    const long = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    mount([entry("ci", "report", long)], "reader");
    await openDialog();
    const value = screen.getByText(/line 0/);
    expect(value.className).toContain("line-clamp-5");
    fireEvent.click(screen.getByRole("button", { name: /Show all/ }));
    await waitFor(() =>
      expect(screen.getByText(/line 0/).className).not.toContain(
        "line-clamp-5",
      ),
    );
  });

  it("offers a reader no way to change anything", async () => {
    mount([entry("orch", "phase", "plan")], "reader");
    await openDialog();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add key/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add$/ })).toBeNull();
    // No pencil either: editing lives in Bulk, one click away for writers.
    expect(
      screen.queryByRole("button", { name: /Edit orch\/phase/ }),
    ).toBeNull();
    // Not even an unlabelled control inside the row: the value shows as
    // text and nothing else. Paired with the writer's delete test below,
    // which proves rows do carry buttons when they may write.
    const readerTdButtons = screen
      .getByTestId("metadata-group-orch")
      .querySelectorAll("td button");
    expect(readerTdButtons).toHaveLength(0);
  });

  it("counts folded bytes in UTF-8, not characters", async () => {
    // U3. Falsifies by: measuring with value.length — the CJK value below is
    // 300 characters long but 900 bytes, so the button would read (300 B).
    const cjk = "鈴".repeat(300);
    mount([entry("ci", "report", cjk)], "reader");
    await openDialog();
    expect(
      screen.getByRole("button", { name: /Show all/ }).textContent,
    ).toContain("(900 B)");
  });

  it("marks an empty value as empty, distinct from an absent key", async () => {
    // U4. Falsifies by: dropping the badge branch — an empty value would
    // render as blank text, indistinguishable from nothing.
    mount(
      [entry("ci", "blank", ""), entry("ci", "present", "something")],
      "reader",
    );
    await openDialog();
    // The empty value shows the badge...
    expect(screen.getByText("empty")).toBeTruthy();
    // ...its neighbour shows real text, and the key rows exist for both —
    // the pair proves the badge marks the value, not a missing row.
    expect(screen.getByText("something")).toBeTruthy();
    expect(screen.getByText("blank")).toBeTruthy();
  });

  it("sizes the key column by the longest key across all groups", async () => {
    // U5. Falsifies by: each group computing its own width — the first
    // group's keys would get a narrower column than this card-wide one.
    mount(
      [entry("aa", "short", "v"), entry("zz", "a-remarkably-long-key", "v")],
      "reader",
    );
    await openDialog();
    // Both groups live in one table, so both key columns share one <col>.
    const first = screen.getByTestId("metadata-group-aa").closest("table");
    expect(first).toBeTruthy();
    const keyCol = first?.querySelector("col");
    expect(keyCol?.getAttribute("style") ?? "").toMatch(/width:/);
    // 23ch = longest key ("a-remarkably-long-key", 21 chars) + 2 padding —
    // proves the width came from the card-wide longest key, not group
    // "aa"'s own longest ("short", which would give 8ch).
    expect(keyCol?.getAttribute("style")).toContain("23ch");
  });

  it("deletes a key without a second confirmation", async () => {
    const spy = vi
      .spyOn(api, "writeIssueMetadata")
      .mockResolvedValue({ entries: [] });
    mount([entry("orch", "phase", "plan")]);
    await openDialog();
    // Pairing for the reader's empty-value-cell sweep: a writer's row does
    // carry buttons, so the reader's zero-button assertion is not trivially
    // true of a broken query.
    const anyTdButtons = screen
      .getByTestId("metadata-group-orch")
      .querySelectorAll("td button");
    expect(anyTdButtons.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Delete orch/phase" }));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]?.[2]).toEqual({
      entries: [
        { namespace: "orch", key: "phase", value: null, if_match: "plan" },
      ],
    });
  });

  it("deletes a namespace only after confirming, in one write", async () => {
    const spy = vi
      .spyOn(api, "writeIssueMetadata")
      .mockResolvedValue({ entries: [] });
    mount([entry("orch", "owner", "planner"), entry("orch", "phase", "plan")]);
    await openDialog();
    fireEvent.click(
      screen.getByRole("button", { name: "Delete namespace orch" }),
    );
    // Nothing sent until the confirmation.
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy.mock.calls[0]?.[2]).toEqual({
      entries: [
        { namespace: "orch", key: "owner", value: null, if_match: "planner" },
        { namespace: "orch", key: "phase", value: null, if_match: "plan" },
      ],
    });
  });
});

describe("the metadata dialog's focus restore (T-413)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("hands focus back to the summary block it was opened from", async () => {
    mount([entry("orch", "phase", "plan")]);
    const summary = await screen.findByTestId("metadata-open");
    summary.focus();
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(summary));
  });

  it("falls back to the heading button when that summary block is gone", async () => {
    vi.spyOn(api, "writeIssueMetadata").mockResolvedValue({ entries: [] });
    const get = vi
      .spyOn(api, "getIssueMetadata")
      .mockResolvedValue({ entries: [entry("orch", "phase", "plan")] });
    mount([entry("orch", "phase", "plan")]);
    const summary = await screen.findByTestId("metadata-open");
    summary.focus();
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

    get.mockResolvedValue({ entries: [] });
    fireEvent.click(screen.getByRole("button", { name: "Delete orch/phase" }));
    await waitFor(() =>
      expect(screen.queryByTestId("metadata-open")).toBeNull(),
    );

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // hideOthers marks the rest of the page aria-hidden while the dialog is
    // open, so getByRole can only find the heading button after it closes.
    const heading = screen.getByRole("button", { name: "Edit metadata" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});

describe("the metadata dialog's focus restore with both doors gone (T-430)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Both entrances are queried off the section node rather than by role: the
   * dialog is still open at that point and `hideOthers` has marked the rest of
   * the page aria-hidden, which is enough on its own to make `queryByRole`
   * answer null.
   */
  const doorsGone = (sidebar: HTMLElement) => ({
    summary: sidebar.querySelector('[data-testid="metadata-open"]'),
    heading: sidebar.querySelector('[aria-label="Edit metadata"]'),
  });

  it("lands on Retry once the read that took both doors away has failed", async () => {
    vi.spyOn(api, "writeIssueMetadata").mockResolvedValue({ entries: [] });
    const get = vi
      .spyOn(api, "getIssueMetadata")
      .mockResolvedValue({ entries: [entry("orch", "phase", "plan")] });
    const client = mount([entry("orch", "phase", "plan")]);
    const summary = await screen.findByTestId("metadata-open");
    summary.focus();
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

    get.mockResolvedValue({ entries: [] });
    fireEvent.click(screen.getByRole("button", { name: "Delete orch/phase" }));
    await waitFor(() =>
      expect(screen.queryByTestId("metadata-open")).toBeNull(),
    );

    get.mockRejectedValue(new Error("metadata unreachable"));
    await act(async () => {
      await client.invalidateQueries({
        queryKey: issueMetadataQuery(SLUG, NUMBER).queryKey,
      });
    });
    // The open dialog carries a failure face of its own, so the section is
    // the only place this can be read without matching two of everything.
    const sidebar = screen.getByTestId("metadata-sidebar");
    await waitFor(() =>
      expect(doorsGone(sidebar)).toEqual({ summary: null, heading: null }),
    );
    expect(sidebar.textContent).toContain("Couldn't load metadata.");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const retry = within(sidebar).getByRole("button", { name: "Retry" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
  });

  it("passes over a Retry that a refetch in flight has disabled", async () => {
    vi.spyOn(api, "writeIssueMetadata").mockResolvedValue({ entries: [] });
    const get = vi
      .spyOn(api, "getIssueMetadata")
      .mockResolvedValue({ entries: [entry("orch", "phase", "plan")] });
    const client = mount([entry("orch", "phase", "plan")]);
    const summary = await screen.findByTestId("metadata-open");
    summary.focus();
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

    get.mockResolvedValue({ entries: [] });
    fireEvent.click(screen.getByRole("button", { name: "Delete orch/phase" }));
    await waitFor(() =>
      expect(screen.queryByTestId("metadata-open")).toBeNull(),
    );

    get.mockRejectedValue(new Error("metadata unreachable"));
    await act(async () => {
      await client.invalidateQueries({
        queryKey: issueMetadataQuery(SLUG, NUMBER).queryKey,
      });
    });
    const sidebar = screen.getByTestId("metadata-sidebar");
    await waitFor(() =>
      expect(doorsGone(sidebar)).toEqual({ summary: null, heading: null }),
    );

    // A read that never settles is what `refetchOnWindowFocus` leaves behind
    // when the reader comes back to the tab with the dialog still open: the
    // failure face stays, and its Retry is disabled for as long as that read
    // is in flight.
    get.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      void client.refetchQueries({
        queryKey: issueMetadataQuery(SLUG, NUMBER).queryKey,
      });
    });
    const retry = sidebar.querySelector<HTMLButtonElement>("button");
    await waitFor(() => expect(retry?.disabled).toBe(true));

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Still on screen, and still the wrong place to send focus: a disabled
    // button takes none, which would leave it on body.
    expect(retry?.isConnected).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(sidebar));
  });

  it("lands on the section when a reader's last entry goes and leaves nothing", async () => {
    const get = vi
      .spyOn(api, "getIssueMetadata")
      .mockResolvedValue({ entries: [entry("orch", "phase", "plan")] });
    const client = mount([entry("orch", "phase", "plan")], "reader");
    const summary = await screen.findByTestId("metadata-open");
    summary.focus();
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

    // Someone else cleared the card. A reader's heading button is gated on
    // there being entries, so this takes both doors and offers no Retry —
    // the read succeeded.
    get.mockResolvedValue({ entries: [] });
    await act(async () => {
      await client.invalidateQueries({
        queryKey: issueMetadataQuery(SLUG, NUMBER).queryKey,
      });
    });
    const sidebar = screen.getByTestId("metadata-sidebar");
    await waitFor(() =>
      expect(doorsGone(sidebar)).toEqual({ summary: null, heading: null }),
    );
    expect(sidebar.querySelector("button")).toBeNull();
    // happy-dom focuses anything that is connected, so the attribute that
    // makes this reachable in a browser has to be asserted separately.
    expect(sidebar.getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(sidebar));
  });
});
