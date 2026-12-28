import { formatTimestamp } from "@orz/ui/components/timestamp";
import { fireEvent, waitFor } from "@testing-library/react";
import {
  can,
  MEMBER_ROLES,
  type MemberRole,
  type SpecVersionInfo,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpecVersionCard } from "../src/components/timeline/spec-version-card.tsx";
import {
  computeVersionStats,
  diffstatCells,
} from "../src/lib/spec-version-stats.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["@orz/ui/css/card.css"] });

describe("computeVersionStats", () => {
  const before = new Map([
    ["design.md", "a\nb\nc\n"],
    ["gone.md", "one\ntwo\n"],
  ]);
  const after = new Map([
    ["design.md", "a\nB\nB2\nc\n"],
    ["new.md", "x\ny\nz\n"],
  ]);

  it("counts added, modified, and removed lines per file", () => {
    const stats = computeVersionStats(
      { added: ["new.md"], changed: ["design.md"], removed: ["gone.md"] },
      before,
      after,
    );
    expect(stats).toEqual([
      { path: "new.md", change: "added", plus: 3, minus: 0 },
      { path: "design.md", change: "modified", plus: 2, minus: 1 },
      { path: "gone.md", change: "removed", plus: 0, minus: 2 },
    ]);
  });

  it("collapses a paired removal and addition into one renamed row (T-203)", () => {
    expect(
      computeVersionStats(
        { added: ["docs/design.md"], changed: [], removed: ["design.md"] },
        new Map([["design.md", "a\nb\nc\n"]]),
        new Map([["docs/design.md", "a\nb\nc\n"]]),
      ),
    ).toEqual([
      {
        path: "docs/design.md",
        change: "renamed",
        from: "design.md",
        plus: 0,
        minus: 0,
      },
    ]);
  });

  it("counts a renamed file's edits, not its whole body", () => {
    expect(
      computeVersionStats(
        { added: ["docs/design.md"], changed: [], removed: ["design.md"] },
        new Map([["design.md", "a\nb\nc\nd\n"]]),
        new Map([["docs/design.md", "a\nB\nc\nd\n"]]),
      ),
    ).toEqual([
      {
        path: "docs/design.md",
        change: "renamed",
        from: "design.md",
        plus: 1,
        minus: 1,
      },
    ]);
  });
});

describe("diffstatCells", () => {
  it("splits five cells proportionally with a one-cell floor", () => {
    expect(diffstatCells(10, 0)).toEqual([
      "plus",
      "plus",
      "plus",
      "plus",
      "plus",
    ]);
    expect(diffstatCells(0, 4)).toEqual([
      "minus",
      "minus",
      "minus",
      "minus",
      "minus",
    ]);
    expect(diffstatCells(99, 1)).toEqual([
      "plus",
      "plus",
      "plus",
      "plus",
      "minus",
    ]);
    expect(diffstatCells(1, 99)).toEqual([
      "plus",
      "minus",
      "minus",
      "minus",
      "minus",
    ]);
    expect(diffstatCells(0, 0)).toEqual([
      "none",
      "none",
      "none",
      "none",
      "none",
    ]);
  });
});

describe("SpecVersionCard", () => {
  afterEach(() => vi.unstubAllGlobals());

  const V1 = {
    version: 1,
    files: [{ path: "design.md", body: "a\nb\nc\n", size: 6 }],
  };
  const V2 = {
    version: 2,
    files: [
      { path: "design.md", body: "a\nB\nc\n", size: 6 },
      { path: "new.md", body: "x\n", size: 2 },
    ],
  };

  const SPEC_INFO = {
    current_version: 2,
    review_status: "unreviewed",
    unresolved_comments: 1,
    files: [{ path: "design.md", size: 6 }],
    versions: [
      {
        number: 1,
        author: { id: 2, login: "bot", kind: "machine" },
        message: null,
        created_at: "2026-08-12T11:00:00Z",
      },
      {
        number: 2,
        author: { id: 2, login: "bot", kind: "machine" },
        message: "round 2",
        created_at: "2026-08-12T12:00:00Z",
      },
    ],
  };

  /**
   * `info` overrides the spec overview; `viewer` is the logged-in user id,
   * and `role` what they are in the project.
   */
  function stubFetch(
    info: object = SPEC_INFO,
    viewer = 1,
    role: MemberRole = "writer",
  ) {
    vi.stubGlobal("fetch", async (input: unknown) => {
      const url = new URL(String(input), "http://test");
      if (url.pathname.endsWith("/me")) {
        return Response.json({ id: viewer, login: "user", kind: "human" });
      }
      if (url.pathname.endsWith("/spec/files")) {
        return Response.json(url.searchParams.get("version") === "1" ? V1 : V2);
      }
      if (url.pathname.endsWith("/spec/comments")) {
        return Response.json({
          current_version: 2,
          items: [
            {
              comment_id: 9,
              author: { id: 1, login: "user" },
              created_at: "2026-08-12T12:00:00Z",
              body: "nit",
              anchor: {
                path: "design.md",
                version: 2,
                line_start: 2,
                line_end: 2,
                quote: "B",
              },
              resolved: null,
              outdated: true,
              current_line_start: null,
              current_line_end: null,
            },
          ],
        });
      }
      if (url.pathname.endsWith("/spec")) return Response.json(info);
      if (url.pathname.endsWith("/projects/p")) {
        return Response.json({
          id: 1,
          slug: "p",
          name: "p",
          viewer_role: role,
        });
      }
      throw new Error(`unexpected fetch: ${url.pathname}`);
    });
  }

  const PAYLOAD = {
    version: 2,
    message: "round 2",
    added: ["new.md"],
    changed: ["design.md"],
    removed: ["gone.md"],
  };

  const WITHDRAWAL: NonNullable<SpecVersionInfo["withdrawal"]> = {
    actor: {
      id: 3,
      login: "alice",
      display_name: "Alice",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    created_at: "2026-08-12T13:00:00Z",
    reason:
      "Rework **scope** with @user and #123 [notes](https://example.test)",
  };

  const withdrawnInfo = (currentVersion = 2) => ({
    ...SPEC_INFO,
    current_version: currentVersion,
    review_status: currentVersion === 2 ? "withdrawn" : "unreviewed",
    versions: SPEC_INFO.versions.map((v) =>
      v.number === 2 ? { ...v, withdrawal: WITHDRAWAL } : v,
    ),
  });

  it("renders rows, stats, totals, and the annotation footer", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    expect(await view.findByText("Spec v2")).toBeTruthy();
    expect(view.getByText("round 2")).toBeTruthy();
    expect(view.getByText("new.md")).toBeTruthy();
    expect(view.getByText("design.md")).toBeTruthy();
    expect(view.getByText("gone.md")).toBeTruthy();
    // Stats resolve async (lazy jsdiff + two snapshot fetches).
    await waitFor(() => {
      expect(view.getByText("+2")).toBeTruthy();
    });
    expect(
      await view.findByText(/1 review comment anchored at v2/),
    ).toBeTruthy();
    expect(view.getByText(/1 outdated by later pushes/)).toBeTruthy();
  });

  it("has the push's message in its head, two lines of it and its references links (T-1184)", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard
        slug="p"
        issueNumber={1}
        payload={{ ...PAYLOAD, message: "answers #7, and all of round 2" }}
      />,
    );
    const link = await view.findByRole("link", { name: /#7/ });
    expect(link.getAttribute("href")).toBe("/projects/p/issues/7");
    const message = link.closest(".line-clamp-2");
    expect(message?.textContent).toMatch(
      /^answers .*#7.*, and all of round 2$/,
    );
    // Cut, it is whole under the pointer.
    expect(message?.getAttribute("title")).toBe(
      "answers #7, and all of round 2",
    );
  });

  // happy-dom lays nothing out, so the classes stand in for the wrap itself:
  // at 390px the two parts do not fit on one line (T-885).
  it("breaks the annotation footer between its parts, never inside the pill", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    const pill = await view.findByText(/1 outdated by later pushes/);
    expect(pill.classList).toContain("whitespace-nowrap");
    expect(pill.parentElement?.classList).toContain("flex-wrap");
  });

  // Same stand-in: the card is a comment's orz Card, and only its indent and
  // width keep it from reading as one more comment (T-887).
  it("hangs indented under its event, narrower than a comment", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    const card = (await view.findByText("Spec v2")).closest(
      "[data-slot='card']",
    );
    expect(card?.classList).toContain("ml-(--run-words)");
    expect(card?.classList).toContain("max-w-xl");
  });

  // Same stand-in, for two columns the header and the rows share: a mark
  // centred under the chevron, the numbers ending where the total does.
  it("lines the marks up under the chevron and the numbers under the total", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    await waitFor(() => expect(view.getByText("+2")).toBeTruthy());
    const header = view
      .getByText("Spec v2")
      .closest<HTMLElement>("[data-slot='card-header']");
    const row = view.getByText("design.md").closest("li");
    if (!header || !row) throw new Error("card header or row missing");
    // The block of files keeps the difference around its rows.
    expect(look.on(row)).toMatchObject(look.words("px-2"));
    expect(
      look.on(row.closest(".todou-spec-version-card-files") as Element),
    ).toMatchObject(look.words("px-1"));
    expect(look.on(header)).toMatchObject(look.words("px-3"));

    const chevron = view.getByRole("button", { name: "collapse file list" });
    const badgeSlot = row.firstElementChild;
    expect(look.on(chevron)).toMatchObject(look.words("size-6"));
    expect(badgeSlot?.classList).toContain("w-6");
    expect(badgeSlot?.classList).toContain("touch:mx-hit-sm");
    expect(badgeSlot?.textContent).toBe("M");
    // orz's mark, as the spec page's file tree draws it (T-910).
    expect(
      partOf(
        badgeSlot?.querySelector("[data-slot=file-status-mark]"),
        "file-status-mark",
      ).status,
    ).toBe("modified");

    const diffSlot = view.getByRole("link", {
      name: "diff v1 to v2",
    }).parentElement;
    const barSlot =
      row.querySelector("[aria-hidden] > i")?.parentElement?.parentElement;
    expect(diffSlot?.className).toBe(barSlot?.className);
    expect(diffSlot?.classList).toContain("w-9");
    for (const parts of [header, barSlot?.parentElement as Element]) {
      expect(look.on(parts)).toMatchObject(look.words("gap-2"));
    }
  });

  // The mark is hidden from a screen reader; the row says the status in
  // orz FileTree's words (T-910).
  it("says each row's change in words", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    await waitFor(() => expect(view.getByText("+2")).toBeTruthy());
    const said = (name: string) =>
      view.getByText(name).closest("li")?.querySelector(".sr-only")
        ?.textContent;
    expect(said("new.md")).toBe(", Added");
    expect(said("design.md")).toBe(", Modified");
    expect(said("gone.md")).toBe(", Deleted");
    for (const mark of view.container.querySelectorAll(
      "[data-slot=file-status-mark]",
    )) {
      expect(mark.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("collapses to the header line and back", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    await view.findByText("new.md");
    // Room parts the header from the files, never a rule (T-1085).
    const header = view
      .getByText("Spec v2")
      .closest("[data-slot='card-header']") as Element;
    const ruled = () =>
      Object.entries(look.on(header)).filter(
        ([name, value]) =>
          /^border-.*-width$/.test(name) && !/^0(px)?$/.test(value),
      );
    expect(ruled()).toEqual([]);
    fireEvent.click(view.getByLabelText("collapse file list"));
    expect(view.queryByText("new.md")).toBeNull();
    expect(view.getByText("Spec v2")).toBeTruthy();
    expect(ruled()).toEqual([]);
    fireEvent.click(view.getByLabelText("expand file list"));
    expect(view.getByText("new.md")).toBeTruthy();
    expect(ruled()).toEqual([]);
  });

  it("prompts for review on the latest unreviewed version (T-103)", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    await view.findByText("Awaiting your review");
    const cta = view.getByTestId("spec-review-cta");
    // orz's warning card tints the footer; nothing is painted by hand (T-910).
    expect(cta.getAttribute("data-slot")).toBe("card-footer");
    expect(partOf(cta.closest("[data-slot=card]"), "card").intent).toBe(
      "warning",
    );
    // Title and button only — no subline (T-103).
    expect(cta.textContent).not.toContain("unresolved comment");
    expect(cta.textContent).not.toContain("latest version");
    const link = view.getByRole("link", { name: /Read & review/ });
    expect(link.getAttribute("href")).toBe("/projects/p/issues/1/spec?v=2");
    // Survives the collapse — the ask is not part of the file list.
    fireEvent.click(view.getByLabelText("collapse file list"));
    expect(view.getByTestId("spec-review-cta")).toBeTruthy();
  });

  it.each(MEMBER_ROLES)(
    "asks a %s for the review only where the server takes one (T-1092)",
    async (role) => {
      stubFetch(SPEC_INFO, 1, role);
      const view = renderWithProviders(
        <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
      );
      const review = can(role, "spec.review");
      const said = await view.findByText(
        review ? "Awaiting your review" : "Awaiting review",
      );
      const card = partOf(said.closest("[data-slot=card]"), "card");
      expect(card.intent === "warning").toBe(review);
      const link = view.getByRole("link", {
        name: review ? "Read & review →" : "Read spec →",
      });
      expect(link.getAttribute("href")).toBe("/projects/p/issues/1/spec?v=2");
      expect(partOf(link, "button").variant).toBe(
        review ? "default" : "outline",
      );
      expect(link.querySelector("svg.lucide-book-open-text") !== null).toBe(
        !review,
      );
    },
  );

  it("says nothing more to a pusher since made a reader (T-1092)", async () => {
    stubFetch(SPEC_INFO, 2, "reader");
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    await waitFor(() => expect(view.getByText("+2")).toBeTruthy());
    expect(view.queryByTestId("spec-review-cta")).toBeNull();
    expect(view.queryByText("Awaiting review")).toBeNull();
  });

  it("shows current withdrawal and literal history while preserving file links", async () => {
    stubFetch(withdrawnInfo());
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    expect(await view.findByText("withdrawn · reworking")).toBeTruthy();
    expect(view.queryByTestId("spec-review-cta")).toBeNull();
    const history = view.getByText(/Withdrawn by/);
    expect(history.textContent).toContain("Alice");
    expect(history.textContent).toContain(WITHDRAWAL.reason);
    expect(history.querySelector("time")?.getAttribute("datetime")).toBe(
      new Date(WITHDRAWAL.created_at).toISOString(),
    );
    // Minutes like every other timeline time, not `toLocaleString()` seconds.
    expect(history.querySelector("time")?.textContent).toBe(
      formatTimestamp(WITHDRAWAL.created_at),
    );
    expect(history.querySelectorAll("strong, em")).toHaveLength(0);
    expect(
      history.querySelectorAll('a:not([href="/users/alice"])'),
    ).toHaveLength(0);
    expect(
      view.getByRole("link", { name: "design.md" }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec?file=design.md&v=2");
    expect(
      view.getByRole("link", { name: "diff v1 to v2" }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec?v=2&compare=1");
    fireEvent.click(view.getByLabelText("collapse file list"));
    expect(view.getByText("withdrawn · reworking")).toBeTruthy();
    expect(view.getByText(/Withdrawn by/)).toBeTruthy();
  });

  it("keeps historical withdrawal on the old card and the next version pending", async () => {
    stubFetch(withdrawnInfo(3));
    const old = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    expect(await old.findByText("previously withdrawn")).toBeTruthy();
    expect(old.queryByText("withdrawn · reworking")).toBeNull();
    expect(old.queryByTestId("spec-review-cta")).toBeNull();
    expect(old.getByText(/Withdrawn by/).textContent).toContain("Alice");
    old.unmount();

    const current = renderWithProviders(
      <SpecVersionCard
        slug="p"
        issueNumber={1}
        payload={{
          version: 3,
          message: "resubmitted",
          added: [],
          changed: [],
          removed: [],
        }}
      />,
    );
    expect(await current.findByTestId("spec-review-cta")).toBeTruthy();
    expect(current.queryByText(/withdrawn/i)).toBeNull();
    expect(
      current.getByRole("link", { name: "Spec v3" }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec?v=3");
    expect(
      current.getByRole("link", { name: "diff v2 to v3" }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec?v=3&compare=2");
  });

  it("shows withdrawn current status when optional historical metadata is absent", async () => {
    stubFetch({ ...SPEC_INFO, review_status: "withdrawn" });
    const view = renderWithProviders(
      <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
    );
    expect(await view.findByText("withdrawn · reworking")).toBeTruthy();
    expect(view.queryByTestId("spec-review-cta")).toBeNull();
    expect(view.queryByText(/Withdrawn by/)).toBeNull();
  });

  it("stays out of settled verdicts, older versions, and the pusher's view", async () => {
    const cases: Array<[string, object, number]> = [
      ["approved", { ...SPEC_INFO, review_status: "approved" }, 1],
      [
        "changes requested",
        { ...SPEC_INFO, review_status: "changes_requested" },
        1,
      ],
      ["withdrawn", { ...SPEC_INFO, review_status: "withdrawn" }, 1],
      ["superseded", { ...SPEC_INFO, current_version: 3 }, 1],
      ["pushed by the viewer", SPEC_INFO, 2],
    ];
    for (const [name, info, viewer] of cases) {
      stubFetch(info, viewer);
      const view = renderWithProviders(
        <SpecVersionCard slug="p" issueNumber={1} payload={PAYLOAD} />,
      );
      // The stats chain (two snapshot fetches + lazy jsdiff) settles well
      // after the spec overview — once it lands, an absent CTA is absent.
      await waitFor(() => expect(view.getByText("+2")).toBeTruthy());
      expect(view.queryByTestId("spec-review-cta"), name).toBeNull();
      expect(
        partOf(view.getByText("Spec v2").closest("[data-slot=card]"), "card")
          .intent,
        name,
      ).toBeUndefined();
      view.unmount();
    }
  });

  it("merges the A and D rows of a rename into one R row (T-203)", async () => {
    // The payload cannot know: it carries added/removed, and the pairing only
    // becomes visible once both snapshots are in hand.
    vi.stubGlobal("fetch", async (input: unknown) => {
      const url = new URL(String(input), "http://test");
      if (url.pathname.endsWith("/me")) {
        return Response.json({ id: 1, login: "user", kind: "human" });
      }
      if (url.pathname.endsWith("/spec/files")) {
        return Response.json(
          url.searchParams.get("version") === "1"
            ? {
                version: 1,
                files: [{ path: "old.md", body: "a\nb\n", size: 4 }],
              }
            : {
                version: 2,
                files: [{ path: "docs/new.md", body: "a\nb\n", size: 4 }],
              },
        );
      }
      if (url.pathname.endsWith("/spec/comments")) {
        return Response.json({ current_version: 2, items: [] });
      }
      if (url.pathname.endsWith("/spec")) return Response.json(SPEC_INFO);
      throw new Error(`unexpected fetch: ${url.pathname}`);
    });
    const view = renderWithProviders(
      <SpecVersionCard
        slug="p"
        issueNumber={1}
        payload={{
          version: 2,
          message: null,
          added: ["docs/new.md"],
          changed: [],
          removed: ["old.md"],
        }}
      />,
    );
    const row = await view.findByText("R");
    const line = row.closest("li");
    expect(line?.textContent).toContain("old.md");
    expect(line?.textContent).toContain("docs/new.md");
    const marks = [
      ...view.container.querySelectorAll("[data-slot=file-status-mark]"),
    ].map((mark) => partOf(mark, "file-status-mark").status);
    expect(marks).toEqual(["renamed"]);
    expect(
      view.getByRole("link", { name: "docs/new.md" }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec?file=docs%2Fnew.md&v=2");
  });

  it("renders nothing for a malformed payload", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecVersionCard
        slug="p"
        issueNumber={1}
        payload={{ version: "not-a-number" }}
      />,
    );
    await waitFor(() => {
      expect(view.container.textContent).toBe("");
    });
  });
});
