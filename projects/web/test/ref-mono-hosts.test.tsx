import { fireEvent, screen, waitFor } from "@testing-library/react";
import { type Issue, MePrefs } from "@todou/shared";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { api, projectQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import {
  CompactIssueIdentity,
  SpecEmptyReturnButton,
  SpecIssueReturnLink,
} from "../src/components/shared/return-link.tsx";
import { ComposerWatchersLine } from "../src/components/timeline/composer-watchers.tsx";
import { TitleBlock } from "../src/pages/issue-detail.tsx";
import {
  renderWithClient,
  renderWithProviders,
  testQueryClient,
} from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { CLAUDE, watcher } from "./watcher-fixtures.ts";

const look = await todouLook();

/**
 * Every host that draws a card's ref outside a link chip sets it in
 * monospace, at the size around it (T-757).
 */

const SLUG = "todou";

const ISSUE: Issue = {
  id: 1,
  number: 7,
  title: "Crash on save",
  body_preview: null,
  body: "",
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 1,
    is_default: true,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-01T00:00:00.000Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  deleted_at: null,
  deleted_by: null,
  moves: [],
  blocked_by: [],
  blocks: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

function client(detail: "before" | "after" = "before") {
  const c = testQueryClient();
  c.setQueryData(referenceConfigQuery(SLUG).queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
  c.setQueryData(
    prefsQuery.queryKey,
    MePrefs.parse({ ref_placement_detail: detail }),
  );
  c.setQueryData(projectQuery(SLUG).queryKey, {
    id: 1,
    slug: SLUG,
    name: "todou",
    description: "",
    created_at: "2026-08-01T00:00:00.000Z",
    viewer_role: "admin",
    require_title: false,
  });
  vi.spyOn(api, "getReferenceConfig").mockReturnValue(Promise.race([]));
  return c;
}

/** The text of every monospace element under `root`. */
const mono = (root: Element) =>
  [...root.querySelectorAll("*")]
    .filter((el) => look.on(el)["font-family"] === MONO["font-family"])
    .map((el) => el.textContent);
const MONO = look.words("font-mono");

async function routed(ui: ReactElement) {
  const view = renderWithProviders(ui, client());
  await waitFor(() => expect(view.container.querySelector("a")).not.toBeNull());
  return view;
}

describe("monospace refs outside link chips (T-757)", () => {
  it.each(["before", "after"] as const)(
    "sets the detail heading's ref in monospace with the ref %s the title",
    (placement) => {
      renderWithClient(
        <TitleBlock slug={SLUG} issue={ISSUE} />,
        client(placement),
      );
      const heading = screen.getByRole("heading", { level: 1 });
      expect(mono(heading)).toEqual(["T-7"]);
      expect(heading.textContent).toBe(
        placement === "before" ? "T-7 Crash on save" : "Crash on save T-7",
      );
    },
  );

  it("sets the spec page's back control in monospace", async () => {
    const view = await routed(<SpecIssueReturnLink slug={SLUG} number={7} />);
    // The ref is the control's whole text, so the control itself is mono.
    const link = view.container.querySelector("a") as HTMLAnchorElement;
    expect(look.on(link)).toMatchObject(MONO);
    expect(link.textContent).toBe("T-7");
    expect(link.getAttribute("aria-label")).toBe("Back to T-7");
  });

  it("sets the ref in Back to T-7 in monospace", async () => {
    const view = await routed(<SpecEmptyReturnButton slug={SLUG} number={7} />);
    const link = view.container.querySelector("a") as HTMLAnchorElement;
    expect(link.textContent).toBe("Back to T-7");
    expect(mono(link)).toEqual(["T-7"]);
  });

  it.each(["before", "after"] as const)(
    "sets a toolbar identity's ref in monospace with the ref %s the title",
    (placement) => {
      const view = renderWithClient(
        <CompactIssueIdentity slug={SLUG} number={7} title="Crash on save" />,
        client(placement),
      );
      expect(mono(view.container)).toEqual(["T-7"]);
    },
  );

  it("sets the ref in the watcher list's heading in monospace", async () => {
    // Routed: the list names each session with a user chip, which is a link.
    const view = renderWithProviders(
      <ComposerWatchersLine
        slug={SLUG}
        issueNumber={7}
        watchers={[watcher(CLAUDE)]}
      />,
      client(),
    );
    fireEvent.click(await view.findByRole("button"));
    const heading = await screen.findByText(
      (_, el) => el?.tagName === "P" && el.textContent === "Watching T-7",
    );
    expect(mono(heading)).toEqual(["T-7"]);
  });
});
