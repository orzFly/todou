import { formatTimestamp } from "@orz/ui/components/timestamp";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MuteList } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mutesQuery } from "../src/api/mutes.ts";
import { api } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { MutedPage } from "../src/pages/muted.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const full: MuteList = {
  issues: [
    {
      project: { slug: "p", name: "Project" },
      number: 7,
      title: "noisy card",
      body_preview: null,
      mode: "forever",
      muted_at: "2026-01-01T00:00:00Z",
    },
  ],
  projects: [
    {
      slug: "q",
      name: "Quiet Project",
      icon_url: null,
      muted_at: "2026-01-01T00:00:00Z",
    },
  ],
};

/** Mount with the mutes cache pre-seeded — no fetch, no suspense hang. */
function mount(mutes: MuteList) {
  const client = testQueryClient();
  client.setQueryData(mutesQuery.queryKey, mutes);
  vi.spyOn(api, "getMutes").mockResolvedValue(mutes);
  vi.spyOn(api, "getReferenceConfig").mockReturnValue(Promise.race([]));
  return { client, ...renderWithProviders(<MutedPage />, client) };
}

describe("muted page (T-380)", () => {
  it("keeps the exact project link name while initials become the REF fallback (T-441)", async () => {
    const { client } = mount(full);
    const link = await screen.findByRole("link", {
      name: "Quiet Project",
    });
    expect(link.getAttribute("href")).toBe("/projects/q");
    expect(within(link).getByText("QP")).toBeTruthy();
    expect(link.querySelector("img")).toBeNull();

    await act(async () => {
      client.setQueryData(referenceConfigQuery("q").queryKey, {
        format: { prefix: "QUIET", history: [] },
        autolinks: [],
      });
    });
    await waitFor(() => expect(within(link).getByText("QUI")).toBeTruthy());
    expect(screen.getByRole("link", { name: "Quiet Project" })).toBe(link);
    const row = link.closest("li");
    if (!row) throw new Error("Missing muted project row");
    expect(within(row).getByRole("button", { name: "Unmute" })).toBeTruthy();
  });

  it("loads the uploaded project icon without changing the link name (T-441)", async () => {
    class LoadedImage extends EventTarget {
      complete = true;
      naturalWidth = 20;
      crossOrigin: string | null = null;
      referrerPolicy = "";
      src = "";
    }
    vi.stubGlobal("Image", LoadedImage);
    const iconUrl = "/api/projects/2/icon?v=muted";
    mount({
      issues: [],
      projects: [{ ...full.projects[0], icon_url: iconUrl }],
    });
    const link = await screen.findByRole("link", {
      name: "Quiet Project",
    });
    await waitFor(() =>
      expect(link.querySelector("img")?.getAttribute("src")).toBe(iconUrl),
    );
    expect(within(link).queryByText("QP")).toBeNull();
    expect(screen.getByRole("link", { name: "Quiet Project" })).toBe(link);
  });

  it("keeps the fallback and actionable name when an uploaded icon cannot load (T-441)", async () => {
    const requested: string[] = [];
    class FailedImage extends EventTarget {
      complete = true;
      naturalWidth = 0;
      crossOrigin: string | null = null;
      referrerPolicy = "";
      set src(value: string) {
        requested.push(value);
      }
    }
    vi.stubGlobal("Image", FailedImage);
    mount({
      issues: [],
      projects: [
        { ...full.projects[0], icon_url: "/api/projects/2/icon?v=missing" },
      ],
    });
    const link = await screen.findByRole("link", {
      name: "Quiet Project",
    });
    await waitFor(() =>
      expect(requested).toContain("/api/projects/2/icon?v=missing"),
    );
    expect(within(link).getByText("QP")).toBeTruthy();
    expect(link.querySelector("img")).toBeNull();
  });

  it("renders a newer server mute mode without losing the unmute action", async () => {
    const mode = "future_mute_mode" as MuteList["issues"][number]["mode"];
    const mutes = {
      ...full,
      issues: full.issues.map((issue) => ({ ...issue, mode })),
    };
    mount(mutes);
    expect(
      await screen.findByText('unknown mute mode ("future_mute_mode")'),
    ).toBeTruthy();
    const row = screen.getByRole("link", { name: /noisy card/ }).closest("li");
    if (!row) throw new Error("Missing muted row");
    expect(within(row).getByRole("button", { name: "Unmute" })).toBeTruthy();
    expect(row.textContent).not.toContain("undefined");
  });

  it("renders both lists and unmutes the project from its row", async () => {
    const unmuteProject = vi
      .spyOn(api, "unmuteProject")
      .mockResolvedValue(undefined);

    mount(full);
    expect(await screen.findByText("Quiet Project")).toBeTruthy();
    expect(await screen.findByText(/noisy card/)).toBeTruthy();

    fireEvent.click(
      screen.getAllByRole("button", { name: "Unmute" })[0] as HTMLElement,
    );
    await waitFor(() => expect(unmuteProject).toHaveBeenCalledWith("q"));
  });

  it("unmutes the card from its row", async () => {
    const unmuteIssue = vi
      .spyOn(api, "unmuteIssue")
      .mockResolvedValue(undefined);

    mount(full);
    await screen.findByText(/noisy card/);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Unmute" })[1] as HTMLElement,
    );
    await waitFor(() => expect(unmuteIssue).toHaveBeenCalledWith("p", 7));
  });

  it("states it plainly when nothing is muted", async () => {
    mount({ issues: [], projects: [] });
    // The two sentences it always was, as orz's title and body (T-797).
    const title = await screen.findByText("Nothing is muted");
    const state = title.closest("[data-slot=empty-state]") as HTMLElement;
    expect(state.textContent).toContain(
      "A muted card or project stays out of the Inbox and its unread markers go grey.",
    );
    expect(document.querySelector(".border-dashed")).toBeNull();
  });

  it("shows a failure with raw detail and Retry fetches the list again", async () => {
    const get = vi.spyOn(api, "getMutes").mockRejectedValue(new Error("boom"));
    renderWithProviders(<MutedPage />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    // What failed is the title; the server's words stand below it once
    // (T-758), the failure upright in place of the lists (T-797).
    const title = screen.getByText("Couldn't load the muted list");
    expect(screen.getByText("boom")).toBeTruthy();
    expect(
      partOf(title.closest("[data-slot=empty-state]"), "empty-state")
        .orientation,
    ).toBe("vertical");
    expect(get).toHaveBeenCalledTimes(1);
    get.mockResolvedValue({ issues: [], projects: [] });
    fireEvent.click(retry);
    await screen.findByText(/Nothing is muted/);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("draws its own skeleton while loading, then the way back to the inbox", async () => {
    let answer: (mutes: MuteList) => void = () => {};
    vi.spyOn(api, "getMutes").mockReturnValue(
      new Promise<MuteList>((resolve) => {
        answer = resolve;
      }),
    );
    // At its own address: from home, the way back would be where it is.
    renderWithProviders(<MutedPage />, testQueryClient(), {
      initialEntry: "/inbox/muted",
      mountAt: "/inbox/muted",
    });
    const skeleton = await screen.findByTestId("page-skeleton");
    expect(skeleton.getAttribute("data-kind")).toBe("muted");
    expect(screen.queryByText(/Nothing is muted/)).toBeNull();
    await act(async () => answer(full));
    const back = await screen.findByRole("link", { name: "Back to Inbox" });
    expect(back.getAttribute("href")).toBe("/");
    // A way back is not where the reader already is (T-797).
    expect(back.getAttribute("aria-current")).toBeNull();
    // An arrow ahead of the title, as on a card (T-1184).
    expect(back.textContent).toBe("");
    expect(back.nextElementSibling).toBe(
      screen.getByRole("heading", { level: 1, name: "Muted" }),
    );
  });

  it("uses the project's reference prefix, with a nonblocking #N fallback", async () => {
    const { client } = mount(full);
    // Only the title is the link now; the ref beside it is IssueRef (T-797).
    const title = await screen.findByRole("link", { name: "noisy card" });
    expect(title.getAttribute("href")).toBe("/projects/p/issues/7");
    const row = title.closest("li") as HTMLElement;
    const fallback = within(row).getByText("#7");
    expect(look.on(fallback)).toMatchObject(look.words("font-mono"));
    expect(title.contains(fallback)).toBe(false);
    client.setQueryData(referenceConfigQuery("p").queryKey, {
      format: { prefix: "T", history: [] },
      autolinks: [],
    });
    await within(row).findByText("T-7");
    expect(within(row).queryByText("#7")).toBeNull();
    // The project is named on the line below, not in the link.
    expect(within(row).getByText("Project")).toBeTruthy();
  });

  it("renders both mute modes, section headings, and absolute mute times", async () => {
    mount({
      ...full,
      issues: [
        ...full.issues,
        {
          ...full.issues[0],
          number: 8,
          title: "temporary quiet",
          mode: "until_activity",
        },
      ],
    });
    await screen.findByRole("heading", { name: "Projects" });
    expect(screen.getByRole("heading", { name: "Issues" })).toBeTruthy();
    // Each section is a groove its rows lie in, its title cut into the top, as
    // a group of the inbox is (T-1085).
    for (const name of ["Projects", "Issues"]) {
      const heading = screen.getByRole("heading", { level: 2, name });
      const header = heading.closest("[data-slot=group-header]") as HTMLElement;
      const list = header.parentElement as HTMLElement;
      partOf(list, "list");
      expect(list.hasAttribute("data-framed")).toBe(true);
      expect(header.nextElementSibling?.tagName).toBe("UL");
      expect(heading.closest("[data-slot=card]")).toBeNull();
    }
    const rowOf = (title: RegExp) =>
      screen.getByRole("link", { name: title }).closest("li") as HTMLElement;
    expect(within(rowOf(/noisy card/)).getByText("Muted")).toBeTruthy();
    expect(within(rowOf(/temporary quiet/)).getByText("Snoozed")).toBeTruthy();
    const project = screen.getByRole("link", { name: "Quiet Project" });
    expect(project.getAttribute("href")).toBe("/projects/q");
    for (const link of [
      project,
      screen.getByRole("link", { name: /noisy card/ }),
    ]) {
      const time = link.closest("li")?.querySelector("time");
      // To the minute like every other time (T-756), not `toLocaleString()`
      // seconds; the full instant is the title, never the server's ISO.
      expect(time?.textContent).toBe(formatTimestamp("2026-01-01T00:00:00Z"));
      expect(time?.getAttribute("datetime")).toBe(
        new Date("2026-01-01T00:00:00Z").toISOString(),
      );
      expect(time?.getAttribute("title")).toBeTruthy();
      expect(time?.getAttribute("title")).not.toBe("2026-01-01T00:00:00Z");
    }
  });

  it.each(["project", "issue"] as const)(
    "removes an unmuted %s after the list refetch, leaving the other section",
    async (kind) => {
      const { client } = mount(full);
      const unmuteProject = vi
        .spyOn(api, "unmuteProject")
        .mockResolvedValue(undefined);
      const unmuteIssue = vi
        .spyOn(api, "unmuteIssue")
        .mockResolvedValue(undefined);
      const get = vi.mocked(api.getMutes);
      await screen.findByText(/noisy card/);
      const remaining =
        kind === "project"
          ? { projects: [], issues: full.issues }
          : { projects: full.projects, issues: [] };
      get.mockResolvedValue(remaining);
      const label = kind === "project" ? "Quiet Project" : /noisy card/;
      const row = screen.getByRole("link", { name: label }).closest("li");
      if (!row) throw new Error("Missing muted row");
      fireEvent.click(within(row).getByRole("button", { name: "Unmute" }));
      await waitFor(() =>
        expect(screen.queryByRole("link", { name: label })).toBeNull(),
      );
      expect(
        screen.queryByRole("heading", {
          name: kind === "project" ? "Projects" : "Issues",
        }),
      ).toBeNull();
      expect(
        screen.getByRole("heading", {
          name: kind === "project" ? "Issues" : "Projects",
        }),
      ).toBeTruthy();
      expect(client.getQueryData(mutesQuery.queryKey)).toEqual(remaining);
      expect(
        kind === "project" ? unmuteProject : unmuteIssue,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it("shows the empty state after unmuting the last row", async () => {
    mount({ projects: full.projects, issues: [] });
    vi.spyOn(api, "unmuteProject").mockResolvedValue(undefined);
    await screen.findByText("Quiet Project");
    vi.mocked(api.getMutes).mockResolvedValue({ issues: [], projects: [] });
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    await screen.findByText(/Nothing is muted/);
    expect(screen.queryByRole("button", { name: "Unmute" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Projects" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Issues" })).toBeNull();
  });
});
