import { registerDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  type InlineSource,
  useAttachmentViewer,
} from "@orz/ui-content/attachment";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import {
  type StagedFile,
  StagedFileTray,
} from "../src/components/issue/staged-files.tsx";
import { UnsavedChangesGuard } from "../src/components/shared/unsaved-guard.tsx";
import {
  attachmentParamOf,
  isViewerStep,
  parseViewerSearch,
} from "../src/lib/viewer-history.ts";
import { AppContent, testQueryClient } from "./render.tsx";

const uploader = {
  id: 1,
  login: "bot-one",
  display_name: "bot-one",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

function attachment(id: number, filename: string) {
  return {
    id,
    filename,
    content_type: "image/png",
    size: 12,
    url: `/api/projects/b/attachments/${id}/download/${filename}`,
    uploader,
    created_at: "2026-09-01T00:00:00Z",
    aliases: [],
  };
}

const PIC = attachment(4, "pic.png");
const SHOT = attachment(5, "Shot.png");
const PAGE = "/projects/b/issues/7";

const DIAGRAM: InlineSource = {
  kind: "inline",
  text: "plain words",
  lang: "text",
  title: "diagram",
};

function Openers() {
  const viewer = useAttachmentViewer();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          viewer?.show({
            kind: "file",
            key: PIC.id,
            name: PIC.filename,
            mime: PIC.content_type,
            size: PIC.size,
            url: PIC.url,
          })
        }
      >
        open pic
      </button>
      <button type="button" onClick={() => viewer?.open([DIAGRAM], 0)}>
        open diagram
      </button>
    </>
  );
}

function mount({
  at = PAGE,
  history = createMemoryHistory({ initialEntries: [at] }),
  page = <Openers />,
}: {
  at?: string;
  history?: RouterHistory;
  page?: ReactNode;
} = {}) {
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("b", 7).queryKey, [PIC, SHOT]);
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const issueRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug/issues/$number",
    validateSearch: parseViewerSearch,
    component: () => (
      <CardAttachmentViewer slug="b" issueNumber={7}>
        {page}
        <UnsavedChangesGuard />
      </CardAttachmentViewer>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([issueRoute]),
    history,
  });
  render(
    <AppContent>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppContent>,
  );
  return router;
}

type Mounted = ReturnType<typeof mount>;

const viewerOpen = () => screen.queryByRole("dialog") !== null;
const where = (router: Mounted) => ({
  index: router.history.location.state.__TSR_index,
  search: router.history.location.search,
});

async function click(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

afterEach(() => {
  cleanup();
});

describe("the attachment viewer in the history (T-807)", () => {
  it("opens on a new entry named after the file, which back closes and forward reopens", async () => {
    const router = mount();
    await click("open pic");

    await waitFor(() => expect(viewerOpen()).toBe(true));
    expect(where(router)).toEqual({ index: 1, search: "?attachment=pic.png" });

    act(() => router.history.back());
    await waitFor(() => expect(viewerOpen()).toBe(false));
    expect(where(router)).toEqual({ index: 0, search: "" });

    act(() => router.history.forward());
    await waitFor(() => expect(viewerOpen()).toBe(true));
    expect(where(router).search).toBe("?attachment=pic.png");
  });

  it("leaves the page where the reader had scrolled it, opening and stepping back", async () => {
    const router = mount();
    await screen.findByRole("button", { name: "open pic" });
    window.scrollTo(0, 400);
    try {
      await click("open pic");
      await waitFor(() => expect(viewerOpen()).toBe(true));
      await waitFor(() => expect(router.state.status).toBe("idle"));
      expect(window.scrollY).toBe(400);

      act(() => router.history.back());
      await waitFor(() => expect(viewerOpen()).toBe(false));
      await waitFor(() => expect(router.state.status).toBe("idle"));
      expect(window.scrollY).toBe(400);
    } finally {
      window.scrollTo(0, 0);
    }
  });

  it("pages in place, renaming the entry rather than adding one", async () => {
    const router = mount();
    await click("open pic");
    await click("Next attachment");

    await waitFor(() =>
      expect(where(router)).toEqual({
        index: 1,
        search: "?attachment=Shot.png",
      }),
    );
    expect(viewerOpen()).toBe(true);
  });

  it("closes by stepping back over its own entry", async () => {
    const router = mount();
    await click("open pic");
    await waitFor(() => expect(where(router).index).toBe(1));

    await click("Close");

    await waitFor(() => expect(viewerOpen()).toBe(false));
    expect(where(router)).toEqual({ index: 0, search: "" });
    expect(router.history.canGoBack()).toBe(false);
  });

  it("steps back once for a second close that arrives before the page has redrawn", async () => {
    // The memory history steps back at once; the second close lands after the
    // step and before the render that would take the viewer away.
    const history = createMemoryHistory({
      initialEntries: ["/elsewhere", PAGE],
    });
    const router = mount({ history });
    await click("open pic");
    await waitFor(() => expect(where(router).index).toBe(2));

    const close = await screen.findByRole("button", { name: "Close" });
    act(() => {
      fireEvent.click(close);
      fireEvent.click(close);
    });

    await waitFor(() => expect(viewerOpen()).toBe(false));
    expect(where(router).index).toBe(1);
    expect(router.history.location.pathname).toBe(PAGE);
  });

  it("opens from an address naming the file, in any case, and closes in place", async () => {
    const router = mount({ at: `${PAGE}?attachment=PIC.PNG` });

    await waitFor(() => expect(viewerOpen()).toBe(true));
    expect(screen.getByRole("dialog").textContent).toContain("pic.png");

    await click("Close");
    await waitFor(() => expect(viewerOpen()).toBe(false));
    expect(where(router)).toEqual({ index: 0, search: "" });
    expect(router.history.location.pathname).toBe(PAGE);
  });

  it("leaves a name that matches no file on the card closed", async () => {
    mount({ at: `${PAGE}?attachment=gone.png` });
    await screen.findByRole("button", { name: "open pic" });
    expect(viewerOpen()).toBe(false);
  });

  it("holds an editor's unsent file the same way, under the page's own viewer", async () => {
    const shot: StagedFile = {
      key: "1-abcd",
      file: new File(["png"], "shot.png", { type: "image/png" }),
      token: "staged:1-abcd",
      previewUrl: "blob:shot",
      tabUrl: null,
    };
    const router = mount({
      page: <StagedFileTray staged={[shot]} onRemove={() => undefined} />,
    });
    await click("view shot.png");

    await waitFor(() => expect(viewerOpen()).toBe(true));
    expect(where(router)).toEqual({ index: 1, search: "" });

    act(() => router.history.back());
    await waitFor(() => expect(viewerOpen()).toBe(false));
    expect(where(router).index).toBe(0);
  });

  it("gives what the address cannot name an entry of its own, without naming it", async () => {
    const router = mount();
    await click("open diagram");

    await waitFor(() => expect(viewerOpen()).toBe(true));
    expect(where(router)).toEqual({ index: 1, search: "" });

    act(() => router.history.back());
    await waitFor(() => expect(viewerOpen()).toBe(false));
    act(() => router.history.forward());
    await waitFor(() => expect(viewerOpen()).toBe(true));
  });
});

describe("the viewer on the browser's own history (T-807)", () => {
  // Where the browser steps back only when its `popstate` arrives, and where
  // `window.history.state` is the entry the guard reads.
  let history: RouterHistory | undefined;
  function mountOnBrowserHistory(entries: string[]) {
    window.history.replaceState(null, "", entries[0]);
    for (const entry of entries.slice(1)) {
      window.history.pushState(null, "", entry);
    }
    history = createBrowserHistory();
    return mount({ history });
  }
  afterEach(() => {
    history?.destroy();
    history = undefined;
    window.history.replaceState(null, "", "/");
  });

  it("does not ask to leave unsaved work, stepping back or forward across it", async () => {
    const router = mountOnBrowserHistory([PAGE]);
    const unregister = registerDirtySource(() => true);
    try {
      await click("open diagram");
      await waitFor(() => expect(viewerOpen()).toBe(true));

      act(() => window.history.back());
      await waitFor(() => expect(viewerOpen()).toBe(false));
      act(() => window.history.forward());
      await waitFor(() => expect(viewerOpen()).toBe(true));

      expect(screen.queryByText("Leave with unsaved changes?")).toBeNull();
      expect(router.history.location.pathname).toBe(PAGE);
    } finally {
      unregister();
    }
  });

  it("steps back once for a second close that arrives before the browser has stepped", async () => {
    const router = mountOnBrowserHistory(["/elsewhere", PAGE]);
    await click("open pic");
    await waitFor(() => expect(viewerOpen()).toBe(true));
    // happy-dom steps back inside the call; a browser queues the step and
    // fires `popstate` in a later task, which is the gap a second close
    // (two quick Escapes) falls into.
    const step = window.history.back.bind(window.history);
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => void setTimeout(step, 0));
    try {
      const close = screen.getByRole("button", { name: "Close" });
      fireEvent.click(close);
      fireEvent.click(close);

      await waitFor(() => expect(viewerOpen()).toBe(false));
      // Long enough for a second step back to have landed too.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(back).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe(PAGE);
      expect(router.history.location.pathname).toBe(PAGE);
    } finally {
      back.mockRestore();
    }
  });
});

describe("telling a viewer's step from leaving", () => {
  const page = (search: Record<string, unknown>, state: unknown = {}) => ({
    pathname: PAGE,
    search,
    state,
  });
  const marked = (id: string) => ({ todouViewer: { id, stacked: true } });

  it("counts opening, paging and closing a viewer", () => {
    expect(isViewerStep(page({}), page({ attachment: "pic.png" }))).toBe(true);
    expect(isViewerStep(page({}, marked("a")), page({}, marked("b")))).toBe(
      true,
    );
    expect(isViewerStep(page({}, marked("a")), page({}))).toBe(true);
  });

  it("does not count another page, another search, or a step it took no part in", () => {
    expect(
      isViewerStep(page({}), {
        pathname: "/projects/b/issues/8",
        search: { attachment: "pic.png" },
        state: {},
      }),
    ).toBe(false);
    expect(
      isViewerStep(page({ v: 1 }), page({ v: 2, attachment: "pic.png" })),
    ).toBe(false);
    expect(isViewerStep(page({}), page({}))).toBe(false);
  });

  it("reads the parameter the router hands back", () => {
    expect(attachmentParamOf("pic.png")).toBe("pic.png");
    expect(attachmentParamOf(123)).toBe("123");
    expect(attachmentParamOf("")).toBeUndefined();
    expect(attachmentParamOf({ a: 1 })).toBeUndefined();
  });
});
