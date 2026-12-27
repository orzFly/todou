import { readPart } from "@orz/ui/names";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Issue,
  RefPlacement,
  SpecComments,
  SpecFiles,
  SpecInfo,
} from "@todou/shared";
import { MePrefs, TodouError } from "@todou/shared";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { STICKY_CAP } from "../src/components/shared/sticky-cap.ts";
import { ShellHeaderContext } from "../src/lib/shell-header.ts";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { SpecViewPage } from "../src/pages/spec-view.tsx";
import { FakeResizeObserver, resizePage } from "./fake-resize-observer.ts";
import { partOf } from "./orz-part.ts";
import { mockProjectRole } from "./project-role.ts";
import { DOCUMENT_HEADER, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

vi.mock("@pierre/diffs/react", () => ({
  FileDiff: () => <div data-testid="diff" />,
  File: () => <div data-testid="file-view" />,
  CodeView: () => null,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeResizeObserver.instances = [];
  localStorage.clear();
  // testing-library removes only the container it made, and the shell stub
  // stands beside it.
  for (const header of document.querySelectorAll("header")) header.remove();
  // Back to happy-dom's own answer, which `pageHeight` shadows.
  delete (document.documentElement as { scrollHeight?: number }).scrollHeight;
});

/**
 * The shell header the page really sits under. Its height is part of the strip
 * the counter measures against, and happy-dom answers 0 from every
 * `getBoundingClientRect()`, so it only reaches the page when stubbed.
 */
function shellHeader(height = 57): void {
  const header = document.createElement("header");
  // At the top of the page, where the shell pins it: the insets read its
  // bottom edge (T-585).
  header.getBoundingClientRect = () =>
    ({ height, top: 0, bottom: height }) as DOMRect;
  document.body.append(header);
}

/**
 * How tall the document is. happy-dom lays nothing out and answers 0, which
 * reads as a page already at its bottom with every stop out of reach; the
 * page's ↓ walks those one by one without scrolling (T-801). Every case gets
 * a long page unless it is about the bottom.
 */
function pageHeight(height: number): void {
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    get: () => height,
  });
}

const AUTHOR = {
  id: 1,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

// design.md is edited by v2, stable.md is carried over untouched, and
// fresh.md appears in v2 — one file per rendered-mode matrix column.
// design.md changes three of its four paragraphs, so the counter has more
// than one stop to count; the untouched paragraph neighbours a changed one
// and therefore never folds away.
const BODIES: Record<number, Record<string, string>> = {
  1: {
    "design.md": "line one\n\nline two\n\nline three\n\nline four\n",
    "stable.md": "unchanged\n",
  },
  2: {
    "design.md":
      "line one, rewritten\n\nline two\n\nline three, rewritten\n\nline four, rewritten\n",
    "stable.md": "unchanged\n",
    "fresh.md": "brand new\n",
  },
};

const TITLE = "Return navigation and reading position";

/** The card this spec belongs to, which the toolbar's identity names. */
const ISSUE = {
  id: 407,
  number: 1,
  title: TITLE,
  body_preview: null,
  body: "",
  status: {
    id: 1,
    name: "In Progress",
    category: "open",
    color: "#bf8700",
    position: 2,
    is_default: false,
    remind_once: false,
  },
  author: AUTHOR,
  assignees: [],
  labels: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: 2,
  spec_review_status: "unreviewed",
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
} satisfies Issue;

type SpecOptions = {
  detail?: RefPlacement;
  /** The newest version; 1 is a spec with nothing before or after it. */
  current?: 1 | 2;
  /** Each version's push message, by number; `v<n>` unless given. */
  messages?: Record<number, string | null>;
};

function mockSpec({
  detail = "before",
  current = 2,
  messages = {},
}: SpecOptions = {}) {
  // The identity reads the card and the reader's ref-placement preference
  // (T-407). Both are real requests; unmocked they ride the offline guard.
  vi.spyOn(api, "getIssue").mockResolvedValue(ISSUE);
  vi.spyOn(api, "getMyPrefs").mockResolvedValue(
    MePrefs.parse({ ref_placement_detail: detail }),
  );
  const numbers = current === 1 ? [1] : [1, 2];
  const info: SpecInfo = {
    current_version: current,
    current_version_cursor: `c${current}`,
    review_status: "unreviewed",
    unresolved_comments: 0,
    unresolved_carried_comments: 0,
    files: Object.entries(BODIES[current] ?? {}).map(([path, body]) => ({
      path,
      size: body.length,
    })),
    versions: numbers.map((number) => ({
      number,
      author: AUTHOR,
      message: number in messages ? (messages[number] ?? null) : `v${number}`,
      created_at: `2026-01-0${number}T00:00:00Z`,
    })),
  };
  mockProjectRole();
  vi.spyOn(api, "getSpec").mockResolvedValue(info);
  vi.spyOn(api, "getSpecFiles").mockImplementation(
    (_slug, _number, version): Promise<SpecFiles> => {
      const v = version ?? current;
      return Promise.resolve({
        version: v,
        files: Object.entries(BODIES[v] ?? {}).map(([path, body]) => ({
          path,
          body,
          size: body.length,
        })),
      });
    },
  );
  const comments: SpecComments = { current_version: current, items: [] };
  vi.spyOn(api, "getSpecComments").mockResolvedValue(comments);
  // The prefix carries no separator of its own — `refToken` adds the dash —
  // so this project spells its first card `T-1`.
  vi.spyOn(api, "getReferenceConfig").mockResolvedValue({
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
}

function renderSpecView(search: string) {
  shellHeader();
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    component: SpecViewPage,
    validateSearch: parseSpecSearch,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([issueRoute, specRoute]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/projects/demo/issues/1/spec${search}`],
    }),
    defaultPendingMs: 0,
  });
  const view = render(
    <ShellHeaderContext.Provider value={DOCUMENT_HEADER}>
      <QueryClientProvider client={testQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ShellHeaderContext.Provider>,
  );
  return { ...view, router };
}

/** The toolbar, once its data has landed. */
async function toolbar(search: string, options?: SpecOptions) {
  pageHeight(5000);
  mockSpec(options);
  const view = renderSpecView(search);
  await view.findByRole("button", { name: /finish review/i });
  await view.findByText(TITLE);
  // The baseline snapshot decides several controls' state; wait for it
  // rather than assert against the moment before it arrives.
  if ((options?.current ?? 2) > 1) {
    await waitFor(() =>
      expect(api.getSpecFiles).toHaveBeenCalledWith("demo", 1, 1),
    );
  }
  return view;
}

type View = Awaited<ReturnType<typeof toolbar>>;

/**
 * Every control the toolbar may draw, found the way a reader finds it: by
 * role and name, the counter by its test id.
 */
const PROBES: [name: string, find: (view: View) => Element | null][] = [
  ["back", (v) => v.queryByRole("link", { name: /^Back to/ })],
  ["title", (v) => v.queryByText(TITLE)],
  ["status", (v) => v.queryByText("awaiting review")],
  ["comment-file", (v) => v.queryByRole("button", { name: "Comment file" })],
  ["finish", (v) => v.queryByRole("button", { name: /^Finish review/ })],
  ["files", (v) => v.queryByRole("button", { name: "Files" })],
  ["rendered", (v) => v.queryByRole("button", { name: "Rendered" })],
  ["source", (v) => v.queryByRole("button", { name: "Source" })],
  ["version", (v) => v.queryByRole("button", { name: /^Version v\d/ })],
  ["compare", (v) => v.queryByRole("button", { name: "Compare" })],
  ["against", (v) => v.queryByRole("button", { name: /^Against v\d/ })],
  ["fold", (v) => v.queryByRole("button", { name: "Fold" })],
  ["wrap", (v) => v.queryByRole("button", { name: "Wrap" })],
  ["prev", (v) => v.queryByRole("button", { name: /^Previous / })],
  ["count", (v) => countOf(v)],
  ["next", (v) => v.queryByRole("button", { name: /^Next / })],
];

/** The controls on screen, in document order. */
function controls(view: View): string[] {
  const found = PROBES.flatMap(([name, find]) => {
    const el = find(view);
    return el === null ? [] : [{ name, el }];
  });
  found.sort((a, b) =>
    a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1,
  );
  return found.map((entry) => entry.name);
}

const button = (view: View, name: string | RegExp) =>
  view.getByRole("button", { name });

const isDisabled = (el: Element) => el.hasAttribute("disabled");

const compareToggle = (view: View) => button(view, "Compare");

const jumpButtons = (view: View) => ({
  prev: button(view, /^Previous /),
  next: button(view, /^Next /),
});

const countOf = (view: { container: HTMLElement }) =>
  view.container.querySelector('[data-testid="change-count"]');

/** The stops source-diff mode steps over, as `stopsIn` selects them. */
const FILE_DIFF_SELECTOR = "[data-file-diff]";

/**
 * Place the stops and let the counter re-measure. happy-dom lays nothing out,
 * so every rect is zero until a test says otherwise. Both modes compare
 * resting scroll positions against the current one, which is 0 here: a stop is
 * behind the reader once it would come to rest at or above the page top. The
 * strip it rests in is 65px down — the 57px shell header plus 8px of breathing
 * room, with the toolbar itself measuring 0 (T-299).
 */
function stubTops(
  view: { container: HTMLElement },
  tops: number[],
  selector = ".spec-changed, .spec-ins-block",
): void {
  const els = [...view.container.querySelectorAll<HTMLElement>(selector)];
  els.forEach((el, i) => {
    el.getBoundingClientRect = () =>
      ({ top: tops[i] ?? 0, height: 20 }) as DOMRect;
  });
  fireEvent.scroll(window);
}

/**
 * `useMediaQuery` reads its snapshot during render and happy-dom fires no
 * change event for a resize, so a width has to be set before the mount.
 */
const setViewportWidth = (width: number) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width });

/** Renders at `width`, and puts happy-dom back at its 1024 afterwards. */
async function toolbarAt(width: number, search: string) {
  setViewportWidth(width);
  onTestFinished(() => setViewportWidth(1024));
  return toolbar(search);
}

/** The columns of the T-190 state matrix, as T-192 re-cut them. */
const STATES: [label: string, search: string, display: string][] = [
  ["R2 · modified file", "?v=2&file=design.md", "fold"],
  ["RN · new file", "?v=2&file=fresh.md", "fold"],
  ["RU · untouched file", "?v=2&file=stable.md", "fold"],
  ["C · source diff", "?v=2&compare=1", "wrap"],
];

/** The second row's controls, comparing, at 1024 and up. */
const ROW_B = (display: string) => [
  "rendered",
  "source",
  "version",
  "compare",
  "against",
  display,
  "prev",
  "count",
  "next",
];

const ROW_A = ["back", "title", "status", "comment-file", "finish"];

describe("the spec toolbar's controls (T-190, T-801)", () => {
  it.each(STATES)(
    "draws the same controls in every state that compares: %s",
    async (_label, search, display) => {
      // Every column of the matrix, including the two the old toolbar
      // unmounted controls for: switching file or entering compare mode.
      const view = await toolbar(search);
      expect(controls(view)).toEqual([...ROW_A, ...ROW_B(display)]);
    },
  );

  it("drops the baseline alone when comparing goes off (T-200)", async () => {
    // There is no baseline to disable a menu against, and a hollow box
    // mid-range reads worse than a shorter range. Everything else keeps its
    // place.
    const view = await toolbar("?v=2&file=design.md");
    fireEvent.click(compareToggle(view));
    await waitFor(() =>
      expect(controls(view)).toEqual([
        ...ROW_A,
        ...ROW_B("fold").filter((name) => name !== "against"),
      ]),
    );
    expect(view.router.state.location.search).toEqual({
      v: 2,
      file: "design.md",
    });
  });

  it("draws nothing that compares at v1, a later version or not (T-801)", async () => {
    // v1 has nothing before it, so Compare, the baseline, Fold, ↑↓ and the
    // counter could never become usable there. v1 is also an older version
    // here, and the status is the current one's.
    const older = await toolbar("?v=1&file=design.md");
    expect(controls(older)).toEqual([
      "back",
      "title",
      "comment-file",
      "finish",
      "rendered",
      "source",
      "version",
    ]);
    older.unmount();
    vi.restoreAllMocks();

    const only = await toolbar("?v=1&file=design.md", { current: 1 });
    expect(controls(only)).toEqual([
      "back",
      "title",
      "status",
      "comment-file",
      "finish",
      "rendered",
      "source",
      "version",
    ]);
  });

  it("keeps Wrap at v1, where the source view still has lines to wrap", async () => {
    const view = await toolbar("?v=1&file=design.md", { current: 1 });
    fireEvent.click(button(view, "Source"));
    await waitFor(() =>
      expect(button(view, "Source").getAttribute("aria-pressed")).toBe("true"),
    );
    expect(controls(view)).toContain("wrap");
    expect(controls(view)).not.toContain("compare");
    expect(controls(view)).not.toContain("prev");
  });

  it("presses the compare toggle in and out (T-200)", async () => {
    const view = await toolbar("?v=2&file=design.md");
    expect(compareToggle(view).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(compareToggle(view));
    await waitFor(() =>
      expect(compareToggle(view).getAttribute("aria-pressed")).toBe("false"),
    );
    fireEvent.click(compareToggle(view));
    await waitFor(() =>
      expect(compareToggle(view).getAttribute("aria-pressed")).toBe("true"),
    );
  });

  it("drops the draft count until there is a draft (T-200)", async () => {
    // T-190 reserved the box to hold the button still; the hollow it left on
    // every draftless page is what the card was opened about.
    const view = await toolbar("?v=2&file=design.md");
    const finish = button(view, /^Finish review/);
    expect(finish.textContent).toBe("Finish review");
    expect(finish.querySelector(".todou-spec-toolbar-staged")).toBeNull();
  });

  it("disables Finish review on an older version, and drops the status there", async () => {
    // The status is the current version's: beside an older one it would read
    // as that version's own. Comment file still works, on what is on screen.
    const view = await toolbar("?v=1&file=design.md");
    expect(isDisabled(button(view, /^Finish review/))).toBe(true);
    expect(view.queryByText("awaiting review")).toBeNull();
    expect(isDisabled(button(view, "Comment file"))).toBe(false);
  });

  it("names the version on its menu, and its push message only when it says more", async () => {
    // "v2" as v2's message read "v2 v2" beside the number it repeats.
    const plain = await toolbar("?v=2&file=design.md");
    expect(button(plain, /^Version/).textContent).toContain("v2");
    expect(
      within(plain.getByRole("toolbar", { name: "Spec" })).queryByText("v2", {
        exact: true,
        selector: "[data-slot=toolbar-item-text]",
      }),
    ).toBeNull();
    plain.unmount();
    vi.restoreAllMocks();

    const said = await toolbar("?v=2&file=design.md", {
      messages: { 2: "plan v1: nine steps" },
    });
    expect(
      within(said.getByRole("toolbar", { name: "Spec" })).getByText(
        "plan v1: nine steps",
      ),
    ).toBeTruthy();
  });

  it("offers no way back into comparing from the baseline menu", async () => {
    // The toggle is the only entry point, so the menu only answers "against
    // which version" (T-200).
    const view = await toolbar("?v=2&file=design.md");
    fireEvent.pointerDown(button(view, /^Against v1/), {
      button: 0,
      pointerType: "mouse",
    });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(screen.queryByText(/no baseline/i)).toBeNull();
    expect(screen.queryAllByRole("menuitemradio")).toHaveLength(0);
    // Every baseline has a URL of its own, so the entries are links.
    const entries = screen.getAllByRole("menuitem");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.getAttribute("href")).toBe(
      "/projects/demo/issues/1/spec?file=design.md&v=2",
    );
  });

  it("switches to the source while comparing by its own address", async () => {
    // A comparison is shareable, so the presentation it is drawn in is part
    // of its URL; the baseline comes along.
    const view = await toolbar("?v=2&file=design.md");
    expect(button(view, "Rendered").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button(view, "Source"));
    await waitFor(() =>
      expect(view.router.state.location.search).toEqual({
        file: "design.md",
        v: 2,
        compare: 1,
      }),
    );
    expect(button(view, "Source").getAttribute("aria-pressed")).toBe("true");
  });

  it("steps changes on a modified file, and stops when comparing goes off", async () => {
    const view = await toolbar("?v=2&file=design.md");
    expect(isDisabled(jumpButtons(view).next)).toBe(false);
    fireEvent.click(compareToggle(view));
    await waitFor(() => expect(isDisabled(jumpButtons(view).next)).toBe(true));
    expect(isDisabled(jumpButtons(view).prev)).toBe(true);
  });

  it("shows Fold on the rendered views and Wrap on the source ones", async () => {
    // The display slot used to hold a permanently disabled `wrap` on every
    // rendered view — a button that could never be pressed (T-222).
    const view = await toolbar("?v=2&file=design.md");
    const fold = button(view, "Fold");
    expect(isDisabled(fold)).toBe(false);
    expect(fold.getAttribute("aria-pressed")).toBe("true");
    expect(view.queryByRole("button", { name: "Wrap" })).toBeNull();
    view.unmount();
    vi.restoreAllMocks();

    const untouched = await toolbar("?v=2&file=stable.md");
    expect(isDisabled(button(untouched, "Fold"))).toBe(true);
    untouched.unmount();
    vi.restoreAllMocks();

    // A new file has nothing marked to fold around; the old "new in v2" pill
    // is gone, the rail's A says it (T-801).
    const fresh = await toolbar("?v=2&file=fresh.md");
    expect(fresh.queryByText("new in v2")).toBeNull();
    expect(isDisabled(button(fresh, "Fold"))).toBe(true);
    expect(fresh.queryByRole("button", { name: "Wrap" })).toBeNull();
    fresh.unmount();
    vi.restoreAllMocks();

    const source = await toolbar("?v=2&compare=1");
    expect(isDisabled(button(source, "Wrap"))).toBe(false);
    expect(source.queryByRole("button", { name: "Fold" })).toBeNull();
  });

  it("turns Fold off, remembers it, and refuses it with comparing off", async () => {
    const view = await toolbar("?v=2&file=design.md");
    fireEvent.click(button(view, "Fold"));
    await waitFor(() =>
      expect(button(view, "Fold").getAttribute("aria-pressed")).toBe("false"),
    );
    expect(localStorage.getItem("todou-spec-fold")).toBe("off");

    fireEvent.click(compareToggle(view));
    await waitFor(() => expect(isDisabled(button(view, "Fold"))).toBe(true));
  });

  it("opens with Fold off when storage says so", async () => {
    localStorage.setItem("todou-spec-fold", "off");
    const view = await toolbar("?v=2&file=design.md");
    expect(button(view, "Fold").getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps ↑↓ usable on a file that is new in this version", async () => {
    // The named bug: `new in v2` used to unmount the buttons outright, so
    // there was no way to step off a brand-new file.
    const view = await toolbar("?v=2&file=fresh.md");
    const { prev, next } = jumpButtons(view);
    expect(isDisabled(next)).toBe(false);
    expect(prev.getAttribute("aria-label")).toBe("Previous changed file");
    expect(next.getAttribute("aria-label")).toBe("Next changed file");
  });

  it("steps whole file diffs in source-diff mode", async () => {
    const view = await toolbar("?v=2&compare=1");
    const { prev, next } = jumpButtons(view);
    expect(isDisabled(next)).toBe(false);
    expect(prev.getAttribute("aria-label")).toBe("Previous file diff");
    expect(view.container.querySelectorAll("[data-file-diff]")).toHaveLength(2);
  });

  it("counts the change ↓ would step to (T-224)", async () => {
    const view = await toolbar("?v=2&file=design.md");
    await waitFor(() => expect(countOf(view)?.textContent).toBe("3/3"));

    // Every block below the pivot: ↓ lands on the first, so the reader is on
    // none of them yet.
    stubTops(view, [500, 700, 900]);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("0/3"));

    stubTops(view, [100, 500, 900]);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("1/3"));

    stubTops(view, [-100, 200, 900]);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("2/3"));
  });

  it("takes the total from the DOM, not from the changed ranges (T-224)", async () => {
    // T-223 turns a replaced image into a stop of its own, and any count
    // derived from the ranges would keep saying 3 while ↓ visits four.
    const view = await toolbar("?v=2&file=design.md");
    await waitFor(() => expect(countOf(view)?.textContent).toBe("3/3"));
    const extra = document.createElement("p");
    extra.className = "spec-ins-block";
    view.container
      .querySelector('[data-testid="annotated-markdown"]')
      ?.append(extra);
    stubTops(view, [100, 500, 900, 950]);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("1/4"));
  });

  it("counts a mark nested in another mark as one stop (T-223, T-224)", async () => {
    // A swapped image marks the <img> and the paragraph holding it both, and
    // ↑↓ have always stepped over blocks — the pair is one place to look. Left
    // in, it would stop the reader twice within one paragraph and inflate the
    // total against what the reader can see.
    const view = await toolbar("?v=2&file=design.md");
    await waitFor(() => expect(countOf(view)?.textContent).toBe("3/3"));
    const blocks = view.container.querySelectorAll("p.spec-changed");
    const host = blocks[blocks.length - 1];
    if (host === undefined) throw new Error("no changed block to nest inside");
    const nested = document.createElement("img");
    nested.className = "spec-ins-block";
    host.append(nested);
    stubTops(view, [100, 500, 900]);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("1/3"));
  });

  it("counts files where ↑↓ step over files (T-224)", async () => {
    const view = await toolbar("?v=2&file=stable.md");
    // stable.md is not one of the two changed files, so ↓ goes to the first.
    await waitFor(() => expect(countOf(view)?.textContent).toBe("0/2"));
  });

  it("counts whole file diffs, and steps over them by their tops (T-224)", async () => {
    const view = await toolbar("?v=2&compare=1");
    // Both rects are zero here, which reads as a reader who has passed both
    // diffs. Only the total says anything until the tops are placed (T-237).
    await waitFor(() => expect(countOf(view)?.textContent).toBe("2/2"));

    stubTops(view, [40, 500], FILE_DIFF_SELECTOR);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("1/2"));

    stubTops(view, [500, 900], FILE_DIFF_SELECTOR);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("0/2"));

    stubTops(view, [-100, -50], FILE_DIFF_SELECTOR);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("2/2"));
  });

  it("shows a dash where there is nothing to count (T-224)", async () => {
    const view = await toolbar("?v=2&file=design.md");
    fireEvent.click(compareToggle(view));
    await waitFor(() => expect(countOf(view)?.textContent).toBe("–"));
  });

  it("holds the change n lands on while the page goes on loading (T-527)", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const view = await toolbar("?v=2&file=design.md");
    stubTops(view, [500, 700, 900]);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("0/3"));
    const reveals: { el: Element; behavior?: ScrollBehavior }[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      arg?: boolean | ScrollIntoViewOptions,
    ) {
      reveals.push({
        el: this,
        behavior: typeof arg === "object" ? arg.behavior : undefined,
      });
    });
    const first = view.container.querySelector(".spec-changed");

    fireEvent.keyDown(document.body, { key: "n" });
    expect(reveals.map((r) => r.el)).toEqual([first]);
    resizePage();
    // Again, and as smoothly: an instant re-reveal would cut the glide short.
    expect(reveals.map((r) => r.el)).toEqual([first, first]);
    expect(reveals.at(-1)?.behavior).toBe("smooth");

    fireEvent.wheel(window);
    resizePage();
    expect(reveals).toHaveLength(2);
  });

  it("holds the first change of the file n crossed into (T-527)", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const view = await toolbar("?v=2&file=stable.md");
    const reveals: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      reveals.push(this);
    });
    fireEvent.keyDown(document.body, { key: "n" });
    await waitFor(() => expect(reveals).toHaveLength(1));
    expect(view.router.state.location.search).toMatchObject({
      file: "design.md",
    });
    const landed = reveals[0];
    expect(landed?.classList.contains("spec-changed")).toBe(true);
    resizePage();
    expect(reveals).toEqual([landed, landed]);
  });

  it("steps with n and p exactly as the arrows do (T-224)", async () => {
    // stable.md is outside the rail, so the step leaves the file and lands in
    // the URL — the one move a suite can compare without geometry.
    const byKey = await toolbar("?v=2&file=stable.md");
    fireEvent.keyDown(document.body, { key: "n" });
    await waitFor(() =>
      expect(byKey.router.state.location.search).toMatchObject({
        file: "design.md",
      }),
    );
    byKey.unmount();
    vi.restoreAllMocks();

    const byClick = await toolbar("?v=2&file=stable.md");
    fireEvent.click(jumpButtons(byClick).next);
    await waitFor(() =>
      expect(byClick.router.state.location.search).toMatchObject({
        file: "design.md",
      }),
    );
    byClick.unmount();
    vi.restoreAllMocks();

    const backwards = await toolbar("?v=2&file=stable.md");
    fireEvent.keyDown(document.body, { key: "p" });
    await waitFor(() =>
      expect(backwards.router.state.location.search).toMatchObject({
        file: "fresh.md",
      }),
    );
  });

  it("leaves n and p alone while the reader is typing (T-224)", async () => {
    const view = await toolbar("?v=2&file=stable.md");
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { key: "n" });
    await waitFor(() => expect(countOf(view)?.textContent).toBe("0/2"));
    expect(view.router.state.location.search).toMatchObject({
      file: "stable.md",
    });
    input.remove();
  });

  it("leaves n and p alone inside a dialog (T-224)", async () => {
    // Radix runs its own typeahead over the same letters, and the reader who
    // opened the dialog is not asking the page behind it to scroll.
    const view = await toolbar("?v=2&file=stable.md");
    fireEvent.click(button(view, /^Finish review/));
    const dialog = await screen.findByRole("dialog");
    const target = within(dialog).getAllByRole("button")[0];
    if (target === undefined) throw new Error("the dialog has no button");
    fireEvent.keyDown(target, { key: "n" });
    await waitFor(() => expect(countOf(view)?.textContent).toBe("0/2"));
    expect(view.router.state.location.search).toMatchObject({
      file: "stable.md",
    });
  });

  it("leaves n and p alone inside the version menu (T-224)", async () => {
    const view = await toolbar("?v=2&file=stable.md");
    fireEvent.pointerDown(button(view, /^Version/), {
      button: 0,
      pointerType: "mouse",
    });
    const menu = await screen.findByRole("menu");
    const item = within(menu).getAllByRole("menuitem")[0];
    if (item === undefined) throw new Error("the menu has no item");
    fireEvent.keyDown(item, { key: "n" });
    expect(view.router.state.location.search).toMatchObject({
      file: "stable.md",
    });
  });

  it("keeps n and p as disabled as the arrows are (T-224)", async () => {
    const off = await toolbar("?v=2&file=stable.md");
    fireEvent.click(compareToggle(off));
    await waitFor(() => expect(isDisabled(jumpButtons(off).next)).toBe(true));
    const before = off.router.state.location.search;
    fireEvent.keyDown(document.body, { key: "n" });
    await waitFor(() => expect(countOf(off)?.textContent).toBe("–"));
    expect(off.router.state.location.search).toEqual(before);
    off.unmount();
    vi.restoreAllMocks();

    // And where there are no arrows at all.
    const first = await toolbar("?v=1&file=design.md");
    const was = first.router.state.location.search;
    fireEvent.keyDown(document.body, { key: "n" });
    await waitFor(() => expect(countOf(first)).toBeNull());
    expect(first.router.state.location.search).toEqual(was);
  });

  it("says on the arrows which keys drive them (T-224)", async () => {
    const view = await toolbar("?v=2&file=design.md");
    const { prev, next } = jumpButtons(view);
    expect(prev.getAttribute("aria-keyshortcuts")).toBe("p");
    expect(next.getAttribute("aria-keyshortcuts")).toBe("n");
    // The name is the control's own, with no reason hung on it (T-801).
    expect(next.getAttribute("aria-label")).toBe("Next change");
    expect(prev.getAttribute("aria-label")).toBe("Previous change");
  });

  it("disables Comment file in source-diff mode instead of hiding it", async () => {
    const view = await toolbar("?v=2&compare=1");
    expect(isDisabled(button(view, "Comment file"))).toBe(true);
  });

  it("gives an old version no row of its own in the toolbar", async () => {
    // A toast says it instead, so the sticky toolbar is as tall as on the
    // current version.
    const old = await toolbar("?v=1&file=design.md");
    const bar = old.getByText(TITLE).closest(".sticky");
    expect(bar).toBeTruthy();
    expect(
      within(bar as HTMLElement).queryByRole("link", {
        name: /newer version/i,
      }),
    ).toBeNull();
  });
});

describe("walking the bottom of the page (T-801)", () => {
  /**
   * A page that cannot scroll at all, so every stop resting below its top is
   * one scrolling cannot reach: the case where ↓ used to stop counting.
   */
  async function shortSourceDiff() {
    const view = await toolbar("?v=2&compare=1");
    pageHeight(window.innerHeight);
    const selector = "[data-file-diff], [data-file-unchanged]";
    // The stack draws once the baseline it diffs against has landed.
    await waitFor(() =>
      expect(view.container.querySelectorAll(selector)).toHaveLength(3),
    );
    const frames = [...view.container.querySelectorAll<HTMLElement>(selector)];
    // design.md and fresh.md differ, stable.md is folded shut after them.
    const tops = [40, 500, 700];
    frames.forEach((el, i) => {
      el.getBoundingClientRect = () =>
        ({ top: tops[i] ?? 0, height: 20 }) as DOMRect;
    });
    fireEvent.scroll(window);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("1/2"));
    return view;
  }

  const located = (view: View) =>
    view.container.querySelector('nav[aria-label="Files"] [aria-current]');

  it("takes the diffs scrolling cannot reach one at a time, and back", async () => {
    const view = await shortSourceDiff();
    fireEvent.keyDown(document.body, { key: "n" });
    await waitFor(() => expect(countOf(view)?.textContent).toBe("2/2"));
    // Nothing further: the counter stays on the last.
    fireEvent.keyDown(document.body, { key: "n" });
    expect(countOf(view)?.textContent).toBe("2/2");
    fireEvent.click(jumpButtons(view).prev);
    await waitFor(() => expect(countOf(view)?.textContent).toBe("1/2"));
  });

  it("marks in the rail the file ↓ walked onto", async () => {
    const view = await shortSourceDiff();
    await waitFor(() =>
      expect(located(view)?.getAttribute("aria-current")).toBe("location"),
    );
    expect(located(view)?.textContent).toContain("design.md");
    fireEvent.keyDown(document.body, { key: "n" });
    await waitFor(() =>
      expect(located(view)?.textContent).toContain("fresh.md"),
    );
  });
});

describe("the rail and the Files sheet (T-801)", () => {
  it("lists every file in a rail of its own from lg up, the page's file current", async () => {
    const view = await toolbar("?v=2&file=design.md");
    expect(view.queryByRole("button", { name: "Files" })).toBeNull();
    const rail = view.getByRole("navigation", { name: "Files" });
    const rows = within(rail).getAllByRole("treeitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("design.md"),
      expect.stringContaining("fresh.md"),
      expect.stringContaining("stable.md"),
    ]);
    const current = within(rail).getByRole("treeitem", { current: "page" });
    expect(current.textContent).toContain("design.md");
  });

  it("lists the whole file set in source-diff mode below lg, carrying the baseline", async () => {
    const view = await toolbarAt(900, "?v=2&compare=1");
    // Below lg the rail is gone from the flow, and the sheet is where it went.
    expect(view.queryByRole("navigation", { name: "Files" })).toBeNull();
    fireEvent.click(button(view, "Files"));
    const sheet = await screen.findByRole("dialog", { name: "Files" });
    // design.md changed, fresh.md is new, stable.md did not move (T-203).
    const rows = within(sheet).getAllByRole("treeitem");
    expect(rows).toHaveLength(3);
    const fresh = within(sheet).getByRole("treeitem", { name: /fresh\.md/ });
    expect(fresh.getAttribute("href")).toBe(
      "/projects/demo/issues/1/spec?file=fresh.md&v=2&compare=1",
    );
  });

  it("closes the sheet on a plain click on a file, and keeps it for a modified one", async () => {
    const view = await toolbarAt(900, "?v=2&file=design.md");
    fireEvent.click(button(view, "Files"));
    let sheet = await screen.findByRole("dialog", { name: "Files" });
    // A modified click opens a tab behind the sheet; the reader is still
    // choosing.
    fireEvent.click(
      within(sheet).getByRole("treeitem", { name: /fresh\.md/ }),
      {
        ctrlKey: true,
      },
    );
    expect(screen.queryByRole("dialog", { name: "Files" })).not.toBeNull();
    sheet = screen.getByRole("dialog", { name: "Files" });
    fireEvent.click(within(sheet).getByRole("treeitem", { name: /fresh\.md/ }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Files" })).toBeNull(),
    );
    await waitFor(() =>
      expect(view.router.state.location.search).toMatchObject({
        file: "fresh.md",
      }),
    );
  });
});

describe("the toolbar's layouts (T-801, T-1101)", () => {
  it("keeps two rows from md up, Files leading the second below lg", async () => {
    const view = await toolbarAt(900, "?v=2&file=design.md");
    expect(controls(view)).toEqual([...ROW_A, "files", ...ROW_B("fold")]);
  });

  it("gives a phone the card and Finish review a row of their own (T-1101)", async () => {
    const view = await toolbarAt(390, "?v=2&file=design.md");
    // The header's nav carries the way back below sm, and the issue page
    // carries the status.
    expect(controls(view)).toEqual([
      "title",
      "finish",
      "files",
      "rendered",
      "source",
      "version",
      "compare",
      "against",
      "fold",
      "comment-file",
      "prev",
      "count",
      "next",
    ]);
    const bar = view.getByText(TITLE).closest<HTMLElement>(".sticky");
    if (bar === null) throw new Error("no sticky bar");
    // The commands are in the pinned bar and no longer beside the title,
    // which they left 32px of a phone's 390.
    const commands = within(bar).getByRole("toolbar", { name: "Spec" });
    expect(within(commands).queryByText(TITLE)).toBeNull();
    expect(
      within(commands).queryByRole("button", { name: /^Finish review/ }),
    ).toBeNull();
  });

  it("pins one row between a phone and md: the card, everything else, ↑↓, then Finish review", async () => {
    const view = await toolbarAt(700, "?v=2&file=design.md");
    expect(controls(view)).toEqual([
      "back",
      "title",
      "files",
      "rendered",
      "source",
      "version",
      "compare",
      "against",
      "fold",
      "comment-file",
      "prev",
      "count",
      "next",
      "finish",
    ]);
    // One bar, the whole of what is pinned: no rows that scroll away under
    // it, and no arrow to pin them back.
    const bar = view.getByRole("toolbar", { name: "Spec" });
    expect(bar.className).toMatch(/(^|\s)sticky\b/);
    expect(within(bar).getByText(TITLE)).toBeTruthy();
    expect(within(bar).getByRole("button", { name: /^Finish review/ })).toBe(
      button(view, /^Finish review/),
    );
    expect(
      view.queryByRole("button", { name: /toolbar controls$/ }),
    ).toBeNull();
  });

  it("paints the ground above the pinned bar in every layout, under the see-through header (T-904)", async () => {
    for (const width of [390, 700, 1024]) {
      const view = await toolbarAt(width, "?v=2&file=design.md");
      const bar = view.getByText(TITLE).closest<HTMLElement>(".sticky");
      if (bar === null) throw new Error("no sticky bar");
      expect(bar.className.split(/\s+/)).toEqual(
        expect.arrayContaining(STICKY_CAP.split(" ")),
      );
      view.unmount();
      vi.restoreAllMocks();
    }
  });

  it("draws Finish review as the one filled button in every layout", async () => {
    for (const width of [390, 700, 1024]) {
      const view = await toolbarAt(width, "?v=2&file=design.md");
      const bar = view.getByText(TITLE).closest<HTMLElement>(".sticky");
      if (bar === null) throw new Error("no sticky bar");
      // A badge in an intent keeps the default variant but draws a tint of
      // the status colour, not the primary's fill (T-910).
      const filled = [
        ...[...bar.querySelectorAll("*")].filter((el) => {
          const part = readPart(el, "button");
          return part?.variant === "default" && part.intent === undefined;
        }),
        ...[...bar.querySelectorAll("[data-slot=badge]")].filter((el) => {
          const part = partOf(el, "badge");
          return part.variant === "default" && part.intent === undefined;
        }),
      ];
      expect(filled).toEqual([button(view, /^Finish review/)]);
      view.unmount();
      vi.restoreAllMocks();
    }
  });
});

/** A declared length, in Tailwind's quarter-rem steps. */
function steps(value: string | undefined): number {
  if (value === undefined || value === "0") return 0;
  const match = /^calc\(var\(--spacing\) \* (-?[\d.]+)\)$/.exec(value);
  if (match === null) throw new Error(`no number of steps: ${value}`);
  return Number(match[1]);
}

/**
 * What an element declares for each horizontal edge, padding as written and
 * margin against it. happy-dom lays nothing out, so a suite cannot measure
 * where a box lands; what it can read is whether the two declarations cancel,
 * which is the whole of what "the ref does not move" comes to.
 */
function horizontalInset(el: Element): { left: number; right: number } {
  const drawn = look.on(el);
  return {
    left: steps(drawn["padding-left"]) + steps(drawn["margin-left"]),
    right: steps(drawn["padding-right"]) + steps(drawn["margin-right"]),
  };
}

const backOf = (view: View) => view.getByRole("link", { name: /^Back to/ });

/** The identity's own box, around the title and (where it trails) the ref. */
const identityOf = (view: View) => view.getByText(TITLE).parentElement;

describe("the way back and the identity beside it (T-407)", () => {
  it("goes to this spec's own issue, in one step", async () => {
    const view = await toolbar("?v=2&file=design.md");
    const back = backOf(view);
    // A real anchor with its destination resolved at render, so a reader who
    // arrived at this spec from a search hit or a review badge can preview,
    // middle-click and bookmark the way home before following it.
    expect(back.tagName).toBe("A");
    expect(back.getAttribute("href")).toBe("/projects/demo/issues/1");
    // Back and the card's own ref are the same destination here, so T-461
    // made them one control: the ref is the visible label, which is why the
    // accessible name has to carry it too (WCAG 2.5.3).
    expect(back.getAttribute("aria-label")).toBe("Back to T-1");
    expect(back.textContent).toBe("T-1");
    // No button box, unlike the issue page's copy: the requirement the merge
    // has to keep is that the ref stays at the pixel it would sit at without
    // it, and a `Button`'s padding would push it across the row. Padding
    // itself is allowed back as long as it moves nothing — the hover tint
    // T-470 asks for needs somewhere to sit — so what the case holds is the
    // net inset rather than the absence of a declaration.
    expect(back.dataset.slot).toBeUndefined();
    expect(horizontalInset(back)).toEqual({ left: 0, right: 0 });
    expect(steps(look.on(back)["padding-left"])).toBeGreaterThan(0);
  });

  it("says the number once, and in the control that goes there", async () => {
    const view = await toolbar("?v=2&file=design.md");
    const ref = await view.findByText("T-1");
    // Two spellings of the same card on one row is what T-407 traded away,
    // and the merge must not bring it back: the identity gives the number up
    // to the control rather than printing a second copy beside it.
    expect(view.getAllByText("T-1")).toHaveLength(1);
    expect(backOf(view).contains(ref)).toBe(true);
    expect(identityOf(view)?.textContent).toBe(TITLE);
  });

  it.each(["before", "after"] as const)(
    "places the ref per ref_placement_detail=%s",
    async (detail) => {
      const view = await toolbar("?v=2&file=design.md", { detail });
      const ref = await view.findByText("T-1");
      const title = view.getByText(TITLE);
      const [first, second] = detail === "before" ? [ref, title] : [title, ref];
      expect(
        first.compareDocumentPosition(second) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // Its own box outside the truncating span, so no title length can eat
      // it — the rule the full-size heading follows (T-153, T-157).
      expect(ref.className).toContain("shrink-0");
      expect(title.className).toContain("truncate");
      expect(title.contains(ref)).toBe(false);
      // Whichever side the ref takes, the title is never inside the way back
      // (T-461). This is the reason the merge is refused while the ref trails
      // the title: the two halves are not adjacent there, and one control
      // spanning them would take the whole title into its hit area.
      expect(title.closest("a")).toBeNull();
    },
  );

  it("hangs the merged arrow off the row, not the toolbar (T-470)", async () => {
    const view = await toolbarAt(1441, "?v=2&file=design.md");
    const back = backOf(view);
    const arrow = back.querySelector("svg")?.parentElement;
    expect(arrow?.className).toMatch(/(^|\s)absolute\b/);
    // The row the ref sits in, never the toolbar around it: that box is
    // `-mx-2` — eight pixels outside the text column, which is the whole of
    // why this gutter gap once measured 16px where the issue page's measured
    // 12px for the same offset.
    expect(arrow?.closest(".relative")).toBe(back.parentElement);
  });

  it.each([1441, 1024] as const)(
    "tints as one box covering both halves at %spx (T-484)",
    async (width) => {
      const view = await toolbarAt(width, "?v=2&file=design.md");
      const back = backOf(view);
      // Whatever takes another ground while the control is hovered counts,
      // what is in it included: that was the second box.
      const tinted = [back, ...back.querySelectorAll("*")].filter((node) => {
        const pointed = look.on(node, { state: ":hover", at: back });
        const itself = look.on(node, { state: ":hover" });
        return [pointed, itself].some(
          (drawn) =>
            drawn["background-color"] !== look.on(node)["background-color"],
        );
      });
      // One control, one highlight. A second box that lights up alongside
      // reads as two buttons that happen to sit near each other — and in
      // the gutter, where the column's edge runs between the arrow and the
      // ref, that is exactly what it looked like.
      expect(tinted).toHaveLength(1);
      expect(tinted[0]).toBe(back);
      // Which is only worth anything if the one box holds both halves.
      expect(back.querySelector("svg")).not.toBeNull();
      expect(back.textContent).toBe("T-1");
      // And, in the gutter, if it reaches them. The arrow is hung off the
      // row by `right-full mr-2` at `size-6`, so it stands that far left of
      // the box's content edge; the box's own padding has to cover at least
      // as much, or the single tint stops short of the arrow it is meant to
      // include. Both numbers are what the two declare, so moving either one
      // alone breaks the comparison.
      if (width >= 1441) {
        const arrow = back.querySelector("svg")?.parentElement;
        const drawn = look.on(arrow as Element);
        const reach = steps(drawn["margin-right"]) + steps(drawn.width);
        expect(reach).toBeGreaterThan(0);
        const padding = steps(look.on(back)["padding-left"]);
        expect(padding).toBeGreaterThanOrEqual(reach);
        expect(horizontalInset(back)).toEqual({ left: 0, right: 0 });
      }
    },
  );

  it("truncates the identity on a narrow screen instead of hiding it", async () => {
    const view = await toolbarAt(390, "?v=2&file=design.md");
    const className = identityOf(view)?.className ?? "";
    // Below lg this identity used to be `display:none`, and at 360px nothing
    // else on the row says which card the spec belongs to.
    expect(className.split(/\s+/)).not.toContain("hidden");
    expect(className).not.toMatch(/\blg:(inline-)?flex\b/);
    expect(className).toContain("truncate");
  });

  it("offers the same control on a card that has no spec", async () => {
    mockSpec();
    // A card with no spec answers 404, which `specQuery` turns into `null`.
    // Mocking the null directly would skip the translation the page's empty
    // state depends on.
    vi.spyOn(api, "getSpec").mockRejectedValue(
      new TodouError(404, "not_found", "no spec"),
    );
    const view = renderSpecView("");
    const title = await view.findByText(/no spec yet/i);
    const state = title.closest("[data-slot=empty-state]");
    expect(state?.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    // The one host that keeps its words (T-461): there is no title beside
    // this control to say where back goes, so a bare arrow under one sentence
    // would say nothing at all.
    const back = view.getByRole("link", { name: /^Back to [#T]/ });
    expect(back.closest("[data-slot=empty-state-action]")).not.toBeNull();
    expect(back.getAttribute("href")).toBe("/projects/demo/issues/1");
    expect(back.textContent).toMatch(/^Back to [#T]/);
  });
});
