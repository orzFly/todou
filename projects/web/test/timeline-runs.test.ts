import type {
  AgentContext,
  TimelineComment,
  TimelineEvent,
  TimelineItem,
  UserRef,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import { groupTimeline } from "@/components/timeline/group-events.ts";
import { type RunUnit, runsOf, shownAt } from "@/components/timeline/runs.ts";

const person = (id: number, more: Partial<UserRef> = {}): UserRef => ({
  id,
  login: `user-${id}`,
  display_name: `User ${id}`,
  kind: "human",
  avatar_url: null,
  owner: null,
  ...more,
});
const alice = person(1);
const bot = person(2, { kind: "machine" });
const session = (session_id: string): AgentContext => ({
  agent: "claude-code",
  model: "claude-opus-5-6",
  session_id,
});

/** Minutes past nine, as the server writes an instant. */
const at = (minutes: number) =>
  new Date(Date.UTC(2026, 11, 28, 9, minutes)).toISOString();

let id = 0;
const says = (
  author: UserRef,
  minutes: number,
  more: Partial<TimelineComment> = {},
) =>
  ({
    type: "comment",
    id: ++id,
    author,
    body: "x",
    component: null,
    agent_context: null,
    created_at: at(minutes),
    edited_at: null,
    resolved_at: null,
    hidden_at: null,
    ...more,
  }) as TimelineComment;
const does = (
  actor: UserRef,
  minutes: number,
  event_type: TimelineEvent["event_type"] = "title_changed",
  more: Partial<TimelineEvent> = {},
) =>
  ({
    type: "event",
    id: ++id,
    event_type,
    actor,
    payload: {},
    agent_context: null,
    created_at: at(minutes),
    ...more,
  }) as TimelineEvent;

const cut = (items: TimelineItem[]) => runsOf(groupTimeline(items));
/** How many units each run has, and whose it is. */
const shape = (items: TimelineItem[]) =>
  cut(items).map(({ author, units }) => [
    author?.user.id ?? null,
    units.length,
  ]);

describe("runs of one author (T-1161)", () => {
  it("puts whatever one author did one after the other under one head", () => {
    expect(
      shape([
        does(alice, 0, "status_changed"),
        does(alice, 0, "assigned"),
        says(alice, 9),
        does(alice, 10, "attachment_added"),
        does(alice, 10, "attachment_added"),
        says(alice, 14, { kind: "action" }),
      ]),
    ).toEqual([[1, 5]]);
  });

  it("measures the pause from the last thing done, not from the head", () => {
    expect(shape([says(alice, 0), says(alice, 30), says(alice, 60)])).toEqual([
      [1, 3],
    ]);
    expect(shape([says(alice, 0), says(alice, 31)])).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });

  it("counts a merged row's pause from its last event", () => {
    // References merge whatever lies between them.
    const [run, ...others] = cut([
      does(alice, 0, "referenced"),
      does(alice, 50, "referenced"),
      says(alice, 70),
    ]);
    expect(others).toEqual([]);
    expect(run).toMatchObject({ from: at(0), to: at(70) });
    // What the reader sees on the row is when it began.
    expect(run?.units.map(shownAt)).toEqual([at(0), at(70)]);
  });

  it("ends at anything anybody else did, an event as well as a comment", () => {
    for (const other of [says(bot, 1), does(bot, 1)]) {
      expect(shape([says(alice, 0), other, says(alice, 2)])).toEqual([
        [1, 1],
        [2, 1],
        [1, 1],
      ]);
    }
  });

  it("ends where another session of the same account goes on", () => {
    const by = (name: string) => ({ agent_context: session(name) });
    expect(
      shape([
        says(bot, 0, by("a")),
        says(bot, 1, by("a")),
        says(bot, 2, by("b")),
      ]),
    ).toEqual([
      [2, 2],
      [2, 1],
    ]);
    // What the account's owner does in its name on the web has no session.
    expect(shape([says(bot, 0, by("a")), says(bot, 1)])).toEqual([
      [2, 1],
      [2, 1],
    ]);
  });

  it("goes on past midnight", () => {
    const late = { created_at: "2026-12-28T23:50:00.000Z" };
    const early = { created_at: "2026-12-29T00:05:00.000Z" };
    expect(shape([says(alice, 0, late), says(alice, 0, early)])).toEqual([
      [1, 2],
    ]);
  });

  it("starts anew after a line that stands for hidden comments", () => {
    expect(
      shape([
        says(alice, 0),
        says(alice, 1, { hidden_at: at(5) }),
        says(alice, 2),
      ]),
    ).toEqual([
      [1, 1],
      [null, 1],
      [1, 1],
    ]);
  });

  it("never takes two people it may not name for one", () => {
    const someone = person(Number.MAX_SAFE_INTEGER, { hidden: true });
    expect(shape([says(someone, 0), says(someone, 1)])).toEqual([
      [someone.id, 1],
      [someone.id, 1],
    ]);
  });

  it("takes in a comment still being sent", () => {
    const pending: RunUnit = {
      kind: "pending",
      key: 0,
      comment: says(alice, 3),
    };
    const runs = runsOf([...groupTimeline([says(alice, 0)]), pending]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.units.at(-1)).toBe(pending);
  });

  it("leaves a kind only a newer server knows without a head", () => {
    const newer = { type: "future_item", id: 9, created_at: at(1) };
    expect(
      shape([says(alice, 0), newer as unknown as TimelineItem, says(alice, 2)]),
    ).toEqual([
      [1, 1],
      [null, 1],
      [1, 1],
    ]);
  });
});
