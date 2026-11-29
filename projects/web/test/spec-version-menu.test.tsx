import { formatTimestamp } from "@orz/ui/components/timestamp";
import { Toolbar } from "@orz/ui/components/toolbar";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { SpecVersionInfo, UserRef } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SpecBaselineMenu,
  SpecVersionMenu,
} from "../src/components/spec/spec-version-menu.tsx";
import { specSearchFor } from "../src/lib/spec-search.ts";
import { renderWithProviders } from "./render.tsx";

afterEach(() => {
  vi.restoreAllMocks();
});

const AUTHOR: UserRef = {
  id: 1,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine",
  avatar_url: null,
  owner: null,
};

const VERSIONS: SpecVersionInfo[] = [
  {
    number: 1,
    author: AUTHOR,
    message: "first cut of the design",
    created_at: "2026-01-01T10:00:00Z",
  },
  {
    number: 2,
    author: AUTHOR,
    message: null,
    created_at: "2026-01-02T11:30:00Z",
  },
  {
    number: 3,
    author: AUTHOR,
    message: "plan v1: nine steps",
    created_at: "2026-01-03T12:45:00Z",
  },
];

const WITHDRAWAL: NonNullable<SpecVersionInfo["withdrawal"]> = {
  actor: {
    ...AUTHOR,
    id: 2,
    login: "alice",
    display_name: "Alice",
    kind: "human",
  },
  created_at: "2026-01-02T12:00:00Z",
  reason: "Rework **scope** with @user and #123 [notes](https://example.test)",
};

function renderMenu(
  props: Partial<Parameters<typeof SpecVersionMenu>[0]> = {},
) {
  return renderWithProviders(
    <Toolbar aria-label="Spec">
      <SpecVersionMenu
        slug="demo"
        issueNumber={7}
        versions={VERSIONS}
        version={3}
        searchFor={(target) =>
          specSearchFor({
            file: "design.md",
            version: target,
            baseline: null,
            view: "rendered",
          })
        }
        {...props}
      />
    </Toolbar>,
  );
}

// `hidden`: an open menu hides the rest of the page from the accessibility
// tree, its own trigger included.
const trigger = () =>
  screen.getByRole("button", { name: /^Version v\d+$/, hidden: true });

async function openMenu(
  props?: Partial<Parameters<typeof SpecVersionMenu>[0]>,
) {
  const view = renderMenu(props);
  await waitFor(() => expect(trigger()).toBeTruthy());
  fireEvent.pointerDown(trigger(), { button: 0, pointerType: "mouse" });
  // The menu mounts in a portal, outside the render container.
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
  return view;
}

/** Every version item, in menu order. */
const versionLinks = () =>
  screen
    .getAllByRole("menuitem")
    .filter((item) => /^v\d/.test(item.textContent ?? ""));

describe("SpecVersionMenu (T-178, T-801)", () => {
  it("names the version on screen, and leaves its message to the toolbar", async () => {
    renderMenu();
    await waitFor(() => expect(trigger()).toBeTruthy());
    expect(trigger().textContent).toContain("v3");
    expect(trigger().textContent).not.toContain("plan v1: nine steps");
    expect(trigger().getAttribute("title")).toBeNull();
  });

  it("lists versions newest first with message, pusher and time", async () => {
    await openMenu();
    const items = versionLinks();
    expect(items.map((i) => i.textContent?.slice(0, 2))).toEqual([
      "v3",
      "v2",
      "v1",
    ]);

    const oldest = items[2];
    expect(oldest?.textContent).toContain("first cut of the design");
    expect(oldest?.textContent).toContain("Bot One");
    // As the timeline writes it: to the minute (T-756), the instant whole in
    // the title.
    const stamp = oldest?.querySelector("time");
    expect(new Date(stamp?.getAttribute("datetime") ?? "").toISOString()).toBe(
      "2026-01-01T10:00:00.000Z",
    );
    expect(stamp?.textContent).toBe(
      formatTimestamp("2026-01-01T10:00:00Z", "datetime"),
    );
    expect(stamp?.textContent).not.toMatch(/\d:\d\d:\d\d/);
  });

  it("leaves the pusher's chip unlinked inside the menu item (T-391)", async () => {
    await openMenu();
    const oldest = versionLinks()[2] as HTMLElement;

    // The item is itself the anchor to that version's url. A second anchor
    // nested in it is invalid content, and whichever of the two won the
    // click, one of them would be the wrong destination.
    expect(oldest.querySelectorAll('a[href^="/users/"]')).toHaveLength(0);
    // The other half: without it, a menu that stopped rendering the chip at
    // all would satisfy the line above.
    expect(oldest.textContent).toContain("Bot One");
  });

  it("falls back to 'no message' where a version pushed without one", async () => {
    await openMenu();
    const items = versionLinks();
    expect(items[1]?.textContent).toContain("no message");
  });

  it("drops a message that only repeats the version's number (T-801)", async () => {
    await openMenu({
      versions: VERSIONS.map((v) =>
        v.number === 2 ? { ...v, message: "v2" } : v,
      ),
    });
    const [, second] = versionLinks();
    // Read as "v2 v2" before; the number is all it said.
    expect(second?.textContent).toContain("no message");
    expect(second?.textContent).not.toMatch(/v2\s*v2/);
  });

  it("marks the version being viewed, and only it", async () => {
    await openMenu();
    const current = versionLinks().filter(
      (i) => i.getAttribute("aria-current") === "true",
    );
    expect(current).toHaveLength(1);
    expect(current[0]?.textContent?.slice(0, 2)).toBe("v3");
    // Its tick is orz's mark, standing where a radio item's does, and no other
    // row draws one (T-744).
    const ticked = versionLinks().filter(
      (i) => i.querySelector(".lucide-check") !== null,
    );
    expect(ticked).toEqual(current);
    expect(
      current[0]?.querySelector(
        '[data-slot="spec-version-menu-mark"] .lucide-check',
      ),
    ).not.toBeNull();
  });

  it("points every item at the url its caller builds", async () => {
    await openMenu();
    expect(versionLinks()[2]?.getAttribute("href")).toBe(
      "/projects/demo/issues/7/spec?file=design.md&v=1",
    );
  });

  it("carries the comparison across a version switch (T-192)", async () => {
    await openMenu({
      searchFor: (target) =>
        specSearchFor({
          file: "design.md",
          version: target,
          baseline: target > 1 ? target - 1 : null,
          view: "source",
        }),
    });
    expect(versionLinks()[1]?.getAttribute("href")).toBe(
      "/projects/demo/issues/7/spec?file=design.md&v=2&compare=1",
    );
    expect(versionLinks()[2]?.getAttribute("href")).toBe(
      "/projects/demo/issues/7/spec?file=design.md&v=1",
    );
  });

  it("keeps withdrawal history on its version after a new submission", async () => {
    await openMenu({
      versions: VERSIONS.map((v) =>
        v.number === 2 ? { ...v, withdrawal: WITHDRAWAL } : v,
      ),
    });
    expect(trigger().textContent).not.toContain("withdrawn");
    const [latest, withdrawn, oldest] = versionLinks();
    expect(latest?.textContent).not.toContain("withdrawn");
    expect(oldest?.textContent).not.toContain("withdrawn");
    expect(withdrawn?.textContent).toContain("Previously withdrawn by ");
    expect(withdrawn?.textContent).toContain("Alice");
    expect(withdrawn?.textContent).toContain(WITHDRAWAL.reason);
    const stamp = [...(withdrawn?.querySelectorAll("time") ?? [])].at(-1);
    expect(new Date(stamp?.getAttribute("datetime") ?? "").toISOString()).toBe(
      new Date(WITHDRAWAL.created_at).toISOString(),
    );
    expect(withdrawn?.querySelectorAll("a, strong, em")).toHaveLength(0);
    expect(withdrawn?.getAttribute("href")).toBe(
      "/projects/demo/issues/7/spec?file=design.md&v=2",
    );
  });

  it("leaves a version's withdrawal to the menu, not the closed trigger", async () => {
    await openMenu({
      version: 2,
      versions: VERSIONS.map((v) =>
        v.number === 2
          ? { ...v, withdrawal: { ...WITHDRAWAL, reason: null } }
          : v,
      ),
    });
    expect(trigger().textContent).toContain("v2");
    expect(trigger().textContent).not.toContain("withdrawn");
    const [, withdrawn] = versionLinks();
    expect(withdrawn?.textContent).toContain("Previously withdrawn by ");
  });
});

describe("SpecBaselineMenu (T-200, T-801)", () => {
  it("retains a withdrawn baseline and its historical comparison destination", async () => {
    renderWithProviders(
      <Toolbar aria-label="Spec">
        <SpecBaselineMenu
          slug="demo"
          issueNumber={7}
          version={3}
          baseline={2}
          versions={VERSIONS.map((v) =>
            v.number === 2 ? { ...v, withdrawal: WITHDRAWAL } : v,
          )}
          searchFor={(baseline) => ({ v: 3, compare: baseline })}
        />
      </Toolbar>,
    );
    const against = await screen.findByRole("button", { name: "Against v2" });
    // No push message on the trigger: the version menu beside it says what
    // the viewed version is, and this one only which it is read against.
    expect(against.textContent).not.toContain("withdrawn");
    fireEvent.pointerDown(against, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    const [withdrawn, oldest] = versionLinks();
    expect(withdrawn?.textContent).toContain("previous");
    expect(withdrawn?.textContent).toContain("Previously withdrawn by ");
    expect(withdrawn?.textContent).toContain("Alice");
    expect(withdrawn?.textContent).toContain(WITHDRAWAL.reason);
    expect(withdrawn?.querySelectorAll("a")).toHaveLength(0);
    expect(withdrawn?.getAttribute("href")).toBe(
      "/projects/demo/issues/7/spec?v=3&compare=2",
    );
    expect(oldest?.textContent).not.toContain("withdrawn");
    expect(oldest?.textContent).not.toContain("previous");
  });
});
