import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import {
  can,
  MEMBER_ROLES,
  type MemberRole,
  type SpecCommentItem,
  type SpecFiles,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, projectQuery } from "../src/api/queries.ts";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { SpecViewPage } from "../src/pages/spec-view.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * What the spec page lets each role write (T-1092): a review where the
 * server's own table grants one, and the document with what others said of it
 * to everybody.
 */

/** What pierre is told of the lines a reader may drag across. */
const drawn = vi.hoisted(
  () =>
    [] as {
      enableLineSelection?: boolean;
      onLineSelectionEnd?: (range: unknown) => void;
    }[],
);
vi.mock("@pierre/diffs/react", () => {
  const View = ({ options }: { options: (typeof drawn)[number] }) => {
    drawn.push(options);
    return <div data-testid="source" />;
  };
  return { FileDiff: View, File: View, CodeView: () => null };
});

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const bot = {
  id: 9,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};
const BODIES: Record<number, string> = {
  1: "line one\n\nline two\n",
  2: "line one\n\nline two, rewritten\n",
};
const anchorAt = (line: number | null) => ({
  path: "design.md",
  version: 2,
  line_start: line,
  line_end: line,
  col_start: null,
  col_end: null,
});
const said = (id: number, line: number | null, body: string) =>
  ({
    comment_id: id,
    author: bot,
    created_at: "2026-01-03T00:00:00Z",
    body,
    anchor: { ...anchorAt(line), quote: line === null ? "" : "line one" },
    resolved: null,
    outdated: false,
    current_line_start: line,
    current_line_end: line,
  }) as SpecCommentItem;

const DRAFTS_KEY = "todou-spec-review:demo:1";
const DRAFTS = JSON.stringify([
  { id: "a", anchor: anchorAt(null), quote: "", body: "my file remark" },
  { id: "b", anchor: anchorAt(1), quote: "line one", body: "my line remark" },
]);

const project = (role: MemberRole) => ({
  id: 1,
  slug: "demo",
  name: "Demo",
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: role,
});

async function open(role: MemberRole, search: string, width = 1280) {
  happyDom.happyDOM.setViewport({ width });
  drawn.length = 0;
  localStorage.setItem(DRAFTS_KEY, DRAFTS);
  // The page reads its drafts once and keeps them.
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  vi.spyOn(api, "getSpec").mockResolvedValue({
    current_version: 2,
    current_version_cursor: "c2",
    review_status: "unreviewed",
    unresolved_comments: 2,
    unresolved_carried_comments: 0,
    files: [{ path: "design.md", size: 10 }],
    versions: [1, 2].map((number) => ({
      number,
      author: bot,
      message: `v${number}`,
      created_at: `2026-01-0${number}T00:00:00Z`,
    })),
  });
  vi.spyOn(api, "getSpecFiles").mockImplementation(
    (_slug, _number, version = 2): Promise<SpecFiles> => {
      const body = BODIES[version] ?? "";
      return Promise.resolve({
        version,
        files: [{ path: "design.md", body, size: body.length }],
      });
    },
  );
  vi.spyOn(api, "getSpecComments").mockResolvedValue({
    current_version: 2,
    items: [
      said(31, null, "their file remark"),
      said(32, 1, "their line remark"),
    ],
  });
  const client = testQueryClient();
  client.setQueryData(projectQuery("demo").queryKey, project(role));
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([
          createRoute({
            getParentRoute: () => projectRoute,
            path: "issues/$number",
          }),
          createRoute({
            getParentRoute: () => projectRoute,
            path: "issues/$number/spec",
            component: SpecViewPage,
            validateSearch: parseSpecSearch,
          }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/projects/demo/issues/1/spec${search}`],
    }),
    defaultPendingMs: 0,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "Rendered" });
  const become = (next: MemberRole) =>
    act(async () => {
      client.setQueryData(projectQuery("demo").queryKey, project(next));
      // react-query tells its observers a task later.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { ...view, become };
}

const button = (name: string | RegExp) =>
  screen.queryByRole("button", { name });
const hint = () =>
  screen.queryByText(/^Drag across line numbers to comment on a range/);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("the spec page, by what the reader is (T-1092)", () => {
  it.each(
    MEMBER_ROLES.flatMap((role) => [
      [role, 1280] as const,
      [role, 390] as const,
    ]),
  )(
    "offers a %s a review where the table does, at %ipx",
    async (role, width) => {
      const view = await open(role, "?v=2", width);
      const review = can(role, "spec.review");
      // Everybody reads what others said, on the file and on its lines.
      await view.findByText("their file remark");
      // The reader's own draft hangs on the same block as the other's comment.
      await view.findByRole("button", {
        name: `${review ? "2 comments" : "1 comment"} on this block`,
      });

      expect(button(/^Finish review/) !== null).toBe(review);
      expect(button("Finish review (2 drafts)") !== null).toBe(review);
      expect(button("Comment file") !== null).toBe(review);
      expect(screen.queryByText("my file remark") !== null).toBe(review);
      expect(button("Discard") !== null).toBe(review);
      // Kept, whoever is looking.
      expect(localStorage.getItem(DRAFTS_KEY)).toBe(DRAFTS);
    },
  );

  it.each(
    MEMBER_ROLES.flatMap((role) => [
      // One version's source, and two compared.
      [role, "?v=1"] as const,
      [role, "?v=2&compare=1&view=source"] as const,
    ]),
  )(
    "lets a %s drag across lines where the table does (%s)",
    async (role, search) => {
      const view = await open(role, search);
      // With nothing to compare, the view is the page's own and not an address.
      if (search.startsWith("?v=1")) {
        act(() => view.getByRole("button", { name: "Source" }).click());
      }
      await waitFor(() => expect(drawn.length).toBeGreaterThan(0));
      const review = can(role, "spec.review");
      expect(hint() !== null).toBe(review);
      const last = drawn.at(-1);
      expect(last?.enableLineSelection).toBe(review);
      expect(last?.onLineSelectionEnd !== undefined).toBe(review);
    },
  );

  it("follows a change of role, the drafts still there when it comes back", async () => {
    const view = await open("writer", "?v=2");
    await view.findByText("my file remark");
    await view.become("reporter");
    expect(button(/^Finish review/)).toBeNull();
    expect(screen.queryByText("my file remark")).toBeNull();
    expect(screen.getByText("their file remark")).toBeTruthy();
    await view.become("writer");
    expect(button("Finish review (2 drafts)")).not.toBeNull();
    expect(screen.getByText("my file remark")).toBeTruthy();
  });

  it("puts away an open review and an open comment with the role", async () => {
    const view = await open("writer", "?v=2");
    await view.findByText("my file remark");
    act(() => button("Comment file")?.click());
    await screen.findByRole("textbox");
    await view.become("reader");
    expect(screen.queryByRole("textbox")).toBeNull();
    await view.become("writer");
    await screen.findByRole("textbox");

    act(() => button(/^Finish review/)?.click());
    await screen.findByRole("dialog");
    await view.become("reader");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
