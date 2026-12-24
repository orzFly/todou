import { formatTimestamp } from "@orz/ui/components/timestamp";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { SpecCommentItem, TimelineComment } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { CommentHoverCard } from "../src/components/shared/comment-hover-card.tsx";
import { SpecAnnotationHoverCard } from "../src/components/shared/spec-annotation-hover-card.tsx";
import {
  CommentItem,
  type Viewer,
} from "../src/components/timeline/comment-item.tsx";
import {
  expectHeaderMeta,
  expectSplitHeader,
  headerRowOf,
  metaLinks,
} from "./header-meta.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

/**
 * The `#comment-N` and creation time every comment's own header carries
 * (T-435), on the entry points that mount a header directly. The spec
 * document's four are in comment-header-meta-spec.test.tsx, and the
 * optimistic states in comment-header-meta-optimistic.test.tsx.
 *
 * `CREATED` and `EDITED` differ on purpose: a header reading `edited_at`
 * would still show a plausible date, and only two distinct dates can tell
 * the two apart.
 */
const CREATED = "2026-08-12T00:00:00Z";
const EDITED = "2026-09-01T07:30:00Z";

const author = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const commentOf = (
  id: number,
  extra: Partial<TimelineComment> = {},
): TimelineComment => ({
  type: "comment",
  id,
  author,
  body: "the comment body",
  created_at: CREATED,
  component: null,
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
  ...extra,
});

const annotationOf = (commentId: number): SpecCommentItem => ({
  comment_id: commentId,
  author,
  created_at: CREATED,
  body: "why not a column?",
  hidden_at: null,
  anchor: {
    path: "design.md",
    version: 2,
    line_start: 42,
    line_end: 48,
    col_start: null,
    col_end: null,
    quote: "one read-time count",
  },
  resolved: null,
  outdated: false,
  current_line_start: 42,
  current_line_end: 48,
});

describe("a timeline comment's own header (T-435)", () => {
  it("shows the short id and then the creation time", async () => {
    const view = renderWithProviders(
      <CommentItem slug="p" issueNumber={7} comment={commentOf(12)} />,
    );
    await waitFor(() => {
      expect(
        view.container.querySelectorAll(
          "a[href='/projects/p/issues/7#comment-12']",
        ),
      ).toHaveLength(1);
    });
    expectHeaderMeta(
      view.container,
      "/projects/p/issues/7#comment-12",
      12,
      CREATED,
    );
  });

  it("reads the creation time, never the edit time", async () => {
    const view = renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={commentOf(12, { edited_at: EDITED })}
      />,
    );
    const { stamp } = await waitFor(() => {
      const found = metaLinks(
        view.container,
        "/projects/p/issues/7#comment-12",
      );
      expect(found.stamp).toBeDefined();
      return found;
    });
    expect(stamp?.textContent).toBe(formatTimestamp(CREATED));
    expect(stamp?.textContent).not.toBe(formatTimestamp(EDITED));
    expect(stamp?.getAttribute("datetime")).toBe(
      new Date(CREATED).toISOString(),
    );
    // The edited marker keeps its own place beside the meta.
    expect(view.container.textContent).toContain("edited");
  });

  it.each([
    ["a reader who may not edit", null, false],
    ["the author", { id: 1, isAdmin: false, role: "writer" }, true],
    ["a project admin", { id: 99, isAdmin: true, role: "admin" }, true],
  ] as const)("shows the id and time to %s", async (_who, viewer, mayEdit) => {
    const view = renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={commentOf(12)}
        viewer={viewer as Viewer | null}
      />,
    );
    await waitFor(() => {
      expect(
        view.container.querySelectorAll(
          "a[href='/projects/p/issues/7#comment-12']",
        ),
      ).toHaveLength(1);
    });
    expectHeaderMeta(
      view.container,
      "/projects/p/issues/7#comment-12",
      12,
      CREATED,
    );
    // The action matrix is untouched by the meta that moved in beside it.
    expect(
      view.container.querySelector("[aria-label='edit comment']") !== null,
    ).toBe(mayEdit);
    expect(
      view.container.querySelector("[aria-label='comment actions']"),
    ).not.toBeNull();
  });

  it("navigates to the comment when the id is clicked", async () => {
    const view = renderWithProviders(
      <CommentItem slug="p" issueNumber={7} comment={commentOf(12)} />,
    );
    const { id } = await waitFor(() => {
      const found = metaLinks(
        view.container,
        "/projects/p/issues/7#comment-12",
      );
      expect(found.id).toBeDefined();
      return found;
    });
    fireEvent.click(id as HTMLElement);
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/projects/p/issues/7");
    });
    expect(view.router.state.location.hash).toBe("comment-12");
  });

  it("leaves a modified click to the browser, as any link does", async () => {
    const view = renderWithProviders(
      <CommentItem slug="p" issueNumber={7} comment={commentOf(12)} />,
    );
    const { id } = await waitFor(() => {
      const found = metaLinks(
        view.container,
        "/projects/p/issues/7#comment-12",
      );
      expect(found.id).toBeDefined();
      return found;
    });
    const before = view.router.state.location.pathname;
    // ⌘/Ctrl-click opens a background tab; the router must not swallow it, or
    // the href would be decoration over a handler.
    fireEvent.click(id as HTMLElement, { metaKey: true, button: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.router.state.location.pathname).toBe(before);
  });

  it("keeps the id out of sight until the comment is pointed at or focused (T-696)", async () => {
    const view = renderWithProviders(
      <CommentItem slug="p" issueNumber={7} comment={commentOf(12)} />,
    );
    const { id } = await waitFor(() => {
      const found = metaLinks(
        view.container,
        "/projects/p/issues/7#comment-12",
      );
      expect(found.id).toBeDefined();
      return found;
    });
    // Hidden by opacity, so it keeps its room and its text — selection and
    // a screen reader still reach it — and brought back by the whole
    // comment, not only the header.
    const token = id as HTMLElement;
    const comment = view.container.querySelector(
      "[data-comment-id='12']",
    ) as HTMLElement;
    const { on } = await todouLook();
    expect(on(token)).toMatchObject({
      opacity: "0%",
      "transition-property": "opacity",
      "transition-duration": "150ms",
    });
    expect(on(token, { reducedMotion: true })["transition-property"]).toBe(
      "none",
    );
    for (const state of [":hover", ":focus-within"]) {
      expect(on(token, { state, at: comment }).opacity, state).toBe("100%");
    }
    // Where nothing can point, only the focus brings it back.
    expect(
      on(token, { state: ":hover", at: comment, touch: true }).opacity,
    ).toBe("0%");
    expect(on(token, { width: 639 }).display).toBe("none");
  });

  it("shows the id outright on the comment the address names (T-696)", async () => {
    // Mounted by the root rather than by a leaf, so the comments stay on the
    // page at the issue's own address — the only place the id is named.
    const rootRoute = createRootRoute({
      component: () => (
        <>
          <CommentItem slug="p" issueNumber={7} comment={commentOf(12)} />
          <CommentItem slug="p" issueNumber={7} comment={commentOf(13)} />
          <Outlet />
        </>
      ),
    });
    const issueRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$slug/issues/$number",
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([issueRoute]),
      history: createMemoryHistory({
        initialEntries: ["/projects/p/issues/7#comment-12"],
      }),
    });
    const view = render(
      <QueryClientProvider client={testQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const token = (id: number) =>
      metaLinks(view.container, `/projects/p/issues/7#comment-${id}`)
        .id as HTMLElement;
    await waitFor(() => expect(token(12)).toBeDefined());
    const { on } = await todouLook();
    const shown = (id: number) => on(token(id)).opacity !== "0%";
    expect(shown(12)).toBe(true);
    // Never on a narrow screen, named or not.
    expect(on(token(12), { width: 639 }).display).toBe("none");
    expect(shown(13)).toBe(false);

    // Followed to the other one, the first goes back to waiting.
    await router.navigate({ to: ".", hash: "comment-13" });
    await waitFor(() => expect(shown(13)).toBe(true));
    expect(shown(12)).toBe(false);
  });

  it("keeps the id and time on a hidden comment a reader revealed", async () => {
    const view = renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={commentOf(12, { hidden_at: "2026-08-13T00:00:00Z" })}
        viewer={{ id: 1, isAdmin: false, role: "writer" }}
      />,
    );
    await waitFor(() => {
      expect(
        view.container.querySelectorAll(
          "a[href='/projects/p/issues/7#comment-12']",
        ),
      ).toHaveLength(1);
    });
    expectHeaderMeta(
      view.container,
      "/projects/p/issues/7#comment-12",
      12,
      CREATED,
    );
    const unhide = view.container.querySelector<HTMLButtonElement>(
      "[aria-label='unhide comment']",
    );
    expect(unhide).not.toBeNull();
    expect(unhide?.disabled).toBe(false);
  });
});

/**
 * A preview opened from another card — the case where reading the target off
 * the address bar would still produce a working-looking link, because comment
 * ids repeat across projects.
 */
describe("a comment preview's header (T-435)", () => {
  it("points at the previewed comment's own issue, not the page's", async () => {
    const view = renderWithProviders(
      <CommentHoverCard
        slug="elsewhere"
        issueNumber={99}
        comment={commentOf(12)}
      >
        <a href="/projects/elsewhere/issues/99#comment-12">preview</a>
      </CommentHoverCard>,
    );
    const card = await waitFor(() => {
      const el = view.container.querySelector(
        "[data-slot='hover-card-trigger']",
      );
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    card.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    const content = await waitFor(() => {
      const el = document.querySelector("[data-slot='hover-card-content']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectHeaderMeta(
      content,
      "/projects/elsewhere/issues/99#comment-12",
      12,
      CREATED,
    );
    // Nothing on the card points at the page the preview was opened from.
    expect(content.querySelector("a[href^='/projects/p/']")).toBeNull();
  });

  it("gives a spec annotation preview the same pair, above its file row", async () => {
    const view = renderWithProviders(
      <SpecAnnotationHoverCard
        slug="elsewhere"
        issueNumber={99}
        annotation={annotationOf(4631)}
      >
        <a href="/projects/elsewhere/issues/99#comment-4631">preview</a>
      </SpecAnnotationHoverCard>,
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector(
        "[data-slot='hover-card-trigger']",
      );
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    trigger.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    const content = await waitFor(() => {
      const el = document.querySelector("[data-slot='hover-card-content']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectHeaderMeta(
      content,
      "/projects/elsewhere/issues/99#comment-4631",
      4631,
      CREATED,
    );
    // The anchor row the card exists for is still under the header, and the
    // file/line it names did not become the id's destination.
    expect(content.textContent).toContain("design.md");
    expect(content.textContent).toContain("L42–48");
    expect(content.querySelector("a[href*='/spec']")).toBeNull();
  });
});

/**
 * The narrow-screen shape (T-445, T-696) on the three entry points this suite
 * reaches. What each class does is measured in a real browser by
 * scripts/user-baseline-smoke.mjs; what these grade is that all three ask
 * for it through the same vocabulary, which is the half a layout engine
 * cannot tell us.
 */
describe("a comment header's narrow-screen shape (T-445, T-696)", () => {
  it("puts the author, the badge and the edit marker on one line, actions opposite", async () => {
    const view = renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={commentOf(12, {
          edited_at: EDITED,
          agent_context: { agent: "codex", model: "gpt-6-astra" },
        })}
        viewer={{ id: 1, isAdmin: false, role: "writer" }}
      />,
    );
    const row = await waitFor(() => headerRowOf(view.container));
    expectSplitHeader(row, {
      identity: ["Alice", "gpt-6-astra", "edited"],
      actions: [
        row.querySelector("[aria-label='comment actions']"),
        row.querySelector("[aria-label='edit comment']"),
      ],
    });
  });

  it("gives the comment preview the same shape with nothing to do in it", async () => {
    const view = renderWithProviders(
      <CommentHoverCard
        slug="elsewhere"
        issueNumber={99}
        comment={commentOf(12)}
      >
        <a href="/projects/elsewhere/issues/99#comment-12">preview</a>
      </CommentHoverCard>,
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector(
        "[data-slot='hover-card-trigger']",
      );
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    trigger.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    const content = await waitFor(() => {
      const el = document.querySelector("[data-slot='hover-card-content']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectSplitHeader(headerRowOf(content), { identity: ["Alice"] });
  });

  it("gives the annotation preview the same shape", async () => {
    const view = renderWithProviders(
      <SpecAnnotationHoverCard
        slug="elsewhere"
        issueNumber={99}
        annotation={annotationOf(4631)}
      >
        <a href="/projects/elsewhere/issues/99#comment-4631">preview</a>
      </SpecAnnotationHoverCard>,
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector(
        "[data-slot='hover-card-trigger']",
      );
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    trigger.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    const content = await waitFor(() => {
      const el = document.querySelector("[data-slot='hover-card-content']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // The file row is this card's own, under the header rather than in it.
    expectSplitHeader(headerRowOf(content), { identity: ["Alice"] });
  });
});

/**
 * A comment reference's own chip only names the author; the preview is where
 * a reader sees whether an agent wrote it, under which harness and model
 * (T-871). It draws the timeline header's pill, so both are read the same way.
 */
describe("a comment preview's agent pill (T-871)", () => {
  const hoverOpen = async (trigger: HTMLElement) => {
    trigger.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    return waitFor(() => {
      const el = document.querySelector("[data-slot='hover-card-content']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
  };

  const triggerIn = (root: HTMLElement) =>
    waitFor(() => {
      const el = root.querySelector("[data-slot='hover-card-trigger']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

  const openPreview = async (comment: TimelineComment) => {
    const view = renderWithProviders(
      <CommentHoverCard slug="elsewhere" issueNumber={99} comment={comment}>
        <a href={`/projects/elsewhere/issues/99#comment-${comment.id}`}>
          preview
        </a>
      </CommentHoverCard>,
    );
    return hoverOpen(await triggerIn(view.container));
  };

  /** The pill, checked to sit in the identity group right after the author. */
  const pillOf = (root: ParentNode) => {
    const pills = root.querySelectorAll<HTMLElement>(
      "[data-testid='agent-context-badge']",
    );
    expect(pills).toHaveLength(1);
    const pill = pills[0] as HTMLElement;
    const author = pill.previousElementSibling;
    expect(
      author?.matches("a[href^='/users/']") ||
        author?.querySelector("a[href^='/users/']") != null,
      "the pill does not follow the author",
    ).toBe(true);
    return pill;
  };

  it("draws a session's pill as the copy button, harness mark and model", async () => {
    const content = await openPreview(
      commentOf(12, {
        agent_context: {
          agent: "claude-code",
          model: "claude-opus-5-5",
          session_id: "sess-123",
        },
      }),
    );
    const pill = pillOf(headerRowOf(content));
    expect(pill.tagName).toBe("BUTTON");
    expect(
      pill.querySelector("[data-testid='harness-icon-claude-code']"),
    ).not.toBeNull();
    expect(pill.textContent).toBe("claude-opus-5-5");
  });

  it("draws a pill without a session as plain, falling back to the harness name", async () => {
    const withModel = await openPreview(
      commentOf(12, {
        agent_context: { agent: "codex", model: "gpt-5.3-codex" },
      }),
    );
    const pill = pillOf(headerRowOf(withModel));
    expect(pill.tagName).not.toBe("BUTTON");
    expect(pill.querySelector("button")).toBeNull();
    expect(
      pill.querySelector("[data-testid='harness-icon-codex']"),
    ).not.toBeNull();
    expect(pill.textContent).toBe("gpt-5.3-codex");
    cleanup();

    const bare = await openPreview(
      commentOf(13, { agent_context: { agent: "codex" } }),
    );
    expect(pillOf(headerRowOf(bare)).textContent).toBe("codex");
  });

  it("marks a harness it does not know with the robot", async () => {
    const content = await openPreview(
      commentOf(12, {
        agent_context: { agent: "my-harness", model: "m-1" },
      }),
    );
    const pill = pillOf(headerRowOf(content));
    expect(
      pill.querySelector("[data-testid='harness-icon-unknown']"),
    ).not.toBeNull();
    expect(pill.textContent).toBe("m-1");
  });

  it("draws no pill for a comment with no agent context", async () => {
    for (const writer of [
      author,
      { ...author, id: 3, login: "import-job", kind: "machine" as const },
    ]) {
      const content = await openPreview(commentOf(12, { author: writer }));
      expect(headerRowOf(content).textContent).toContain(writer.display_name);
      expect(
        content.querySelector("[data-testid='agent-context-badge']"),
      ).toBeNull();
      cleanup();
    }
  });

  it("draws the same pill the comment's own header does", async () => {
    const comment = commentOf(12, {
      agent_context: {
        agent: "claude-code",
        model: "claude-opus-5-5",
        session_id: "sess-123",
      },
    });
    const item = renderWithProviders(
      <CommentItem slug="elsewhere" issueNumber={99} comment={comment} />,
    );
    const inHeader = pillOf(await waitFor(() => headerRowOf(item.container)));
    const inPreview = pillOf(headerRowOf(await openPreview(comment)));
    // Radix takes everything inside a hover card out of the tab order, the
    // author and `#comment-N` links included: the card has no keyboard path.
    expect(inPreview.getAttribute("tabindex")).toBe("-1");
    const untabbed = inPreview.cloneNode(true) as HTMLElement;
    untabbed.removeAttribute("tabindex");
    expect(untabbed.outerHTML).toBe(inHeader.outerHTML);
  });

  it("keeps the narrow-screen shape with the pill in the author's group", async () => {
    const content = await openPreview(
      commentOf(12, {
        agent_context: { agent: "codex", model: "gpt-6-astra" },
      }),
    );
    expectSplitHeader(headerRowOf(content), {
      identity: ["Alice", "gpt-6-astra"],
    });
    pillOf(headerRowOf(content));
  });

  it("copies the resume command on click without reaching the paragraph", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      const paragraphClick = vi.fn();
      const comment = commentOf(12, {
        agent_context: { agent: "claude-code", session_id: "sess-123" },
      });
      const view = renderWithProviders(
        // biome-ignore lint/a11y/useKeyWithClickEvents: stand-in for the paragraph or event row the link sits in
        // biome-ignore lint/a11y/noStaticElementInteractions: same stand-in
        <div onClick={paragraphClick}>
          <CommentHoverCard slug="elsewhere" issueNumber={99} comment={comment}>
            <a href="/projects/elsewhere/issues/99#comment-12">preview</a>
          </CommentHoverCard>
        </div>,
      );
      const content = await hoverOpen(await triggerIn(view.container));
      // Portalled out of the paragraph, but React still bubbles a click up
      // to it unless the pill stops it.
      expect(view.container.contains(content)).toBe(false);
      fireEvent.click(pillOf(content));
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        "claude --resume sess-123",
      );
      expect(paragraphClick).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
