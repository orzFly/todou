import { screen, waitFor } from "@testing-library/react";
import type {
  IssueMetadataEntry,
  Project,
  QuestionsComponent,
  TimelineComment,
  TimelineEvent,
} from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueMetadataQuery } from "../src/api/metadata.ts";
import { projectQuery } from "../src/api/queries.ts";
import { MetadataSection } from "../src/components/issue/metadata-section.tsx";
import { CommentItem } from "../src/components/timeline/comment-item.tsx";
import { EventRow } from "../src/components/timeline/event-row.tsx";
import { QuestionsCard } from "../src/components/timeline/questions-card.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * Every time on the issue page is drawn by orz's `Timestamp` (T-800): to the
 * minute without the year inside the current one, and the full instant on
 * its `title` — never the ISO string the server sent, which is what several
 * of these used to put there.
 *
 * "Now" is pinned, so "this year" is a fact of the test rather than of the
 * day it runs. Only `Date` is faked: the router and the queries still need
 * real timers to settle.
 */
const NOW = new Date("2026-11-28T12:00:00Z");
const THIS_YEAR = "2026-08-12T09:30:00Z";

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Each `<time>` in `root`, once at least `count` have rendered. */
async function timesIn(root: HTMLElement, count = 1) {
  return waitFor(() => {
    const times = [...root.querySelectorAll("time")];
    expect(times.length).toBeGreaterThanOrEqual(count);
    return times;
  });
}

function expectFullTitles(times: HTMLTimeElement[]) {
  for (const time of times) {
    const title = time.getAttribute("title") ?? "";
    expect(title, time.outerHTML).not.toBe("");
    // An ISO string is what the server sends; the reader gets the instant
    // written out, which is never one.
    expect(title, time.outerHTML).not.toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(title).not.toBe(time.getAttribute("datetime"));
  }
}

describe("times on the issue page", () => {
  it("dates a comment to the minute, without this year, the instant in full on hover", async () => {
    const comment: TimelineComment = {
      type: "comment",
      id: 12,
      author: user,
      body: "the comment body",
      created_at: THIS_YEAR,
      component: null,
      edited_at: null,
      resolved_at: null,
      hidden_at: null,
      agent_context: null,
    };
    const view = renderWithProviders(
      <CommentItem slug="p" issueNumber={7} comment={comment} />,
    );
    const times = await timesIn(view.container);
    expectFullTitles(times);
    for (const time of times) expect(time.textContent).not.toContain("2026");
    expect(times[0].textContent).toMatch(/\d:\d{2}/);
  });

  it("does the same on an event row", async () => {
    const event: TimelineEvent = {
      type: "event",
      id: 3,
      event_type: "closed",
      actor: user,
      payload: {},
      created_at: THIS_YEAR,
      agent_context: null,
    };
    const view = renderWithProviders(
      <EventRow event={event} slug="p" issueNumber={7} />,
    );
    const times = await timesIn(view.container);
    expectFullTitles(times);
    expect(times[0].textContent).not.toContain("2026");
  });

  it("names the year of a time from another year", async () => {
    const event: TimelineEvent = {
      type: "event",
      id: 4,
      event_type: "closed",
      actor: user,
      payload: {},
      created_at: "2025-08-12T09:30:00Z",
      agent_context: null,
    };
    const view = renderWithProviders(<EventRow event={event} />);
    const [time] = await timesIn(view.container);
    expect(time.textContent).toContain("2025");
  });

  it("does the same on an answered question card", async () => {
    const component: QuestionsComponent = {
      type: "questions",
      questions: [
        {
          key: "schema",
          question: "Where does the payload live?",
          multiple: false,
          options: [{ label: "New entity" }, { label: "Inline" }],
        },
      ],
    };
    vi.stubGlobal("fetch", async (input: unknown) => {
      const url = String(input);
      if (url.includes("/questions")) {
        return Response.json({
          items: [
            {
              comment_id: 42,
              author: user,
              created_at: THIS_YEAR,
              questions: component.questions,
              answer: {
                event_id: 7,
                actor: user,
                created_at: THIS_YEAR,
                answers: [
                  {
                    key: "schema",
                    selected: [{ index: 1, label: "Inline" }],
                    other: null,
                    declined: false,
                  },
                ],
              },
              withdrawal: null,
            },
          ],
          open: 0,
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    const view = renderWithProviders(
      <QuestionsCard
        slug="p"
        issueNumber={19}
        commentId={42}
        component={component}
        canAnswer
      />,
    );
    await view.findByText("Answered by");
    const times = await timesIn(view.container);
    expectFullTitles(times);
    for (const time of times) expect(time.textContent).not.toContain("2026");
  });

  it("gives the Metadata section relative ages with the instant on hover", async () => {
    const entry: IssueMetadataEntry = {
      namespace: "ci",
      key: "run",
      value: "42",
      updated_at: new Date(NOW.getTime() - 3 * 3_600_000).toISOString(),
      updated_by: user,
    };
    const client = testQueryClient();
    client.setQueryData(projectQuery("p").queryKey, {
      id: 1,
      slug: "p",
      name: "Project",
      viewer_role: "writer",
    } as unknown as Project);
    client.setQueryData(issueMetadataQuery("p", 9).queryKey, {
      entries: [entry],
    });
    renderWithProviders(<MetadataSection slug="p" issueNumber={9} />, client);
    const open = await screen.findByTestId("metadata-open");
    const times = await timesIn(open);
    expectFullTitles(times);
    expect(times[0].textContent).toBe("3h ago");
  });
});
