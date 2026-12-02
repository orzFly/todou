import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { act, render, screen } from "@testing-library/react";
import type { Me } from "@todou/shared";
import { Fragment, type ReactElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { RefPicker } from "../src/components/issue/ref-picker.tsx";
import { IssueReferencesDialog } from "../src/components/issue/references-dialog.tsx";
import {
  ActivityCalendarSkeleton,
  CommentSkeleton,
  EventRowSkeleton,
  FileTreeSkeleton,
  InsightsResultsSkeleton,
  IssueListBodySkeleton,
  IssueListRowSkeleton,
  IssueRowsSkeleton,
  PageSkeleton,
  type PageSkeletonKind,
  SearchResultsSkeleton,
  TimelineSkeleton,
  UserProfileSkeleton,
} from "../src/components/page-skeleton.tsx";
import { AppShell } from "../src/components/shell.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const WAIT = "[data-slot=delayed-skeleton]";

/** How many waits an element is drawn under, its own included. */
function waitsOver(element: Element): number {
  let count = 0;
  for (let at: Element | null = element; at; at = at.parentElement) {
    if (at.matches(WAIT)) count += 1;
  }
  return count;
}

/** Every bar and every card frame a skeleton draws. */
const drawn = (root: ParentNode) => [
  ...root.querySelectorAll("[data-slot=skeleton], [data-slot=card]"),
];

describe("waitsOver", () => {
  // The guard below is only as good as this count, so break it first.
  it("sees a skeleton that does not wait, and one that waits twice", () => {
    const view = render(
      <>
        <Skeleton data-testid="bare" />
        <DelayedSkeleton>
          <DelayedSkeleton>
            <Skeleton data-testid="twice" />
          </DelayedSkeleton>
        </DelayedSkeleton>
      </>,
    );
    expect(waitsOver(view.getByTestId("bare"))).toBe(0);
    expect(waitsOver(view.getByTestId("twice"))).toBe(2);
  });
});

const KINDS: PageSkeletonKind[] = [
  "list",
  "detail",
  "spec",
  "board",
  "insights",
  "sections",
  "projects",
  "inbox",
  "muted",
  "trash",
  "new-issue",
  "attachment-frame",
  "search",
  "grant-access",
  "cli-auth",
];

const SHAPES: [string, () => ReactElement][] = [
  ["the timeline", () => <TimelineSkeleton />],
  ["a comment", () => <CommentSkeleton />],
  ["an event", () => <EventRowSkeleton />],
  ["a file tree", () => <FileTreeSkeleton rows={3} />],
  ["the list's body", () => <IssueListBodySkeleton />],
  [
    "a group's row",
    () => (
      <ul>
        <IssueListRowSkeleton />
      </ul>
    ),
  ],
  ["the activity calendar", () => <ActivityCalendarSkeleton />],
  ["a user's cards", () => <IssueRowsSkeleton />],
  ["the user page", () => <UserProfileSkeleton />],
  ["the insights charts", () => <InsightsResultsSkeleton />],
  ["the search results", () => <SearchResultsSkeleton />],
];

describe("every skeleton waits half a second, once (T-877)", () => {
  it.each(KINDS)("the %s page", (kind) => {
    const view = render(<PageSkeleton kind={kind} />);
    const root = view.getByTestId("page-skeleton");
    expect(root.matches(WAIT)).toBe(true);
    const parts = drawn(root);
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) expect(waitsOver(part)).toBe(1);
  });

  it.each(SHAPES)("%s, standing alone", (_, shape) => {
    const view = render(shape());
    const parts = drawn(view.container);
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) expect(waitsOver(part)).toBe(1);
  });
});

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

// The wait carried over is written on the element, as a delay shortened by
// what has already passed; one that starts afresh writes nothing. Without a
// stylesheet the delay read back is 0, so what is written is minus the time
// gone by, on this clock.
let now = 0;
beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Stage = "route" | "page" | "content" | "again";
let show: (stage: Stage) => void = () => {};

/**
 * A page through its loads: the route's skeleton, the page's own taking over
 * in the same commit, the content, then a skeleton again for a later read.
 * Each stage is keyed, so every skeleton is a new element.
 */
function Page() {
  const [stage, setStage] = useState<Stage>("route");
  show = setStage;
  return (
    <Fragment key={stage}>
      {stage === "content" ? <p>content</p> : <PageSkeleton kind="inbox" />}
    </Fragment>
  );
}

async function step(stage: Stage, at: number) {
  now = at;
  await act(async () => show(stage));
  return screen.queryByTestId("page-skeleton");
}

describe("the shell's main (T-877)", () => {
  it("carries the route's wait into the page's own skeleton", async () => {
    renderWithProviders(
      <AppShell me={me}>
        <Page />
      </AppShell>,
      testQueryClient(),
    );
    const route = await screen.findByTestId("page-skeleton");
    expect(route.style.animationDelay).toBe("");

    const page = await step("page", 1300);
    expect(page).not.toBe(route);
    expect(page?.style.animationDelay).toBe("-300ms");

    expect(await step("content", 1500)).toBeNull();
    // Shown after the content, so a wait of its own.
    expect((await step("again", 4000))?.style.animationDelay).toBe("");
  });

  it("is what carries it: without the shell, each skeleton waits alone", async () => {
    renderWithProviders(<Page />);
    await screen.findByTestId("page-skeleton");
    expect((await step("page", 1300))?.style.animationDelay).toBe("");
  });

  it("gives an overlay a wait of its own while the page's goes on", async () => {
    vi.spyOn(api, "getIssueReferences").mockReturnValue(new Promise(() => {}));
    let open: () => void = () => {};
    function WithDialog() {
      const [opened, setOpened] = useState(false);
      open = () => setOpened(true);
      return (
        <>
          <PageSkeleton kind="detail" />
          {opened && (
            <>
              {/* Under the page's wait, as the dialog's would be without
                  its own. */}
              <DelayedSkeleton data-testid="page-part" />
              <IssueReferencesDialog
                slug="p"
                issueNumber={1}
                open
                onOpenChange={() => {}}
              />
            </>
          )}
        </>
      );
    }
    renderWithProviders(
      <AppShell me={me}>
        <WithDialog />
      </AppShell>,
      testQueryClient(),
    );
    await screen.findByTestId("page-skeleton");
    now = 3000;
    await act(async () => open());

    expect(screen.getByTestId("page-part").style.animationDelay).toBe(
      "-2000ms",
    );
    const dialog = await screen.findByRole("dialog");
    const waits = [...dialog.querySelectorAll<HTMLElement>(WAIT)];
    // Linked from, and links to.
    expect(waits).toHaveLength(2);
    // The first starts the dialog's wait; the second joins it with nothing
    // gone by.
    expect(waits.map((wait) => wait.style.animationDelay)).toEqual(["", "0ms"]);
  });

  it("gives the reference picker a wait of its own while the page's goes on (T-878)", async () => {
    const never = () => new Promise<never>(() => {});
    vi.spyOn(api, "getReferenceConfig").mockImplementation(never);
    vi.spyOn(api, "getReferenceDirectory").mockImplementation(never);
    vi.spyOn(api, "listProjects").mockImplementation(never);
    renderWithProviders(
      <AppShell me={me}>
        <PageSkeleton kind="detail" />
        <RefPicker
          slug="p"
          exclude={[]}
          pending={false}
          onPick={async () => {}}
          trigger={<button type="button">Add</button>}
        />
      </AppShell>,
      testQueryClient(),
    );
    await screen.findByTestId("page-skeleton");
    now = 3000;
    await act(async () => screen.getByRole("button", { name: "Add" }).click());

    const list = await screen.findByRole("listbox");
    const waits = [...list.querySelectorAll<HTMLElement>(WAIT)];
    expect(waits).toHaveLength(1);
    expect(waits[0]?.style.animationDelay).toBe("");
  });
});
