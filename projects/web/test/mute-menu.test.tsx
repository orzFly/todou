import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { IssueMuteMode, MuteList } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mutesQuery } from "../src/api/mutes.ts";
import { api } from "../src/api/queries.ts";
import { MuteMenu } from "../src/components/issue/mute-menu.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

afterEach(() => vi.restoreAllMocks());

const list = (mode: IssueMuteMode | null, projectMuted = false): MuteList => ({
  issues:
    mode === null
      ? []
      : [
          {
            project: { slug: "p", name: "Project" },
            number: 7,
            title: "card",
            body_preview: null,
            mode,
            muted_at: "2026-01-01T00:00:00Z",
          },
        ],
  projects: projectMuted
    ? [
        {
          slug: "p",
          name: "Project",
          icon_url: null,
          muted_at: "2026-01-01T00:00:00Z",
        },
      ]
    : [],
});

/** Mount with the mutes cache pre-seeded — no fetch, no suspense hang. */
async function mount(mutes: MuteList) {
  const client = testQueryClient();
  client.setQueryData(mutesQuery.queryKey, mutes);
  renderWithProviders(<MuteMenu slug="p" issueNumber={7} />, client);
  const trigger = await screen.findByRole("button");
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
  return trigger;
}

/** The menu is one radio group: the current setting is the checked item. */
const entry = (name: RegExp) => screen.getByRole("menuitemradio", { name });
const checked = (name: RegExp) => entry(name).getAttribute("aria-checked");

describe("MuteMenu (T-372)", () => {
  it("labels a future stored mode without checking a known option", async () => {
    const mode = "future_mute_mode" as IssueMuteMode;
    const trigger = await mount(list(mode));
    expect(trigger.getAttribute("aria-label")).toBe(
      'Notifications: unknown mute mode ("future_mute_mode")',
    );
    for (const item of screen.getAllByRole("menuitemradio")) {
      expect(item.getAttribute("aria-checked")).toBe("false");
    }
  });

  it("checks the stored setting, whichever of the three it is", async () => {
    await mount(list("forever"));
    expect(checked(/^Mute$/)).toBe("true");
    expect(checked(/^Snooze until new activity$/)).toBe("false");
  });

  it("checks snooze when that is the setting", async () => {
    await mount(list("until_activity"));
    expect(checked(/^Snooze until new activity$/)).toBe("true");
    expect(checked(/^Mute$/)).toBe("false");
  });

  it.each([
    [null, "Notifying", "lucide-bell-ring"],
    ["until_activity", "Snoozed", "lucide-bell-minus"],
    ["forever", "Muted", "lucide-bell-off"],
  ] as const)(
    "the bell names the %s setting as a state and draws it (T-573, T-891)",
    async (mode, face, icon) => {
      const trigger = await mount(list(mode));
      expect(trigger.getAttribute("aria-label")).toBe(`Notifications: ${face}`);
      // Only the icon: the state's word is the name and the tooltip's.
      expect(trigger.textContent).toBe("");
      const svgs = trigger.querySelectorAll("svg");
      expect(svgs.length).toBe(1);
      expect(svgs[0]?.classList.contains(icon)).toBe(true);
    },
  );

  it.each([
    [/^Notify$/, "lucide-bell-ring"],
    [/^Snooze until new activity$/, "lucide-bell-minus"],
    [/^Mute$/, "lucide-bell-off"],
  ])("draws %s with the bell its state shows (T-891)", async (name, icon) => {
    await mount(list(null));
    expect(entry(name).querySelector(`svg.${icon}`)).not.toBeNull();
  });

  it("checks notify when nothing is set", async () => {
    await mount(list(null));
    expect(checked(/^Notify$/)).toBe("true");
  });
  it("picks until_activity when snooze is chosen", async () => {
    const mute = vi.spyOn(api, "muteIssue").mockResolvedValue(undefined);
    await mount(list(null));
    fireEvent.click(entry(/^Snooze until new activity$/));
    await waitFor(() =>
      expect(mute).toHaveBeenCalledWith("p", 7, { mode: "until_activity" }),
    );
  });

  it("picks forever when mute is chosen", async () => {
    const mute = vi.spyOn(api, "muteIssue").mockResolvedValue(undefined);
    await mount(list(null));
    fireEvent.click(entry(/^Mute$/));
    await waitFor(() =>
      expect(mute).toHaveBeenCalledWith("p", 7, { mode: "forever" }),
    );
  });

  it("clears the row when notify is chosen", async () => {
    const unmute = vi.spyOn(api, "unmuteIssue").mockResolvedValue(undefined);
    await mount(list("forever"));
    fireEvent.click(entry(/^Notify$/));
    await waitFor(() => expect(unmute).toHaveBeenCalledWith("p", 7));
  });

  // The sentence it used to carry is gone (T-891), project mute or not.
  it("says nothing more when the whole project is muted", async () => {
    const trigger = await mount(list("forever", true));
    expect(trigger.getAttribute("aria-label")).toBe("Notifications: Muted");
    expect(screen.queryByText(/whole project is muted/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
