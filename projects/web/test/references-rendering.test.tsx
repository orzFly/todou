import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, waitFor } from "@testing-library/react";
import type {
  IssueListItem,
  MePrefs,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
  RefPlacement,
  TimelineComment,
  TimelineEvent,
} from "@todou/shared";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commentRefQuery,
  issueRefQuery,
  type ResolvedCommentRef,
} from "../src/api/issue-refs.ts";
import { prefsQuery } from "../src/api/prefs.ts";
import { projectsQuery } from "../src/api/queries.ts";
import {
  refConfigFor,
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { IssueLink } from "../src/components/shared/issue-link.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { EventRow } from "../src/components/timeline/event-row.tsx";
import { splitIssueRefs } from "../src/lib/issue-refs.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre>
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  MultiFileDiff: () => null,
}));

const refItem = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "In Progress",
    category: "open",
    color: "#bf8700",
    position: 2,
    is_default: false,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-12T00:00:00Z",
  updated_at: "2026-08-12T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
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
});

const refComment = (
  id: number,
  author = refItem(7, "").author,
): TimelineComment => ({
  type: "comment",
  id,
  author,
  body: "Comment body",
  created_at: "2026-08-12T00:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  component: null,
  agent_context: null,
});

function seedComment(
  client: QueryClient,
  slug: string,
  number: number,
  id: number,
) {
  client.setQueryData<ResolvedCommentRef | null>(
    commentRefQuery(slug, number, id).queryKey,
    () => ({
      ...refComment(id),
      at: { slug, number, commentId: id },
    }),
  );
}

/** todou switched from "#" to "T-" at noon; "#" now points at GitHub. */
const SWITCH_AT = "2026-08-01T12:00:00.000Z";
const BEFORE = "2026-07-01T00:00:00.000Z";
const AFTER = "2026-08-02T00:00:00.000Z";
const switchedConfig: ReferenceConfig = {
  format: {
    prefix: "T",
    history: [{ prefix: "T", effective_from: SWITCH_AT }],
  },
  autolinks: [
    { id: 1, prefix: "#", url_template: "https://github.com/o/r/issues/<num>" },
    { id: 2, prefix: "JIRA-", url_template: "https://jira.example/<num>" },
  ],
};

function renderWithProviders(ui: ReactElement, client: QueryClient) {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => ui,
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      projectRoute.addChildren([issueRoute]),
    ]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function seededClient(
  slug: string,
  config: ReferenceConfig,
  items: IssueListItem[] = [],
): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(referenceConfigQuery(slug).queryKey, config);
  for (const item of items) {
    client.setQueryData(issueRefQuery(slug, item.number).queryKey, item);
  }
  return client;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("splitIssueRefs with a prefixed format", () => {
  const config = refConfigFor(switchedConfig);

  it("tokenizes T-N and leaves hyphenated words alone", () => {
    expect(splitIssueRefs("fixes T-76, see T-9", config)).toEqual([
      { type: "text", value: "fixes " },
      { type: "ref", number: 76, text: "T-76" },
      { type: "text", value: ", see " },
      { type: "ref", number: 9, text: "T-9" },
    ]);
    expect(splitIssueRefs("SOME-T-76 xT-76 t-76", config)).toEqual([
      { type: "text", value: "SOME-T-76 xT-76 t-76" },
    ]);
  });

  it("routes handed-over # tokens to the autolink", () => {
    expect(splitIssueRefs("close #12", config)).toEqual([
      { type: "text", value: "close " },
      {
        type: "ext",
        href: "https://github.com/o/r/issues/12",
        text: "#12",
      },
    ]);
  });

  it("supports several rules side by side", () => {
    expect(splitIssueRefs("T-1 #2 JIRA-3", config)).toEqual([
      { type: "ref", number: 1, text: "T-1" },
      { type: "text", value: " " },
      { type: "ext", href: "https://github.com/o/r/issues/2", text: "#2" },
      { type: "text", value: " " },
      { type: "ext", href: "https://jira.example/3", text: "JIRA-3" },
    ]);
  });

  it("reads the same text differently under the earlier format", () => {
    // The tokenizer still takes whichever format it is handed; what T-266
    // retired is asking it for a format other than the one in force now.
    const old = { internalPrefix: null, autolinks: [] };
    expect(splitIssueRefs("see #12 and T-34", old)).toEqual([
      { type: "text", value: "see " },
      { type: "ref", number: 12, text: "#12" },
      { type: "text", value: " and T-34" },
    ]);
  });
});

describe("MarkdownView reading and preview", () => {
  it("expands an autolink while reading, and leaves the internal token alone", async () => {
    const client = seededClient("todou", switchedConfig, [
      refItem(34, "Never linked"),
    ]);
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see #12 and T-34"}
      </MarkdownView>,
      client,
    );
    // `#` belongs to the GitHub mirror, so it still expands at render time:
    // an external tracker has no address here to store (T-266).
    const external = await waitFor(() => {
      const el = view.container.querySelector(
        "a[href='https://github.com/o/r/issues/12']",
      );
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(external.textContent).toBe("#12");
    // T-34 is this project's own spelling. A token still sitting in stored
    // text is one the resolve pass did not place, so it stays text.
    expect(view.container.querySelector("a[data-issue-link='34']")).toBeNull();
    expect(view.container.textContent).toContain("T-34");
  });

  it("resolves the draft's tokens in an editor preview", async () => {
    const client = seededClient("todou", switchedConfig, [
      refItem(7, "New target"),
    ]);
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou" preview>
        {"T-7 closes #12"}
      </MarkdownView>,
      client,
    );
    await waitFor(() => {
      expect(
        view.container.querySelector("a[data-issue-link='7']"),
      ).not.toBeNull();
    });
    const external = view.container.querySelector(
      "a[href='https://github.com/o/r/issues/12']",
    );
    expect(external).not.toBeNull();
    // Same tab unless the reader asked otherwise (T-552).
    expect(external?.getAttribute("target")).toBeNull();
    expect(external?.textContent).toBe("#12");
    // Internal spelling follows the CURRENT format.
    const internal = view.container.querySelector("a[data-issue-link='7']");
    expect(internal?.textContent).toContain("T-7");
  });
});

describe("UI spelling follows the current format", () => {
  const event: TimelineEvent = {
    type: "event",
    id: 1,
    event_type: "referenced",
    actor: {
      id: 1,
      login: "user",
      display_name: "User",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    agent_context: null,
    payload: { by_issue: 3 },
    created_at: BEFORE,
  };

  it("respells old referenced events with the new prefix", async () => {
    const client = seededClient("todou", switchedConfig, [
      refItem(3, "Source issue"),
    ]);
    const view = renderWithProviders(
      <EventRow event={event} slug="todou" />,
      client,
    );
    await waitFor(() => {
      expect(view.container.textContent).toContain("referenced by");
      expect(view.container.textContent).toContain("T-3");
    });
    expect(view.container.textContent).not.toContain("#3");
  });
});

/** mirror spells its issues "M-7"; todou has held "T" since the switch. */
const mirrorConfig: ReferenceConfig = {
  format: {
    prefix: "M",
    history: [{ prefix: "M", effective_from: SWITCH_AT }],
  },
  autolinks: [],
};

const project = (id: number, slug: string): Project => ({
  id,
  slug,
  name: slug,
  description: "",
  created_at: SWITCH_AT,
});

const directory = (
  over: Partial<ReferenceDirectory> = {},
): ReferenceDirectory => ({
  entries: [{ prefix: "M", slug: "mirror", from: SWITCH_AT, to: null }],
  contested: [],
  ...over,
});

/**
 * A viewer whose readable set is `readable`, with the cross-project
 * directory in place. `targets` seeds the batched issue lookups; anything
 * left unseeded falls through to the suite's offline 404.
 */
function crossClient(opts: {
  readable: string[];
  dir?: ReferenceDirectory;
  targets?: Array<[string, IssueListItem]>;
}): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(referenceConfigQuery("todou").queryKey, switchedConfig);
  client.setQueryData(referenceConfigQuery("mirror").queryKey, mirrorConfig);
  client.setQueryData<ReferenceDirectory>(
    referenceDirectoryQuery.queryKey,
    opts.dir ?? directory(),
  );
  client.setQueryData(
    projectsQuery.queryKey,
    opts.readable.map((slug, i) => project(i + 1, slug)),
  );
  for (const [slug, item] of opts.targets ?? []) {
    client.setQueryData(issueRefQuery(slug, item.number).queryKey, item);
  }
  return client;
}

/**
 * The cross-project grammar as a composer preview shows it: exactly the
 * anchor the submission will use, which is what makes a preview a preview
 * rather than a second opinion (T-266).
 */
const crossView = (body: string, client: QueryClient) =>
  renderWithProviders(
    <MarkdownView source={null} slug="todou" preview>
      {body}
    </MarkdownView>,
    client,
  );

describe("cross-project references", () => {
  it("renders a qualified ref in the target's own spelling", async () => {
    const client = crossClient({
      readable: ["todou", "mirror"],
      targets: [["mirror", refItem(7, "Mirror target")]],
    });
    const view = crossView("see mirror#7 please", client);
    const link = await waitFor(() => {
      const el = view.container.querySelector("a[data-issue-project='mirror']");
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(link.getAttribute("href")).toBe("/projects/mirror/issues/7");
    expect(link.textContent).toContain("Mirror target");
    // The self-contained form, spelled in the TARGET's format.
    expect(link.textContent).toContain("mirror/M-7");
  });

  it("resolves a bare foreign prefix through the directory", async () => {
    const client = crossClient({
      readable: ["todou", "mirror"],
      targets: [["mirror", refItem(7, "Bare target")]],
    });
    const view = crossView("fixes M-7", client);
    await waitFor(() => {
      expect(
        view.container.querySelector("a[data-issue-project='mirror']"),
      ).not.toBeNull();
    });
  });

  it("leaves a contested prefix as plain text", async () => {
    const client = crossClient({
      readable: ["todou", "mirror"],
      dir: directory({
        contested: [{ prefix: "M", from: SWITCH_AT, to: null }],
      }),
      targets: [["mirror", refItem(7, "Never shown")]],
    });
    const view = crossView("fixes M-7", client);
    await waitFor(() => {
      expect(view.container.textContent).toContain("fixes M-7");
    });
    expect(view.container.querySelector("a")).toBeNull();
  });

  it("keeps an unreadable project literal, down to the written spelling", async () => {
    const client = crossClient({ readable: ["todou"] });
    const view = crossView("see mirror/T-7 please", client);
    await waitFor(() => {
      expect(view.container.textContent).toContain("see mirror/T-7 please");
    });
    // No link, and the trailing T-7 never falls through to todou's own T-7.
    expect(view.container.querySelector("a")).toBeNull();
  });

  it("keeps a determinable preview ref as an ordinary href when the target lookup fails", async () => {
    // mirror is nameable but its issues answer 404 — the offline default.
    const client = crossClient({ readable: ["todou", "mirror"] });
    const view = crossView("see mirror#7 please", client);
    await waitFor(() => {
      expect(
        client.getQueryState(issueRefQuery("mirror", 7).queryKey)?.status,
      ).toBe("success");
      expect(
        client.getQueryData(issueRefQuery("mirror", 7).queryKey),
      ).toBeNull();
    });
    const link = view.container.querySelector(
      "a[href='/projects/mirror/issues/7']",
    );
    expect(link?.textContent).toBe("mirror#7");
    expect(link?.getAttribute("data-issue-link")).toBeNull();
    expect(link?.getAttribute("title")).toBeNull();
    expect(link?.querySelector("svg")).toBeNull();
    expect(view.container.textContent).toContain("see mirror#7 please");
  });

  it("deep-links a comment anchor riding on a qualified ref", async () => {
    const client = crossClient({
      readable: ["todou", "mirror"],
      targets: [["mirror", refItem(7, "Anchored")]],
    });
    seedComment(client, "mirror", 7, 42);
    const view = crossView("see mirror#7#comment-42", client);
    const link = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(link.getAttribute("href")).toBe(
      "/projects/mirror/issues/7#comment-42",
    );
    expect(link.getAttribute("data-issue-link")).toBe("7");
    expect(link.textContent).toBe("mirror/M-7 Anchored · #comment-42 by User");
    const scope = link.querySelector("[data-comment-ref]");
    expect(
      [...link.querySelectorAll("[data-ref-part]")]
        .map((part) => part.textContent)
        .join(""),
    ).toBe("mirror/M-7#comment-42");
    expect(scope?.contains(link.querySelector("[data-comment-title]"))).toBe(
      true,
    );
    expect(scope?.contains(link.querySelector("[data-comment-author]"))).toBe(
      false,
    );
  });

  it("names the source project on a cross_referenced event", async () => {
    const client = crossClient({
      readable: ["todou", "mirror"],
      targets: [["mirror", refItem(3, "Source card")]],
    });
    const view = renderWithProviders(
      <EventRow
        event={{
          type: "event",
          id: 9,
          event_type: "cross_referenced",
          actor: {
            id: 1,
            login: "user",
            display_name: "User",
            kind: "human",
            avatar_url: null,
            owner: null,
          },
          agent_context: null,
          payload: { by_project: "mirror", by_issue: 3 },
          created_at: AFTER,
        }}
        slug="todou"
      />,
      client,
    );
    await waitFor(() => {
      expect(view.container.textContent).toContain("referenced by");
      expect(view.container.textContent).toContain("mirror/M-3");
    });
    // Never spelled in this project's format, which would point elsewhere.
    expect(view.container.textContent).not.toContain("T-3");
  });
});

describe("IssueLink ref placement (T-153, T-157)", () => {
  const orderedClient = (reference: RefPlacement) => {
    const client = seededClient("todou", switchedConfig, [
      refItem(7, "Target issue"),
    ]);
    seedComment(client, "todou", 7, 42);
    client.setQueryData(prefsQuery.queryKey, {
      show_weak_unread: true,
      // A link follows the reference surface alone.
      ref_placement_list: "after",
      ref_placement_board: "own_line",
      ref_placement_detail: "after",
      ref_placement_reference: reference,
      boxed_ref_links: true,
      truncate_ref_title: true,
      show_repeated_ref_title: false,
      open_external_links_in_new_tab: false,
      project_icon_fallback: "colorful_text",
      user_avatar_fallback: "monochrome_text",
      board_column_tint: "header",
      load_external_images: false,
      html_network_access: false,
    } satisfies MePrefs);
    return client;
  };

  const renderLink = async (reference: RefPlacement, commentId?: number) => {
    const view = renderWithProviders(
      <IssueLink
        slug="todou"
        number={7}
        commentId={commentId}
        pageSlug="todou"
      />,
      orderedClient(reference),
    );
    return await waitFor(() => {
      const el = view.container.querySelector("a[data-issue-link='7']");
      expect(el?.textContent).toContain("Target issue");
      return el as HTMLAnchorElement;
    });
  };

  /** The ref's own monospace span (T-757): its text, with no space inside. */
  const monoRefs = (root: Element) =>
    [...root.querySelectorAll("*")]
      .filter((el) => "font-family" in look.on(el))
      .map((el) => {
        expect(look.on(el)).toMatchObject(look.words("font-mono"));
        return el.textContent;
      });

  /** The nearest of an element and what it is in to set a face of its own. */
  const monoAround = (from: Element) => {
    for (let el: Element | null = from; el?.closest("a"); el = el.parentElement)
      if ("font-family" in look.on(el)) return el;
    return null;
  };

  it("leads with the ref by default, spelling it exactly once", async () => {
    const link = await renderLink("before");
    expect(monoRefs(link)).toEqual(["T-7"]);
    expect(link.textContent).toBe("T-7 Target issue");
    expect(link.title).toBe("T-7 Target issue (In Progress)");
    expect(
      link.querySelector(
        "[data-comment-ref], [data-ref-part], [data-comment-title], [data-comment-author]",
      ),
    ).toBeNull();
    expect(link.classList.contains("todou-comment-reference-link")).toBe(false);
    expect(
      link.querySelector(".todou-comment-reference--place-body"),
    ).toBeNull();
  });

  it("trails the ref when references are set to after", async () => {
    const link = await renderLink("after");
    expect(monoRefs(link)).toEqual(["T-7"]);
    expect(link.textContent).toBe("Target issue T-7");
    expect(link.title).toBe("Target issue T-7 (In Progress)");
    expect(
      link.querySelector(
        "[data-comment-ref], [data-ref-part], [data-comment-title], [data-comment-author]",
      ),
    ).toBeNull();
    expect(link.classList.contains("todou-comment-reference-link")).toBe(false);
    expect(
      link.querySelector(".todou-comment-reference--place-body"),
    ).toBeNull();
  });

  it("keeps one complete comment token and a separate author in either order", async () => {
    for (const placement of ["before", "after"] as const) {
      const link = await renderLink(placement, 42);
      expect(link.textContent).toBe(
        placement === "before"
          ? "T-7 Target issue · #comment-42 by User"
          : "Target issue · T-7#comment-42 by User",
      );
      expect(link.querySelectorAll("[data-comment-ref]")).toHaveLength(1);
      const token = link.querySelector("[data-comment-ref]");
      const author = link.querySelector("[data-comment-author]");
      const parts = [...link.querySelectorAll("[data-ref-part]")];
      expect(parts.map((part) => part.textContent).join("")).toBe(
        "T-7#comment-42",
      );
      expect(monoRefs(link).join("")).toBe("T-7#comment-42");
      for (const part of parts) {
        expect(monoAround(part)).not.toBeNull();
        expect(part.closest("[data-comment-ref]")).toBe(token);
        expect(
          part.closest(
            "[data-comment-title], [data-comment-decoration], [data-comment-author]",
          ),
        ).toBeNull();
      }
      expect(token?.contains(link.querySelector("[data-comment-title]"))).toBe(
        true,
      );
      expect(author?.textContent).toBe(" by User");
      expect(token?.contains(author)).toBe(false);
      expect(link.classList.contains("todou-comment-reference-link")).toBe(
        false,
      );
      expect(
        link.querySelector(".todou-comment-reference--place-body"),
      ).toBeNull();
      expect(token?.classList.contains("truncate")).toBe(false);
      expect(
        link
          .querySelector("[data-comment-title]")
          ?.classList.contains("truncate"),
      ).toBe(false);
      expect(link.getAttribute("href")).toBe(
        "/projects/todou/issues/7#comment-42",
      );
      expect(link.title).toBe(
        placement === "before"
          ? "T-7 Target issue (In Progress)"
          : "Target issue T-7 (In Progress)",
      );
    }
  });

  it("sets a body chip's ref and comment identity in monospace (T-757)", async () => {
    for (const placement of ["before", "after"] as const) {
      for (const commentId of [undefined, 42]) {
        const view = renderWithProviders(
          <IssueLink
            slug="todou"
            number={7}
            commentId={commentId}
            pageSlug="todou"
            inBody
          />,
          orderedClient(placement),
        );
        const link = await waitFor(() => {
          const el = view.container.querySelector("a[data-issue-link='7']");
          expect(el?.textContent).toContain("Target issue");
          return el as HTMLAnchorElement;
        });
        if (commentId === undefined) {
          const token = link.querySelector("[data-ref-token]");
          expect(token?.textContent).toBe("T-7");
          expect(look.on(token as Element)).toMatchObject(
            look.words("font-mono"),
          );
        } else {
          const identities = [
            ...link.querySelectorAll(".todou-comment-reference-identity"),
          ];
          expect(identities.length).toBeGreaterThan(0);
          for (const identity of identities) {
            expect(look.on(identity)).toMatchObject(look.words("font-mono"));
          }
          expect(monoRefs(link).join("")).toBe("T-7#comment-42");
        }
        // Only the ref: the title and the author keep the text face.
        const title = link.querySelector(
          "[data-ref-title], [data-comment-title]",
        ) as Element;
        expect(monoRefs(title)).toEqual([]);
        expect(monoAround(title)).toBeNull();
        view.unmount();
      }
    }
  });

  it("sets an unconfirmed system ref in monospace, but not an author's link text (T-757)", async () => {
    const client = seededClient("todou", switchedConfig);
    client.setQueryData(issueRefQuery("todou", 99).queryKey, null);
    const view = renderWithProviders(
      <>
        <span data-case="system">
          <IssueLink slug="todou" number={99} pageSlug="todou" />
        </span>
        <span data-case="body">
          <IssueLink
            slug="todou"
            number={99}
            pageSlug="todou"
            inBody
            fallbackHref="/projects/todou/issues/99"
            fallbackChildren="the login bug"
          />
        </span>
      </>,
      client,
    );
    const system = await waitFor(() => {
      const el = view.container.querySelector('[data-case="system"] a');
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(system.textContent).toBe("#99");
    expect(look.on(system)).toMatchObject(look.words("font-mono"));
    const body = view.container.querySelector(
      '[data-case="body"] a',
    ) as HTMLAnchorElement;
    expect(body.textContent).toBe("the login bug");
    expect(look.on(body)).not.toHaveProperty("font-family");
  });
});

describe("referenceConfigQuery degradation", () => {
  it("falls back to the default config on 404 (old servers)", async () => {
    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(
          JSON.stringify({ error: { code: "not_found", message: "nope" } }),
          { status: 404, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const config = await client.fetchQuery(referenceConfigQuery("todou"));
    expect(config).toEqual({
      format: { prefix: null, history: [] },
      autolinks: [],
    });
  });
});
