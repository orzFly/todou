import { describe, expect, it } from "vitest";
import {
  authorKeptTo,
  countsAsActivity,
  judgeActivity,
} from "../src/services/activity-calendar/evidence.ts";

/** As the database hands a payload back. */
const stored = (payload: unknown) => JSON.parse(JSON.stringify(payload));

const answer = {
  key: "q1",
  selected: [{ index: 0, label: "Proceed" }],
  other: null,
  declined: false,
};
const decline = { key: "q1", selected: [], other: null, declined: true };
const from = { id: 1, name: "Open" };
const to = { id: 2, name: "Done" };
const edge = {
  edge_id: 4,
  role: "blocked",
  other_project_id: 3,
  other_number: 7,
};

// Expected answers are deliberately literal and independent of the allowlist.
const cases: [string, string, unknown, boolean][] = [
  ["creation", "opened", {}, true],
  [
    "creation with its opening state",
    "opened",
    {
      status: to,
      labels: [{ id: 3, name: "area:cli", color: "#000000" }],
      assignees: [{ id: 4, login: "alice" }],
    },
    true,
  ],
  ["creation without a status", "opened", { labels: [], assignees: [] }, false],
  [
    "creation with a malformed assignee",
    "opened",
    { status: to, labels: [], assignees: [{ id: 4 }] },
    false,
  ],
  [
    "creation with an unknown key",
    "opened",
    { status: to, labels: [], assignees: [], surprise: true },
    false,
  ],
  ["close", "closed", { from, to }, true],
  ["reopen", "reopened", { from: to, to: from }, true],
  ["status change", "status_changed", { from, to }, true],
  [
    "missing previous status supported by writer",
    "status_changed",
    { from: null, to },
    true,
  ],
  ["title", "title_changed", { from: "Before", to: "After" }, true],
  ["first title", "title_changed", { from: "", to: "After" }, true],
  ["title taken away", "title_changed", { from: "Before", to: "" }, true],
  [
    "label",
    "label_added",
    { label: { id: 1, name: "area", color: "abcdef" } },
    true,
  ],
  ["label writer id-only fallback", "label_added", { label: { id: 1 } }, true],
  [
    "remove label",
    "label_removed",
    { label: { id: 1, name: "area", color: "abcdef" } },
    true,
  ],
  ["assign", "assigned", { user: { id: 5, login: "bot-one" } }, true],
  [
    "unassign ghost snapshot",
    "unassigned",
    { user: { id: 5, login: "ghost" } },
    true,
  ],
  [
    "completed attachment",
    "attachment_added",
    { attachment: { id: 2, filename: "empty.txt", size: 0 } },
    true,
  ],
  [
    "old selected answer",
    "question_answered",
    { comment_id: 99, answers: [answer] },
    true,
  ],
  [
    "old text answer",
    "question_answered",
    {
      comment_id: 99,
      answers: [{ ...answer, selected: [], other: "Proceed" }],
    },
    true,
  ],
  [
    "old all declined",
    "question_answered",
    { comment_id: 99, answers: [decline] },
    false,
  ],
  [
    "old mixed answers",
    "question_answered",
    { comment_id: 99, answers: [decline, { ...answer, key: "q2" }] },
    true,
  ],
  [
    "new explicit answer",
    "question_answered",
    { comment_id: 99, answers: [answer], via: "answer" },
    true,
  ],
  [
    "new explicit decline",
    "question_answered",
    { comment_id: 99, answers: [decline], via: "answer" },
    true,
  ],
  [
    "hide automatic decline",
    "question_answered",
    { comment_id: 99, answers: [decline], via: "hide" },
    false,
  ],
  [
    "hide with selection is still excluded",
    "question_answered",
    { comment_id: 99, answers: [answer], via: "hide" },
    false,
  ],
  [
    "spec push",
    "spec_pushed",
    {
      version: 1,
      message: null,
      added: ["design.md"],
      changed: [],
      removed: [],
    },
    true,
  ],
  [
    "spec approval without surviving comment",
    "spec_review",
    { version: 1, verdict: "approve", comment_id: null, annotation_count: 0 },
    true,
  ],
  [
    "spec changes",
    "spec_review",
    {
      version: 2,
      verdict: "request_changes",
      comment_id: 99,
      annotation_count: 1,
    },
    true,
  ],
  [
    "spec discussion",
    "spec_review",
    { version: 2, verdict: "comment", comment_id: 99, annotation_count: 0 },
    true,
  ],
  [
    "old resolved spec annotations",
    "spec_comments_resolved",
    { comment_ids: [99] },
    true,
  ],
  [
    "resolved spec paths",
    "spec_comments_resolved",
    { comment_ids: [99], paths: ["design.md"] },
    true,
  ],
  [
    "hidden spec annotations",
    "spec_comments_resolved",
    { comment_ids: [99], via: "hide" },
    false,
  ],
  ["blocked endpoint", "block_added", edge, true],
  ["blocker endpoint", "block_removed", { ...edge, role: "blocker" }, true],
  ["new kinds excluded", "future_event", {}, false],
  ["constructor kind excluded", "constructor", {}, false],
  ["prototype kind excluded", "__proto__", {}, false],
  ["toString kind excluded", "toString", {}, false],
  ["reference", "referenced", {}, false],
  ["cross reference", "cross_referenced", {}, false],
  ["automatic clear", "block_cleared", edge, false],
  ["automatic reblock", "block_reblocked", edge, false],
  ["delete", "deleted", {}, false],
  ["restore", "restored", {}, false],
  ["move in", "moved_in", {}, false],
  ["move out", "moved_out", {}, false],
  ["read marker", "read", {}, false],
  [
    "SSE pointer is not evidence",
    "updated",
    { updated_at: "2026-09-01T00:00:00Z" },
    false,
  ],
  ["comment hiding", "comment_hidden", {}, false],
  ["metadata", "metadata_changed", {}, false],
  ["unchanged title", "title_changed", { from: "same", to: "same" }, false],
  ["missing title source", "title_changed", { to: "After" }, false],
  ["null title source", "title_changed", { from: null, to: "After" }, false],
  ["no title either side", "title_changed", { from: "", to: "" }, false],
  [
    "same status id despite name change",
    "closed",
    { from, to: { ...from, name: "Renamed" } },
    false,
  ],
  [
    "empty status conversion",
    "status_changed",
    { from: null, to: null },
    false,
  ],
  ["missing status source", "status_changed", { to }, false],
  ["invalid label id", "label_added", { label: { id: "1" } }, false],
  ["invalid user", "assigned", { user: { id: 1 } }, false],
  [
    "invalid attachment",
    "attachment_added",
    { attachment: { id: 2, filename: "a", size: -1 } },
    false,
  ],
  [
    "withdrawn spec pushed again as it was",
    "spec_pushed",
    { version: 2, message: null, added: [], changed: [], removed: [] },
    true,
  ],
  ["question withdrawn", "question_withdrawn", { comment_id: 99 }, false],
  ["spec withdrawn", "spec_withdrawn", { version: 1, reason: null }, false],
  [
    "attachment deleted",
    "attachment_deleted",
    { attachment: { id: 2, filename: "a", size: 1 } },
    false,
  ],
  [
    "bad spec arrays",
    "spec_pushed",
    { version: 1, message: null, added: {}, changed: [], removed: [] },
    false,
  ],
  [
    "bad spec verdict",
    "spec_review",
    { version: 1, verdict: "unknown", comment_id: null, annotation_count: 0 },
    false,
  ],
  ["empty resolutions", "spec_comments_resolved", { comment_ids: [] }, false],
  ["bad relation role", "block_added", { ...edge, role: "unknown" }, false],
  [
    "bad relation identity",
    "block_removed",
    { ...edge, other_number: null },
    false,
  ],
  [
    "empty answers",
    "question_answered",
    { comment_id: 99, answers: [], via: "answer" },
    false,
  ],
  [
    "invalid answer array",
    "question_answered",
    { comment_id: 99, answers: {}, via: "answer" },
    false,
  ],
  [
    "input shape is not stored selection shape",
    "question_answered",
    { comment_id: 99, answers: [{ ...answer, selected: [0] }] },
    false,
  ],
  [
    "invalid selected array",
    "question_answered",
    { comment_id: 99, answers: [{ ...answer, selected: {} }] },
    false,
  ],
  [
    "invalid selection index",
    "question_answered",
    {
      comment_id: 99,
      answers: [{ ...answer, selected: [{ index: "0", label: "x" }] }],
    },
    false,
  ],
  [
    "decline cannot select",
    "question_answered",
    { comment_id: 99, answers: [{ ...answer, declined: true }], via: "answer" },
    false,
  ],
  [
    "empty non-decline",
    "question_answered",
    {
      comment_id: 99,
      answers: [{ ...decline, declined: false }],
      via: "answer",
    },
    false,
  ],
  [
    "invalid key",
    "question_answered",
    { comment_id: 99, answers: [{ ...answer, key: "_bad" }] },
    false,
  ],
  [
    "unknown marker",
    "question_answered",
    { comment_id: 99, answers: [answer], via: "future" },
    false,
  ],
  [
    "null marker is not absent",
    "question_answered",
    { comment_id: 99, answers: [answer], via: null },
    false,
  ],
  [
    "strict payload",
    "question_answered",
    { comment_id: 99, answers: [answer], surprise: true },
    false,
  ],
  [
    "strict answer",
    "question_answered",
    { comment_id: 99, answers: [{ ...answer, surprise: true }] },
    false,
  ],
  ["non-object payload", "opened", [], false],
  ["null payload", "opened", null, false],
];

describe("what counts as activity", () => {
  it.each(cases)("%s", (_name, type, payload, expected) => {
    expect(countsAsActivity(type, stored(payload))).toBe(expected);
  });

  it.each([
    [
      "hidden question",
      "question_answered",
      { comment_id: 99, answers: [decline], via: "hide" },
      false,
    ],
    [
      "legacy decline",
      "question_answered",
      { comment_id: 99, answers: [decline] },
      false,
    ],
    [
      "hidden spec resolution",
      "spec_comments_resolved",
      { comment_ids: [99], via: "hide" },
      false,
    ],
    ["same title", "title_changed", { from: "same", to: "same" }, false],
    ["first title", "title_changed", { from: "", to: "After" }, false],
    ["title taken away", "title_changed", { from: "Before", to: "" }, false],
    ["null title source", "title_changed", { from: null, to: "a" }, true],
    ["same status", "status_changed", { from, to: from }, false],
    [
      "empty spec diff",
      "spec_pushed",
      { version: 1, message: null, added: [], changed: [], removed: [] },
      false,
    ],
    [
      "empty spec resolution",
      "spec_comments_resolved",
      { comment_ids: [] },
      false,
    ],
    ["unallowlisted", "future_event", null, false],
    ["constructor kind", "constructor", null, false],
    ["prototype kind", "__proto__", null, false],
    ["toString kind", "toString", null, false],
    ["valid allowed payload", "opened", {}, false],
    ["invalid allowed payload", "opened", null, true],
    [
      "invalid question marker",
      "question_answered",
      { comment_id: 99, answers: [answer], via: "unknown" },
      true,
    ],
    [
      "invalid stored answer",
      "question_answered",
      { comment_id: 99, answers: [{ ...answer, selected: [0] }] },
      true,
    ],
    ["invalid title", "title_changed", { to: "After" }, true],
    [
      "invalid spec array",
      "spec_pushed",
      { version: 1, message: null, added: {}, changed: [], removed: [] },
      true,
    ],
    [
      "invalid spec marker",
      "spec_comments_resolved",
      { comment_ids: [99], via: "unknown" },
      true,
    ],
  ] as [string, string, unknown, boolean][])(
    "diagnostics distinguish %s",
    (_name, type, payload, expected) => {
      expect(judgeActivity(type, stored(payload)) === "malformed").toBe(
        expected,
      );
    },
  );

  // Each kind's own rule, well formed and not, so that no kind can lose its
  // rule and still pass.
  it.each([
    ["opened", {}, { status: to }],
    ["closed", { from, to }, { from, to: { id: 2 } }],
    ["reopened", { from: to, to: from }, { from: to }],
    ["status_changed", { from, to }, { from: 1, to }],
    ["title_changed", { from: "a", to: "b" }, { from: "a", to: 2 }],
    ["label_added", { label: { id: 1 } }, { label: { id: 1, color: 2 } }],
    ["label_removed", { label: { id: 1 } }, { label: { id: 1, name: "" } }],
    ["assigned", { user: { id: 1, login: "a" } }, { user: { login: "a" } }],
    ["unassigned", { user: { id: 1, login: "a" } }, { user: null }],
    [
      "attachment_added",
      { attachment: { id: 1, filename: "a", size: 0 } },
      { attachment: { id: 1, filename: "a", size: 0.5 } },
    ],
    [
      "question_answered",
      { comment_id: 1, answers: [answer], via: "answer" },
      { comment_id: 0, answers: [answer], via: "answer" },
    ],
    [
      "spec_pushed",
      { version: 1, message: "", added: ["a"], changed: [], removed: [] },
      { version: 1, message: "", added: ["a"], changed: [2], removed: [] },
    ],
    [
      "spec_review",
      { version: 1, verdict: "comment", comment_id: 3, annotation_count: 1 },
      { version: 1, verdict: "comment", annotation_count: 1 },
    ],
    [
      "spec_comments_resolved",
      { comment_ids: [1] },
      { comment_ids: [1], paths: [1] },
    ],
    ["block_added", edge, { ...edge, edge_id: 0 }],
    ["block_removed", edge, { ...edge, other_project_id: 1.5 }],
  ])("takes a %s and refuses a broken one", (type, right, wrong) => {
    expect(judgeActivity(type, stored(right))).toBe("counts");
    expect(judgeActivity(type, stored(wrong))).toBe("malformed");
  });

  it.each([
    ["the other end's edge", "block_removed", edge, 3],
    ["this end's", "block_removed", { ...edge, from_here: true }, null],
    ["not marked as this end's", "block_removed", { ...edge, from_here: 0 }, 3],
    ["an edge declared", "block_added", edge, null],
    ["anything else", "opened", { other_project_id: 3 }, null],
  ])("keeps the author of %s to its readers", (_name, type, payload, kept) => {
    expect(authorKeptTo(type, stored(payload))).toBe(kept);
  });
});
