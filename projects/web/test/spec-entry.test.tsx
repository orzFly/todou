import { waitFor } from "@testing-library/react";
import {
  can,
  MEMBER_ROLES,
  type MemberRole,
  type SpecReviewStatus,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { specVersionStatsQuery } from "../src/api/spec.ts";
import {
  SpecEntryRow,
  SpecSidebarSection,
  SpecStatusBadge,
} from "../src/components/issue/spec-entry.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const INFO = {
  current_version: 3,
  review_status: "unreviewed",
  unresolved_comments: 0,
  files: [
    { path: "design.md", size: 2048 },
    { path: "phases.md", size: 512 },
  ],
  versions: [],
};

const PUSH_EVENT = {
  type: "event",
  id: 77,
  event_type: "spec_pushed",
  actor: { id: 2, login: "bot", display_name: "Bot", kind: "machine" },
  payload: {
    version: 3,
    message: "round 2",
    added: [],
    changed: ["design.md"],
    removed: [],
  },
  created_at: "2026-08-12T13:00:00Z",
  agent_context: null,
};

/** Records every requested URL; `specVersion` shapes the issue payload. */
function stubFetch(
  specVersion: number | null = 3,
  reviewStatus: SpecReviewStatus = "unreviewed",
  role: MemberRole = "writer",
): string[] {
  const requested: string[] = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = new URL(String(input), "http://test");
    requested.push(url.pathname + url.search);
    if (url.pathname.endsWith("/issues/1")) {
      return Response.json({
        number: 1,
        spec_version: specVersion,
        spec_review_status: specVersion === null ? null : reviewStatus,
      });
    }
    if (url.pathname.endsWith("/timeline")) {
      return Response.json({
        items: [PUSH_EVENT],
        prev_cursor: null,
        next_cursor: null,
      });
    }
    if (url.pathname.endsWith("/spec/files")) {
      return Response.json(
        url.searchParams.get("version") === "2"
          ? { version: 2, files: [{ path: "design.md", body: "a\n", size: 2 }] }
          : {
              version: 3,
              files: [
                { path: "design.md", body: "a\nb\n", size: 4 },
                { path: "phases.md", body: "p\n", size: 2 },
              ],
            },
      );
    }
    if (url.pathname.endsWith("/spec")) {
      return Response.json({ ...INFO, review_status: reviewStatus });
    }
    if (url.pathname.endsWith("/projects/p")) {
      return Response.json({ id: 1, slug: "p", name: "p", viewer_role: role });
    }
    throw new Error(`unexpected fetch: ${url.pathname}`);
  });
  return requested;
}

afterEach(() => vi.unstubAllGlobals());

describe("SpecEntryRow (T-63)", () => {
  it("renders version, status, file count and anchors to the latest push", async () => {
    stubFetch();
    const view = renderWithProviders(<SpecEntryRow slug="p" issueNumber={1} />);
    expect(await view.findByText("Spec v3")).toBeTruthy();
    expect(view.getByText("awaiting review")).toBeTruthy();
    expect(view.getByText("2 files")).toBeTruthy();
    await waitFor(() => {
      const link = view.getByTestId("spec-entry");
      expect(link.getAttribute("href")).toContain("#event-77");
    });
    await view.findByText("+1");
  });

  it("keeps the withdrawn spec and its latest push destination visible", async () => {
    stubFetch(3, "withdrawn");
    const view = renderWithProviders(<SpecEntryRow slug="p" issueNumber={1} />);
    expect(await view.findByText("withdrawn · reworking")).toBeTruthy();
    expect(view.getByText("Spec v3")).toBeTruthy();
    expect(view.getByText("2 files")).toBeTruthy();
    expect(view.queryByText("awaiting review")).toBeNull();
    await waitFor(() =>
      expect(view.getByTestId("spec-entry").getAttribute("href")).toContain(
        "#event-77",
      ),
    );
  });

  it("skips the spec probe and push lookup when the issue has no spec (T-91)", async () => {
    const requested = stubFetch(null);
    const view = renderWithProviders(<SpecEntryRow slug="p" issueNumber={1} />);
    await waitFor(() =>
      expect(requested.some((u) => u.includes("/issues/1"))).toBe(true),
    );
    expect(view.queryByTestId("spec-entry")).toBeNull();
    expect(requested.some((u) => u.endsWith("/spec"))).toBe(false);
    expect(requested.some((u) => u.includes("types=spec_pushed"))).toBe(false);
  });
});

describe("specVersionStatsQuery (T-91)", () => {
  it("reuses immutable version snapshots across adjacent stats queries", async () => {
    const requested = stubFetch();
    const client = testQueryClient();
    const payload = (version: number) => ({
      version,
      message: null,
      added: [],
      changed: ["design.md"],
      removed: [],
    });
    // v3's "before" and v2's "after" are the same snapshot — one fetch.
    await client.fetchQuery(specVersionStatsQuery("p", 1, payload(3)));
    await client.fetchQuery(specVersionStatsQuery("p", 1, payload(2)));
    expect(requested.filter((u) => u.includes("version=2"))).toHaveLength(1);
  });
});

describe("SpecSidebarSection (T-63)", () => {
  it("lists files with stats and a review link, no verdict buttons", async () => {
    stubFetch();
    const view = renderWithProviders(
      <SpecSidebarSection slug="p" issueNumber={1} />,
    );
    expect(await view.findByText(/Latest spec/)).toBeTruthy();
    expect(view.getByText("design.md")).toBeTruthy();
    expect(view.getByText("phases.md")).toBeTruthy();
    expect(await view.findByText("Read & review →")).toBeTruthy();
    expect(view.queryByText("Approve")).toBeNull();
    expect(view.queryByText("Request changes")).toBeNull();
    await view.findByText("+1");
  });

  it("keeps withdrawn files readable without a review prompt", async () => {
    stubFetch(3, "withdrawn");
    const view = renderWithProviders(
      <SpecSidebarSection slug="p" issueNumber={1} />,
    );
    expect(await view.findByText("withdrawn · reworking")).toBeTruthy();
    expect(
      view.getByRole("link", { name: "Read →" }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec");
    expect(
      view.getByRole("link", { name: /design.md/ }).getAttribute("href"),
    ).toBe("/projects/p/issues/1/spec?file=design.md");
    expect(view.queryByText(/Read & review/)).toBeNull();
  });
});

describe("the sidebar's way to the spec, by role (T-1092)", () => {
  it.each(
    MEMBER_ROLES.flatMap((role) =>
      (["unreviewed", "approved", "withdrawn"] as const).map(
        (status) => [role, status] as const,
      ),
    ),
  )(
    "asks a %s to review one that is %s where they may",
    async (role, status) => {
      stubFetch(3, status, role);
      const view = renderWithProviders(
        <SpecSidebarSection slug="p" issueNumber={1} />,
      );
      // Nothing left to ask of one that is approved (T-1184).
      const review = can(role, "spec.review") && status === "unreviewed";
      const link = await view.findByRole("link", {
        name: review ? "Read & review →" : "Read →",
      });
      expect(link.getAttribute("href")).toBe("/projects/p/issues/1/spec");
      // Once the role is in, which a review waits for.
      await view.findByText("+1");
      expect(view.queryByText("Read & review →") !== null).toBe(review);
      expect(view.queryByText("Read spec →")).toBeNull();
    },
  );
});

describe("SpecStatusBadge", () => {
  it.each([
    ["unreviewed", "awaiting review"],
    ["approved", "approved"],
    ["changes_requested", "changes requested"],
    ["withdrawn", "withdrawn · reworking"],
  ] as const)(
    "labels %s without changing the previous verdicts",
    async (status, label) => {
      const view = renderWithProviders(<SpecStatusBadge status={status} />);
      expect(await view.findByText(label)).toBeTruthy();
    },
  );
});
