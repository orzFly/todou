import { act, fireEvent, waitFor } from "@testing-library/react";
import type { TimelineComment, TimelinePage } from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline/timeline.tsx";
import { FakeResizeObserver, resizePage } from "./fake-resize-observer.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { stubTimelineEnd } from "./timeline-end.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["@orz/ui/css/button.css"] });

// Every report the timeline makes, without the once-per-mount guard, so a
// second one would show (T-962).
const { reportSettled } = vi.hoisted(() => ({ reportSettled: vi.fn() }));
vi.mock("../src/lib/card-transition.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/card-transition.ts")>();
  return {
    ...actual,
    reportSettled,
    useReportSettled: (kind: "card" | "collection") => () =>
      reportSettled(kind),
  };
});

/**
 * Every landing on the end of the timeline stays there while the card goes on
 * loading (T-527): opening the card, following a new item, and New messages.
 * happy-dom lays nothing out, so what is observable is that a resize of the
 * page asks for the end again; how far the page would have drifted without it
 * is measured in a browser.
 */

const author = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const comment = (id: number): TimelineComment => ({
  type: "comment",
  id,
  author,
  body: `body ${id}`,
  component: null,
  created_at: "2026-09-08T10:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
});

const HEIGHT = 10_000;
const VIEWPORT = 800;
/** The composer, between the end of the timeline and the end of the page. */
const BELOW = 120;

/**
 * The card's timeline, with a page geometry to scroll in. `bottoms` counts the
 * scrolls to the end of the document; `readerAt` is the reader's own scroll,
 * gesture first, the way a browser delivers it.
 */
async function open({
  hash = "",
  height = HEIGHT,
  viewport = VIEWPORT,
}: {
  hash?: string;
  height?: number;
  viewport?: number;
} = {}) {
  const items = [comment(101), comment(102), comment(103)];
  vi.stubGlobal("fetch", (async (input: unknown) => {
    const url = String(input);
    const page: TimelinePage = {
      items: [...items],
      prev_cursor: null,
      next_cursor: "c1",
      total_count: items.length,
    };
    const reply = url.includes("/timeline")
      ? page
      : url.includes("/references/config")
        ? { format: { prefix: "T", history: [] }, autolinks: [] }
        : url.includes("/reference-directory")
          ? { entries: [], contested: [], slug_entries: [] }
          : [];
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const state = { y: 0, pushed: 0 };
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(viewport);
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => state.y);
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(
    height,
  );
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    viewport,
  );
  stubTimelineEnd(() => height - BELOW - state.y + state.pushed);
  let bottoms = 0;
  vi.spyOn(window, "scrollTo").mockImplementation((...args: unknown[]) => {
    // The largest offset there is, never `scrollHeight` itself: iOS takes
    // the overshoot literally for a frame and shows a blank screen (T-585).
    if (args[1] === height - viewport) {
      bottoms += 1;
      state.y = height - viewport;
    }
  });
  const reveals: string[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    reveals.push(this.id);
  });
  const client = testQueryClient();
  // The page's half of a submission, which `useCommentComposer` owns there.
  const composer: { submit?: (withComment: boolean) => void } = {};
  function Page() {
    const [own, setOwn] = useState<{
      pending: Array<{ key: number; comment: TimelineComment }>;
      sent: number;
    }>({ pending: [], sent: 0 });
    composer.submit = (withComment) =>
      setOwn((prev) => ({
        pending: withComment
          ? [
              ...prev.pending,
              {
                key: prev.sent,
                comment: {
                  ...comment(-1 - prev.sent),
                  body: `mine ${prev.sent}`,
                },
              },
            ]
          : prev.pending,
        sent: prev.sent + 1,
      }));
    return (
      <Timeline
        slug="p"
        issueNumber={7}
        pendingComments={own.pending}
        sent={own.sent}
        viewer={{ id: 1, role: "writer" }}
      />
    );
  }
  const view = renderWithProviders(<Page />, client, {
    initialEntry: `/${hash}`,
  });
  await view.findByText("body 103");
  const arrive = async (id: number) => {
    items.push(comment(id));
    await act(() =>
      client.refetchQueries({ queryKey: ["timeline", "p", 7, "tail"] }),
    );
    await view.findByText(`body ${id}`);
  };
  return {
    view,
    arrive,
    /**
     * A press of Send in the composer, typed first. `withComment` false is
     * the slash-command path, which shows nothing until the server answers.
     */
    submit: async (withComment: boolean) => {
      fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
      await act(async () => composer.submit?.(withComment));
    },
    reveals,
    bottoms: () => bottoms,
    /** What arrives next is this high. */
    pushesEnd: (by: number) => {
      state.pushed = by;
    },
    /** Where a reveal put the viewport, which is no gesture of the reader's. */
    revealedAt: (y: number) => {
      state.y = y;
      fireEvent.scroll(window);
    },
    readerAt: (y: number) => {
      fireEvent.wheel(window);
      state.y = y;
      fireEvent.scroll(window);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeResizeObserver.instances = [];
});

describe("landings on the end of the timeline (T-527)", () => {
  it("tells a transition opening the card once it has landed (T-962)", async () => {
    reportSettled.mockClear();
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    expect(reportSettled.mock.calls).toEqual([["card"]]);
    // Holding the end as the page grows is not a second landing.
    resizePage();
    await page.arrive(104);
    expect(reportSettled.mock.calls).toEqual([["card"]]);
  });

  it("opening the card lands on the end again each time the page grows", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    resizePage();
    resizePage();
    expect(page.bottoms()).toBe(3);
  });

  it.each([
    ["wheel", () => fireEvent.wheel(window)],
    ["touchstart", () => fireEvent.touchStart(window)],
    ["pointerdown", () => fireEvent.pointerDown(window)],
    ["keydown", () => fireEvent.keyDown(window, { key: "ArrowUp" })],
  ])("hands the viewport back at the first %s", async (_, input) => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    input();
    resizePage();
    expect(page.bottoms()).toBe(1);
  });

  it("a reader who scrolled up is not pulled back as the page grows", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(2_000);
    resizePage();
    await page.arrive(104);
    resizePage();
    expect(page.bottoms()).toBe(1);
    expect(
      page.view.getByRole("button", { name: "New messages" }),
    ).toBeTruthy();
  });

  it("following a new item at the end holds the end too", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    // Still at the end, but no longer under the opening's hold.
    page.readerAt(HEIGHT - VIEWPORT);
    await page.arrive(104);
    await waitFor(() => expect(page.bottoms()).toBe(2));
    resizePage();
    expect(page.bottoms()).toBe(3);
  });

  it("New messages holds the end it jumps to", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(0);
    await page.arrive(104);
    const button = page.view.getByRole("button", { name: "New messages" });
    // Its shadow is that of what floats over the page, not of a button.
    expect(look.on(button)).toMatchObject(look.words("shadow-overlay"));
    expect(look.on(button, { state: ":hover:active" })).toMatchObject(
      look.words("active:shadow-pressed", {}, ":active"),
    );
    fireEvent.pointerDown(button);
    fireEvent.click(button);
    expect(page.bottoms()).toBe(2);
    resizePage();
    expect(page.bottoms()).toBe(3);
  });

  it("lets go when the timeline unmounts", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.view.unmount();
    resizePage();
    expect(page.bottoms()).toBe(1);
  });

  it("a held #comment- landing is not traded for the end when an item arrives", async () => {
    const page = await open({ hash: "#comment-102" });
    await waitFor(() => expect(page.reveals).toContain("comment-102"));
    // The anchor sits where the end of the timeline is on screen, behind the
    // composer, so following on position alone would take the reader away.
    page.revealedAt(HEIGHT - VIEWPORT - 100);
    await page.arrive(104);
    resizePage();
    expect(page.bottoms()).toBe(0);
    expect(page.reveals.at(-1)).toBe("comment-102");
  });
});

describe("following asks whether the end of the timeline is on screen (T-917)", () => {
  it("a reader at the top of a card under two screens is not pulled to the end", async () => {
    // The card T-917 was measured on: 1469 tall in a 961 window.
    const page = await open({ height: 1_469, viewport: 961 });
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(0);
    await page.arrive(104);
    resizePage();
    expect(page.bottoms()).toBe(1);
    expect(
      page.view.getByRole("button", { name: "New messages" }),
    ).toBeTruthy();
  });

  it("a reader within a screen of the end, the end still below the window, stays put", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(HEIGHT - VIEWPORT - 300);
    await page.arrive(104);
    expect(page.bottoms()).toBe(1);
    expect(
      page.view.getByRole("button", { name: "New messages" }),
    ).toBeTruthy();
  });

  it("the end hidden behind the composer counts as at the end", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(HEIGHT - VIEWPORT - 100);
    await page.arrive(104);
    await waitFor(() => expect(page.bottoms()).toBe(2));
    expect(
      page.view.queryByRole("button", { name: "New messages" }),
    ).toBeNull();
  });

  it("New messages stays until the end of the timeline comes on screen", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(0);
    await page.arrive(104);
    const pill = () =>
      page.view.queryByRole("button", { name: "New messages" });
    expect(pill()).toBeTruthy();
    page.readerAt(HEIGHT - VIEWPORT - 300);
    expect(pill()).toBeTruthy();
    page.readerAt(HEIGHT - VIEWPORT);
    await waitFor(() => expect(pill()).toBeNull());
  });
});

describe("what the reader sends lands at the end, wherever they were (T-917)", () => {
  it("a comment of their own", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(0);
    await page.submit(true);
    await page.view.findByText("mine 0");
    await waitFor(() => expect(page.bottoms()).toBe(2));
    expect(
      page.view.queryByRole("button", { name: "New messages" }),
    ).toBeNull();
    // Held like every landing on the end, while the page goes on growing.
    resizePage();
    expect(page.bottoms()).toBe(3);
  });

  it("a slash-command submission, and what the server sends back follows", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(0);
    await page.submit(false);
    await waitFor(() => expect(page.bottoms()).toBe(2));
    await page.arrive(104);
    await waitFor(() => expect(page.bottoms()).toBe(3));
    expect(
      page.view.queryByRole("button", { name: "New messages" }),
    ).toBeNull();
  });
});

describe("nothing takes the page from under words that are selected (T-1309)", () => {
  const select = (node: Node) =>
    getSelection()?.selectAllChildren(node as Element);
  const pill = (page: Awaited<ReturnType<typeof open>>) =>
    page.view.queryByRole("button", { name: "New messages" });
  afterEach(() => getSelection()?.removeAllRanges());

  it("tells of a new item instead of going down to it", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(HEIGHT - VIEWPORT - 100);
    select(page.view.getByText("body 103"));
    await page.arrive(104);
    resizePage();
    expect(page.bottoms()).toBe(1);
    expect(pill(page)).toBeTruthy();
  });

  it("follows again once they are let go of", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(HEIGHT - VIEWPORT - 100);
    select(page.view.getByText("body 103"));
    await page.arrive(104);
    getSelection()?.removeAllRanges();
    await page.arrive(105);
    await waitFor(() => expect(page.bottoms()).toBe(2));
  });

  it("leaves a reader whom the new item put off the end where they are", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(HEIGHT - VIEWPORT);
    select(page.view.getByText("body 103"));
    page.pushesEnd(VIEWPORT);
    await page.arrive(104);
    getSelection()?.removeAllRanges();
    await page.arrive(105);
    expect(page.bottoms()).toBe(1);
  });

  it("says nothing on a card that is all on the screen", async () => {
    const page = await open({ height: 700 });
    select(page.view.getByText("body 103"));
    await page.arrive(104);
    expect(pill(page)).toBeNull();
  });

  it("follows for one who selects in what they write", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(HEIGHT - VIEWPORT);
    const editor = document.body.appendChild(document.createElement("div"));
    editor.setAttribute("contenteditable", "true");
    editor.textContent = "a draft";
    select(editor);
    await page.arrive(104);
    editor.remove();
    await waitFor(() => expect(page.bottoms()).toBe(2));
  });

  it("goes down to what the reader sends all the same", async () => {
    const page = await open();
    await waitFor(() => expect(page.bottoms()).toBe(1));
    page.readerAt(0);
    select(page.view.getByText("body 103"));
    await page.submit(true);
    await page.view.findByText("mine 0");
    await waitFor(() => expect(page.bottoms()).toBe(2));
    expect(pill(page)).toBeNull();
  });
});
