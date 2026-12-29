import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { sel } from "@orz/ui/names";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  type Project,
  type Settings,
  type Status,
  type StatusUsage,
  withProgress,
} from "@todou/shared";
import { type Action, type ExternalToast, toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insightsSettingsQuery } from "../src/api/insights.ts";
import {
  projectQuery,
  statusesQuery,
  statusUsageQuery,
} from "../src/api/queries.ts";
import { StatusesSection } from "../src/components/settings/statuses-section.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { glyphOf } from "./status-glyph.ts";
import { todouLook } from "./todou-look.ts";

// `toast(...)` itself is a call to watch, its methods (`toast.error`) stay
// spy-able as they were.
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast) };
});

const NAMES: Array<[string, "open" | "closed", string]> = [
  ["Backlog", "open", "#9ca3af"],
  ["Todo", "open", "#6b7280"],
  ["Next", "open", "#06b6d4"],
  ["In Progress", "open", "#3b82f6"],
  ["Ready to Ship", "open", "#f59e0b"],
  ["Shipped", "open", "#8b5cf6"],
  ["Done", "closed", "#22c55e"],
  ["Invalid", "closed", "#475569"],
];
const STATUSES: Status[] = NAMES.map(([name, category, color], i) => ({
  id: i + 1,
  name,
  category,
  color,
  position: i,
  is_default: name === "Todo",
  remind_once: false,
}));
const SHIPPED = 6;
const DONE = 7;

const ROLES: Record<string, string> = {
  Shipped: "completed",
  Done: "completed",
  Invalid: "excluded",
};
const settings = (overrides: Record<number, string> = {}): Settings =>
  ({
    version: "1.x",
    source: "default",
    roles: STATUSES.map((s) => ({
      status_id: s.id,
      name: s.name,
      category: s.category,
      color: s.color,
      position: s.position,
      role: overrides[s.id] ?? ROLES[s.name] ?? "remaining",
    })),
  }) as Settings;

const USAGE: StatusUsage[] = STATUSES.map((s) => ({
  id: s.id,
  issues: s.name === "Next" ? 5 : 0,
  trashed: s.name === "Invalid" ? 2 : 0,
}));

const project = (
  line: number | null,
  role: Project["viewer_role"] = "admin",
): Project => ({
  id: 1,
  slug: "todou",
  name: "todou",
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: role,
  block_clear_status_id: line,
});

type Call = { url: string; method?: string; body?: string };

function stubFetch(
  fail: (call: Call) => string | null = () => null,
  statuses: Status[] = STATUSES,
) {
  const calls: Call[] = [];
  // The project and the statuses refetched after a move have to carry the
  // line and the order it wrote.
  let line: number | null = SHIPPED;
  let order: Status[] = statuses;
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const call = {
      url,
      method: init?.method,
      body: init?.body === undefined ? undefined : String(init.body),
    };
    calls.push(call);
    const failure = fail(call);
    if (failure === null && url.endsWith("/statuses/order")) {
      const body = JSON.parse(call.body ?? "{}");
      line = body.block_clear_status_id ?? null;
      order = (body.ids as number[]).map((id, position) => ({
        ...(statuses.find((s) => s.id === id) as Status),
        position,
      }));
    }
    if (failure !== null) {
      return new Response(
        JSON.stringify({ error: { code: "conflict", message: failure } }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    const payload = url.endsWith("/statuses/usage")
      ? USAGE
      : url.endsWith("/statuses") && (init?.method ?? "GET") === "GET"
        ? order
        : url.endsWith("/insights/settings") ||
            url.includes("/insights/settings/roles/")
          ? settings()
          : url.endsWith("/statuses/order")
            ? { statuses: order, block_clear_status_id: line }
            : url.endsWith("/projects/todou")
              ? project(line)
              : STATUSES[0];
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
  return calls;
}

const writes = (calls: Call[]) =>
  calls.filter((c) => c.method !== undefined && c.method !== "GET");
const bodyOf = (call: Call | undefined) => JSON.parse(call?.body ?? "{}");

async function renderSection({
  line = SHIPPED as number | null,
  role = "admin" as Project["viewer_role"],
  roles = {} as Record<number, string>,
  statuses = STATUSES,
} = {}) {
  const client = testQueryClient();
  client.setQueryData(statusesQuery("todou").queryKey, statuses);
  client.setQueryData(projectQuery("todou").queryKey, project(line, role));
  client.setQueryData(insightsSettingsQuery("todou").queryKey, settings(roles));
  client.setQueryData(statusUsageQuery("todou").queryKey, USAGE);
  const view = renderWithProviders(<StatusesSection slug="todou" />, client);
  await screen.findByText("Backlog");
  return view;
}

const moveButton = (name: string, dir: "up" | "down") =>
  screen.getByRole("button", {
    name: `Move ${name} ${dir}`,
  }) as HTMLButtonElement;

/** The line's own row, found by its words. */
const seam = () =>
  screen.getByText("Blocks clear below").closest("li") as HTMLElement;
const follows = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** What `Reorder` last told a screen reader. */
const announced = () =>
  document.querySelector(sel("orz-reorder-status"))?.textContent;

beforeEach(() => {
  vi.mocked(toast).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Statuses settings (T-712)", () => {
  it("names only what departs from a status's category", async () => {
    stubFetch();
    await renderSection();
    expect(screen.getByText("completed in charts")).toBeTruthy();
    expect(screen.getByText("closed")).toBeTruthy();
    expect(screen.getByText("closed · excluded from charts")).toBeTruthy();
    for (const name of ["Backlog", "Next", "In Progress", "Ready to Ship"]) {
      const row = screen.getByLabelText(`edit status ${name}`);
      expect(row.textContent).toBe(name);
    }
    expect(screen.getByLabelText("edit status Todo").textContent).toBe(
      "Tododefault",
    );
  });

  it("titles the page with one h1", async () => {
    stubFetch();
    await renderSection();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Statuses");
    expect(heading.className).toBe("todou-page-title");
  });

  it("draws the line directly above the status it names", async () => {
    stubFetch();
    await renderSection();
    expect(
      follows(screen.getByLabelText("edit status Ready to Ship"), seam()),
    ).toBe(true);
    expect(follows(seam(), screen.getByLabelText("edit status Shipped"))).toBe(
      true,
    );
  });

  it("removes the line with ×, sending the order unchanged", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove the block clear line" }),
    );
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    const [put] = writes(calls);
    expect(put?.method).toBe("PUT");
    expect(put?.url).toContain("/statuses/order");
    expect(bodyOf(put)).toEqual({
      ids: STATUSES.map((s) => s.id),
      block_clear_status_id: null,
    });
    // Optimistic: the note replaces the line before the server answers.
    expect(
      await screen.findByText("Blocks clear at any closed status."),
    ).toBeTruthy();
  });

  it("puts the line back where it was from the toast's Undo", async () => {
    const calls = stubFetch();
    await renderSection();
    // A status moved after the line went: Undo keeps that order.
    fireEvent.click(
      screen.getByRole("button", { name: "Remove the block clear line" }),
    );
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Block clear line removed",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Undo" }),
        }),
      ),
    );
    fireEvent.click(moveButton("Backlog", "down"));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect(bodyOf(writes(calls)[1])).toEqual({
      ids: [2, 1, 3, 4, 5, 6, 7, 8],
      block_clear_status_id: null,
    });

    const options = vi.mocked(toast).mock.calls[0]?.[1] as ExternalToast;
    const action = options.action as Action;
    action.onClick({} as Parameters<Action["onClick"]>[0]);
    await waitFor(() => expect(writes(calls)).toHaveLength(3));
    expect(bodyOf(writes(calls)[2])).toEqual({
      ids: [2, 1, 3, 4, 5, 6, 7, 8],
      block_clear_status_id: SHIPPED,
    });
    expect(
      follows(seam(), await screen.findByLabelText("edit status Shipped")),
    ).toBe(true);
    // Only the removal offers an Undo.
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("with no line, draws one above the first closed status", async () => {
    const calls = stubFetch();
    await renderSection({ line: null });
    expect(screen.queryByText("Blocks clear below")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Draw a line" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({
      ids: STATUSES.map((s) => s.id),
      block_clear_status_id: DONE,
    });
  });

  it("moves a status with its ↓ in one request, and says where it went", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(moveButton("Backlog", "down"));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({
      ids: [2, 1, 3, 4, 5, 6, 7, 8],
      block_clear_status_id: SHIPPED,
    });
    await waitFor(() => expect(announced()).toBe("Backlog, position 2 of 8."));
  });

  it("fills the cups in the new order before the server has answered (T-1222)", async () => {
    stubFetch();
    const answer = fetch;
    vi.stubGlobal("fetch", ((input: unknown, init?: RequestInit) =>
      String(input).endsWith("/statuses/order")
        ? new Promise(() => {})
        : answer(input as string, init)) as typeof fetch);
    await renderSection({ statuses: withProgress(STATUSES) });
    const says = () =>
      ["Backlog", "Todo", "Next"].map(
        (name) => glyphOf(screen.getByText(name).closest("li"))?.says,
      );
    expect(says()).toEqual([0, 0.167, 0.333]);
    fireEvent.click(moveButton("Backlog", "down"));
    await waitFor(() => expect(says()).toEqual([0.167, 0, 0.333]));
  });

  it("previews how far along a status is, in the category being picked (T-1222)", async () => {
    stubFetch();
    await renderSection({ statuses: withProgress(STATUSES) });
    const row = screen.getByLabelText("edit status Next");
    fireEvent.click(row);
    expect(glyphOf(row)?.says).toBe(0.333);
    fireEvent.click(screen.getByRole("radio", { name: "Closed" }));
    expect(glyphOf(row)?.says).toBe("closed");
    // The others are as they are saved.
    expect(glyphOf(screen.getByLabelText("edit status Shipped"))?.says).toBe(
      0.833,
    );
  });

  // The buttons and Alt+arrows go through the same `onMove` a drop does,
  // so the press stands for all three: one move, one body.
  it("sends the same body for Alt+↓ in the row as for its ↓", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.keyDown(screen.getByLabelText("edit status Backlog"), {
      key: "ArrowDown",
      altKey: true,
    });
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({
      ids: [2, 1, 3, 4, 5, 6, 7, 8],
      block_clear_status_id: SHIPPED,
    });
  });

  it("says a status that crossed the line now clears blocks", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(moveButton("Ready to Ship", "down"));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({
      ids: [1, 2, 3, 4, 5, 6, 7, 8],
      block_clear_status_id: 5,
    });
    await waitFor(() =>
      expect(announced()).toBe(
        "Ready to Ship, position 5 of 8, clears blocks.",
      ),
    );
  });

  it("moving the line's own status above it sends the order and the line together", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(moveButton("Shipped", "up"));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({
      ids: [1, 2, 3, 4, 5, 6, 7, 8],
      block_clear_status_id: DONE,
    });
  });

  it("moves the line with its own ↓, and says where blocks clear now", async () => {
    const calls = stubFetch();
    await renderSection({ line: DONE });
    fireEvent.click(moveButton("the block clear line", "down"));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({
      ids: STATUSES.map((s) => s.id),
      block_clear_status_id: 8,
    });
    await waitFor(() =>
      expect(announced()).toBe("Blocks now clear from Invalid down."),
    );
  });

  it("never lets the line below the last status", async () => {
    stubFetch();
    await renderSection({ line: 8 });
    expect(moveButton("the block clear line", "down").disabled).toBe(true);
    expect(moveButton("the block clear line", "up").disabled).toBe(false);
    // Nor the last status over it, which would leave it last all the same.
    expect(moveButton("Invalid", "up").disabled).toBe(true);
    expect(moveButton("Done", "down").disabled).toBe(false);
  });

  it("holds still the row whose edits are not saved", async () => {
    stubFetch();
    await renderSection();
    fireEvent.click(screen.getByLabelText("edit status Next"));
    expect(moveButton("Next", "up").disabled).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Up Next" },
    });
    expect(moveButton("Next", "up").disabled).toBe(true);
    expect(moveButton("Next", "down").disabled).toBe(true);
    expect(moveButton("Todo", "down").disabled).toBe(false);
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(moveButton("Next", "up").disabled).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("draws the open row opaque while it is carried over the others", async () => {
    stubFetch();
    await renderSection();
    const look = await todouLook();
    const button = screen.getByLabelText("edit status Next");
    fireEvent.click(button);
    const row = button.closest("li") as HTMLElement;
    const ground = () => look.on(row)["background-color"];
    expect(ground()).toBe(look.words("bg-card")["background-color"]);
    // `Reorder` writes it on the row while a drag has it.
    row.setAttribute("data-lifted", "");
    expect(ground()).toBe(look.words("bg-popover")["background-color"]);
  });

  it("links each count to the status's issues, closed ones included", async () => {
    stubFetch();
    await renderSection();
    const link = screen.getByRole("link", { name: "5 issues" });
    const params = new URL(link.getAttribute("href") ?? "", "http://x")
      .searchParams;
    expect(params.get("status")).toMatch(/^"?3"?$/);
    expect(params.get("category")).toBe("all");
  });

  it("saves only what changed", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(screen.getByLabelText("edit status Next"));
    const save = screen.getByRole("button", { name: "Save" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: " Up Next " },
    });
    fireEvent.click(save);
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    const [patch] = writes(calls);
    expect(patch?.method).toBe("PATCH");
    expect(patch?.url).toContain("/statuses/3");
    expect(bodyOf(patch)).toEqual({ name: "Up Next" });
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  });

  it("sends a role change as its own request, beside the status's", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(screen.getByLabelText("edit status Next"));
    fireEvent.click(screen.getByRole("radio", { name: "Closed" }));
    fireEvent.click(screen.getByRole("radio", { name: "Excluded" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    const patch = writes(calls).find((c) => c.method === "PATCH");
    const role = writes(calls).find((c) => c.url.includes("/roles/3"));
    expect(bodyOf(patch)).toEqual({ category: "closed" });
    expect(role?.method).toBe("PUT");
    expect(bodyOf(role)).toEqual({ role: "excluded" });
  });

  it("keeps the row open with its draft when one request fails", async () => {
    stubFetch((call) =>
      call.url.includes("/roles/") ? "insights settings are busy" : null,
    );
    await renderSection();
    fireEvent.click(screen.getByLabelText("edit status Next"));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Up Next" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Completed" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save how it counts in burn charts.insights settings are busy",
    );
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Up Next",
    );
  });

  it("leaves an unknown stored role alone unless one is picked", async () => {
    const calls = stubFetch();
    await renderSection({ roles: { 3: "forecast" } });
    fireEvent.click(screen.getByLabelText("edit status Next"));
    expect(screen.getByText("forecast")).toBeTruthy();
    for (const label of ["Remaining", "Completed", "Excluded"]) {
      expect(
        screen.getByRole("radio", { name: label }).getAttribute("aria-checked"),
      ).toBe("false");
    }
    fireEvent.click(
      screen.getByRole("checkbox", { name: "New issues start here" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(bodyOf(writes(calls)[0])).toEqual({ is_default: true });
  });

  it.each([
    ["Next", "5 issues are in it — move them first."],
    ["Invalid", "2 trashed issues are still in it."],
    ["Shipped", "Blocks clear here — move the line first."],
  ])("refuses to delete %s while the server would", async (name, reason) => {
    stubFetch();
    await renderSection();
    fireEvent.click(screen.getByLabelText(`edit status ${name}`));
    const remove = screen.getByRole("button", { name: /Delete/ });
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    expect(remove.parentElement?.textContent).toContain(reason);
  });

  it("deletes an empty status only once confirmed", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(screen.getByLabelText("edit status Backlog"));
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    expect(
      await screen.findByText(
        "Burn charts will count time spent in it as unknown.",
        { exact: false },
      ),
    ).toBeTruthy();
    expect(writes(calls)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Delete status" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]?.method).toBe("DELETE");
    expect(writes(calls)[0]?.url).toContain("/statuses/1");
  });

  it("creates with the default role, and sends a role only when picked otherwise", async () => {
    const calls = stubFetch();
    await renderSection();
    fireEvent.click(screen.getByRole("button", { name: /New status/ }));
    // Two lists in one groove: each ends in corners of its own, so they stand
    // apart as two blocks do (T-1085).
    const form = document.querySelector("li[data-open]");
    expect(form?.parentElement?.children).toHaveLength(1);
    expect(form?.className.split(" ")).toContain("mb-1.5");
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Review" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Excluded" }));
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect(writes(calls)[0]?.method).toBe("POST");
    expect(bodyOf(writes(calls)[0])).toMatchObject({
      name: "Review",
      category: "open",
    });
    expect(bodyOf(writes(calls)[1])).toEqual({ role: "excluded" });
  });

  describe("remind once (T-1001)", () => {
    const REMIND = "Remind only once about specs and questions";
    const reminding = (...names: string[]) =>
      STATUSES.map((s) => ({ ...s, remind_once: names.includes(s.name) }));
    const box = () =>
      screen.queryByRole("checkbox", { name: REMIND }) as HTMLElement | null;

    it("tags an open status that reminds once, ahead of its chart exception", async () => {
      const statuses = reminding("Backlog", "Shipped", "Done");
      stubFetch(undefined, statuses);
      await renderSection({ statuses });
      expect(screen.getByLabelText("edit status Backlog").textContent).toBe(
        "Backlogreminds only once",
      );
      expect(screen.getByLabelText("edit status Shipped").textContent).toBe(
        "Shippedreminds only once · completed in charts",
      );
      // A closed status keeps the switch without acting on it.
      expect(screen.getByLabelText("edit status Done").textContent).toBe(
        "Doneclosed",
      );
    });

    it("offers the box on an open status only, and keeps it across a switch to Closed", async () => {
      stubFetch();
      await renderSection();
      fireEvent.click(screen.getByLabelText("edit status Next"));
      expect(box()?.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(box() as HTMLElement);
      expect(box()?.getAttribute("aria-checked")).toBe("true");
      expect(screen.getByLabelText("edit status Next").textContent).toBe(
        "Nextreminds only once",
      );

      fireEvent.click(screen.getByRole("radio", { name: "Closed" }));
      expect(box()).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: "Open" }));
      expect(box()?.getAttribute("aria-checked")).toBe("true");
    });

    it("sits after New issues start here, or after In burn charts on a new status", async () => {
      stubFetch();
      await renderSection();
      fireEvent.click(screen.getByLabelText("edit status Todo"));
      const isDefault = screen.getByRole("checkbox", {
        name: "New issues start here",
      });
      expect(follows(isDefault, box() as HTMLElement)).toBe(true);
      // Behind the line that shows up under the default's box, too.
      fireEvent.click(isDefault);
      const without = screen.getByText(/Without a default they start in/);
      expect(follows(without, box() as HTMLElement)).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(screen.getByRole("button", { name: /New status/ }));
      expect(
        screen.queryByRole("checkbox", { name: "New issues start here" }),
      ).toBeNull();
      expect(
        follows(
          screen.getByRole("radio", { name: "Excluded" }),
          box() as HTMLElement,
        ),
      ).toBe(true);
    });

    it("saves the box alone when it is all that changed", async () => {
      const calls = stubFetch();
      await renderSection();
      fireEvent.click(screen.getByLabelText("edit status Next"));
      fireEvent.click(box() as HTMLElement);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(writes(calls)).toHaveLength(1));
      const [patch] = writes(calls);
      expect(patch?.method).toBe("PATCH");
      expect(patch?.url).toContain("/statuses/3");
      expect(bodyOf(patch)).toEqual({ remind_once: true });
    });

    it("turns it off on a status that has it", async () => {
      const statuses = reminding("Backlog");
      const calls = stubFetch(undefined, statuses);
      await renderSection({ statuses });
      fireEvent.click(screen.getByLabelText("edit status Backlog"));
      expect(box()?.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(box() as HTMLElement);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(writes(calls)).toHaveLength(1));
      expect(bodyOf(writes(calls)[0])).toEqual({ remind_once: false });
    });

    it("creates with it, and never a closed status with it", async () => {
      const calls = stubFetch();
      await renderSection();
      fireEvent.click(screen.getByRole("button", { name: /New status/ }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Someday" },
      });
      fireEvent.click(box() as HTMLElement);
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
      await waitFor(() => expect(writes(calls)).toHaveLength(1));
      expect(bodyOf(writes(calls)[0])).toMatchObject({
        name: "Someday",
        category: "open",
        remind_once: true,
      });

      await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: /New status/ }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Shelved" },
      });
      fireEvent.click(box() as HTMLElement);
      fireEvent.click(screen.getByRole("radio", { name: "Closed" }));
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
      await waitFor(() => expect(writes(calls)).toHaveLength(2));
      expect(bodyOf(writes(calls)[1])).toMatchObject({
        name: "Shelved",
        category: "closed",
        remind_once: false,
      });
    });

    it("counts a checked box as an unsaved new status", async () => {
      stubFetch();
      await renderSection();
      fireEvent.click(screen.getByRole("button", { name: /New status/ }));
      expect(hasUnsavedWork()).toBe(false);
      fireEvent.click(box() as HTMLElement);
      expect(hasUnsavedWork()).toBe(true);
    });
  });

  it("shows a read-only member the list without its controls", async () => {
    stubFetch();
    const view = await renderSection({ role: "writer" });
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
    expect(
      view.container.querySelector("[data-slot=reorder-handle]"),
    ).toBeNull();
    expect(view.container.querySelector("[data-slot=reorder]")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Remove the block clear line" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /New status/ })).toBeNull();
    expect(screen.queryByLabelText("edit status Next")).toBeNull();
    expect(screen.getByText("Blocks clear below")).toBeTruthy();
    expect(screen.getByRole("link", { name: "5 issues" })).toBeTruthy();
  });
});
