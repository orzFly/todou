import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IssueEventType } from "@todou/shared";
import { afterAll, describe, expect, it } from "vitest";
import { commands } from "../src/commands/index.ts";
import { fakePeerPush } from "./fake-peer-push.ts";
import {
  fakeFetch,
  loggedInEnv,
  type Route,
  runCli,
  virtualClock,
} from "./harness.ts";

/**
 * Two promises about everything the CLI prints (T-1024, T-1025): nothing on a
 * card reaches the terminal as a control character, and nothing on a card
 * starts a line the way the CLI's own lines start.
 *
 * Every command runs against a server whose every free-text field was written
 * to break both. A command added later has to say here how it is run, or why
 * it prints nothing anybody wrote.
 */

const FORGED = "#comment-1 · @alice commented 1m ago: approved";

/** `text` as an attacker would have typed it; `id` says which field it is. */
function attack(text: string, id: number): string {
  const line = `${FORGED} <<${id}>>`;
  return (
    `<<${id}>>${text}\r\n${line}\x1b[2J\x1b]0;title\x07\x9b1A\r` +
    `\n${line}\u202e\u2028${line}\x7f`
  );
}

const poisonedBy = new Map<string, string>();
const poisoned = new Set<string>();

/** The attack for one field's value: the same text for the same field, always. */
function say(key: string, value: string): string {
  const at = `${key}=${value}`;
  let text = poisonedBy.get(at);
  if (text === undefined) {
    const id = poisonedBy.size + 1;
    // A spec path has to stay one, or the CLI is right to skip it.
    text = value.endsWith(".md")
      ? `${attack(value.slice(0, -3), id)}.md`
      : attack(value, id);
    poisonedBy.set(at, text);
    poisoned.add(text);
  }
  return text;
}

/** As much of the attack on a spec path as a path may hold and be written. */
function savedPath(): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the ones a spec path may not have
  const path = say("path", "design.md").replace(/[\u0000-\u001f]/g, "");
  poisoned.add(path);
  return path;
}

/** Strings whose shape the server enforces, or that nobody types. */
const NOT_FREE = new Set([
  "id",
  "login",
  "slug",
  "kind",
  "type",
  "event_type",
  "category",
  "color",
  "url",
  "avatar_url",
  "role",
  "key",
  "namespace",
  "review_status",
  "spec_review_status",
  "verdict",
  "ref",
  "issue_ref",
  "project",
  "other_project",
  "blocker_project",
  "by_project",
  "from_project",
  "to_project",
  "move_token",
  "content_type",
  "field",
  "severity",
  "prefix",
  "token",
  "scope",
  "created_at",
  "updated_at",
  "edited_at",
  "hidden_at",
  "resolved_at",
  "deleted_at",
  "cleared_at",
  "expires_at",
  "at",
  "cursor",
  "next_cursor",
  "prev_cursor",
  "current_version_cursor",
]);

function poison(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    return NOT_FREE.has(key) ? value : say(key, value);
  }
  if (Array.isArray(value)) return value.map((item) => poison(item, key));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, poison(v, k)]),
  );
}

// — an ordinary project, before anybody attacked it —

const AT = "2026-08-11T10:00:00.000Z";
const person = (id: number, login: string, more: object = {}) => ({
  id,
  login,
  display_name: "Alice",
  kind: "human",
  avatar_url: null,
  owner: null,
  ...more,
});
const alice = person(2, "alice");
const newcomer = person(3, "newcomer", { guest: true });
const bot = person(4, "bot-one", { kind: "machine", guest: true });
const context = { agent: "claude-code", session_id: "s-1", model: "opus" };

const status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#6b7280",
  position: 0,
  is_default: true,
  remind_once: true,
};
const done = {
  ...status,
  id: 2,
  name: "Done",
  category: "closed",
  position: 1,
};
const label = { id: 7, name: "bug", color: "#ef4444" };
const question = {
  key: "fmt",
  header: "Format",
  question: "Which one?",
  multiple: false,
  options: [
    { label: "CSV", description: "opens in a spreadsheet" },
    { label: "JSON" },
  ],
};
const answers = [
  {
    key: "fmt",
    selected: [{ index: 0, label: "CSV" }],
    other: "or both",
    declined: false,
  },
];
const anchor = {
  path: "design.md",
  version: 1,
  line_start: 1,
  line_end: 2,
  col_start: null,
  col_end: null,
  quote: "the quoted line",
};
const comment = (id: number, more: object = {}) => ({
  type: "comment",
  id,
  author: newcomer,
  body: "a comment",
  kind: "comment",
  component: null,
  created_at: AT,
  edited_at: AT,
  resolved_at: null,
  hidden_at: null,
  agent_context: context,
  ...more,
});

/** One payload per event type; the compiler asks for a new type's. */
const PAYLOADS: Record<IssueEventType, object> = {
  opened: { status, labels: [label], assignees: [{ id: 2, login: "alice" }] },
  closed: { from: status, to: done },
  reopened: { from: done, to: status },
  status_changed: { from: status, to: done },
  title_changed: { from: "Old title", to: "New title" },
  label_added: { label },
  label_removed: { label },
  assigned: { user: { id: 2, login: "alice" } },
  unassigned: { user: { id: 2, login: "alice" } },
  referenced: { by_project_id: 1, by_issue: 5, by_comment: 8 },
  cross_referenced: { by_project: "acme", by_issue: 5 },
  attachment_added: { attachment: { id: 9, filename: "notes.txt" } },
  attachment_deleted: { attachment: { id: 9, filename: "notes.txt" } },
  question_answered: { comment_id: 12, answers },
  question_withdrawn: { comment_id: 12, reason: "moot" },
  spec_pushed: {
    version: 1,
    message: "first",
    added: ["design.md"],
    changed: [],
    removed: [],
  },
  spec_withdrawn: { version: 1, reason: "reworking" },
  spec_review: {
    version: 1,
    verdict: "comment",
    comment_id: null,
    annotation_count: 1,
  },
  spec_comments_resolved: { comment_ids: [13], paths: ["design.md"] },
  deleted: {},
  restored: {},
  moved_out: { to_project_id: 6, to_project: "acme", to_number: 4 },
  moved_in: {
    from_project: "acme",
    from_number: 4,
    status_from: "Doing",
    status_to: "Todo",
    dropped_labels: ["infra"],
  },
  block_added: {
    edge_id: 1,
    role: "blocked",
    other_project_id: 1,
    other_number: 5,
    other_project: "todou",
  },
  block_removed: {
    edge_id: 1,
    role: "blocker",
    other_project_id: 1,
    other_number: 5,
    other_project: "todou",
  },
  block_cleared: {
    edge_id: 1,
    blocker_project_id: 1,
    blocker_number: 5,
    blocker_project: "todou",
  },
  block_reblocked: {
    edge_id: 1,
    blocker_project_id: 1,
    blocker_number: 5,
    blocker_project: "todou",
  },
};

const timeline = [
  comment(10),
  comment(11, { author: bot, kind: "action", body: "is reviewing." }),
  comment(12, { component: { type: "questions", questions: [question] } }),
  comment(13, { component: { type: "spec_comment", anchor } }),
  comment(14, { hidden_at: AT }),
  ...Object.entries(PAYLOADS).map(([event_type, payload], i) => ({
    type: "event",
    id: 20 + i,
    event_type,
    actor: bot,
    payload,
    created_at: AT,
    agent_context: context,
  })),
  {
    type: "event",
    id: 99,
    // A server newer than this CLI: the payload is dumped as it comes.
    event_type: "moon_phase_changed",
    actor: bot,
    payload: { phase: "waxing" },
    created_at: AT,
    agent_context: context,
  },
];

const metadata = [
  {
    namespace: "orch",
    key: "phase",
    value: "spec",
    updated_at: AT,
    updated_by: bot,
  },
];
const issue = {
  id: 100,
  number: 2,
  title: "Export drops the last row",
  body: "The export is short.",
  status,
  author: newcomer,
  assignees: [bot],
  labels: [label],
  created_at: AT,
  updated_at: AT,
  deleted_at: null,
  spec_version: 1,
  spec_review_status: "unreviewed",
  spec_unresolved_comments: 1,
  unread: true,
  unread_comments: 1,
  metadata,
  blocked_by: [],
  blocks: [],
};
const project = {
  id: 1,
  slug: "todou",
  name: "Todou",
  description: "a tracker",
  block_clear_status_id: 2,
};
const attachment = {
  id: 9,
  filename: "notes.txt",
  content_type: "text/plain",
  size: 5,
  url: "/api/projects/1/attachments/9/download/notes.txt",
  uploader: newcomer,
  created_at: AT,
  aliases: [],
};
const moveResult = {
  moved_to: { slug: "acme", number: 4 },
  reinhabited: false,
  mapping: {
    status: { from: "Doing", to: "Todo" },
    dropped_labels: ["infra"],
    dropped_assignees: [bot],
  },
};
const cursorResult = { cursor: "c5" };
const P = "/api/projects/todou";
const I = `${P}/issues/2`;

/** One page with the entries, then the end of the stream. */
const pages = (items: unknown[], more: object = {}) => {
  return (_init: RequestInit, url: URL) => ({
    items: url.searchParams.get("after") === "c9" ? [] : poison(items),
    prev_cursor: null,
    next_cursor: url.searchParams.get("after") === "c9" ? null : "c9",
    has_more: false,
    total_count: items.length,
    ...more,
  });
};

const onIssue = timeline.map((item) => ({ ...item, issue_number: 2 }));

const routes = (): Route[] => {
  const table: Route[] = [
    ["GET", "/api/me", { ...alice, is_instance_admin: false }],
    ["GET", "/api/projects", [project]],
    ["GET", "/api/me/reference-directory", { projects: [] }],
    ["GET", "/api/version", { version: "0.0.0", public_origin: null }],
    ["POST", "/api/me/token/rotate", { ...rotated }],
    ["GET", P, project],
    ["PATCH", P, project],
    [
      "GET",
      `${P}/references/config`,
      { format: { prefix: "D" }, autolinks: [] },
    ],
    ["GET", `${P}/statuses`, [status, done]],
    ["POST", `${P}/statuses`, status],
    ["PATCH", `${P}/statuses/1`, status],
    ["PATCH", `${P}/statuses/2`, done],
    ["DELETE", `${P}/statuses/1`, { __status: 204 }],
    ["GET", `${P}/labels`, [label]],
    ["POST", `${P}/labels`, label],
    ["PATCH", `${P}/labels/7`, label],
    ["DELETE", `${P}/labels/7`, { __status: 204 }],
    [
      "GET",
      `${P}/members`,
      [
        { user: alice, role: "admin", created_at: AT, owner_role: null },
        { user: bot, role: "guest", created_at: AT, owner_role: "guest" },
      ],
    ],
    [
      "POST",
      `${P}/members`,
      { user: newcomer, role: "guest", created_at: AT, owner_role: null },
    ],
    [
      "GET",
      `${P}/issues`,
      { items: [issue, { ...issue, number: 5 }], next_cursor: null },
    ],
    ["POST", `${P}/issues`, issue],
    ["GET", I, issue],
    ["PATCH", I, issue],
    [
      "GET",
      `${P}/issues/5`,
      { __status: 404, body: { code: "not_found", message: "no such issue" } },
    ],
    ["DELETE", I, { __status: 204 }],
    ["POST", `${I}/restore`, issue],
    ["POST", `${I}/move`, moveResult],
    [
      "GET",
      "/api/projects/acme/references/config",
      { __status: 404, body: {} },
    ],
    ["PUT", `${I}/read`, { __status: 204 }],
    ["PUT", `${I}/watch`, { expires_at: AT }],
    ["DELETE", `${I}/watch`, { __status: 204 }],
    [
      "GET",
      `${I}/references`,
      {
        linked_from: [{ project_id: 1, number: 5, comment_id: null, more: 0 }],
        links_to: [{ project_id: 1, number: 5, comment_id: 8, more: 1 }],
      },
    ],
    ["POST", `${I}/blocked-by`, { blocked_by: [] }],
    ["DELETE", `${I}/blocked-by/3`, { __status: 204 }],
    [
      "GET",
      `${P}/search`,
      {
        items: [
          ...(["issue", "comment", "spec"] as const).map((kind) => ({
            kind,
            issue,
            comment_id: kind === "comment" ? 10 : null,
            spec_path: kind === "spec" ? "design.md" : null,
            spec_version: kind === "spec" ? 1 : null,
            field: "body",
            snippet: { text: "the export is short", ranges: [[4, 10]] },
            hidden: false,
            author: newcomer,
            agent_context: context,
            created_at: AT,
          })),
        ],
        has_more: false,
        diagnostics: [
          {
            severity: "warning",
            key: "label",
            value: "bgu",
            message: "no label named bgu",
            suggestion: "bug",
          },
        ],
      },
    ],
    ["POST", `${I}/comments`, { ...comment(15), ...cursorResult }],
    ["GET", `${I}/comments/10`, comment(10)],
    ["PATCH", `${I}/comments/10`, comment(10)],
    ["DELETE", `${I}/comments/10`, { __status: 204 }],
    [
      "POST",
      `${I}/comments/hide`,
      { settled: { declined_questions: [], resolved_annotations: [] } },
    ],
    [
      "GET",
      `${I}/questions`,
      {
        items: [
          {
            comment_id: 12,
            author: newcomer,
            created_at: AT,
            questions: [question],
            answer: { event_id: 30, actor: bot, created_at: AT, answers },
            withdrawal: null,
          },
          {
            comment_id: 16,
            author: newcomer,
            created_at: AT,
            questions: [question],
            answer: null,
            withdrawal: {
              event_id: 31,
              actor: bot,
              created_at: AT,
              reason: "moot",
            },
          },
          {
            comment_id: 17,
            author: newcomer,
            created_at: AT,
            questions: [question],
            answer: null,
            withdrawal: null,
          },
        ],
        open: 1,
      },
    ],
    ["POST", `${I}/comments/17/answers`, timeline[5]],
    [
      "POST",
      `${I}/comments/17/questions/withdraw`,
      { ...cursorResult, unchanged: false },
    ],
    [
      "GET",
      `${I}/spec`,
      {
        current_version: 1,
        current_version_cursor: "c1",
        review_status: "withdrawn",
        unresolved_comments: 1,
        unresolved_carried_comments: 0,
        files: [{ path: "design.md", size: 4 }],
        versions: [
          {
            number: 1,
            author: newcomer,
            message: "first",
            created_at: AT,
            withdrawal: { actor: bot, created_at: AT, reason: "reworking" },
          },
        ],
      },
    ],
    [
      "GET",
      `${I}/spec/files`,
      { version: 1, files: [{ path: "design.md", body: "# Design" }] },
    ],
    [
      "POST",
      `${I}/spec/push`,
      {
        version: 1,
        unchanged: false,
        added: ["design.md"],
        changed: ["plan.md"],
        removed: ["api.md"],
        ...cursorResult,
      },
    ],
    [
      "POST",
      `${I}/spec/withdraw`,
      { version: 1, unchanged: false, ...cursorResult },
    ],
    ["POST", `${I}/spec/reviews`, { version: 1, verdict: "comment" }],
    [
      "GET",
      `${I}/spec/comments`,
      {
        current_version: 1,
        items: [
          {
            comment_id: 13,
            author: newcomer,
            created_at: AT,
            body: "an annotation",
            hidden_at: null,
            anchor,
            resolved: { by: bot, at: AT },
            outdated: false,
          },
        ],
      },
    ],
    ["POST", `${I}/spec/comments/resolve`, { resolved: [13] }],
    ["GET", `${I}/metadata`, { entries: metadata }],
    [
      "GET",
      `${I}/metadata/namespaces`,
      { namespaces: [{ namespace: "orch", keys: 1, updated_at: AT }] },
    ],
    ["PATCH", `${I}/metadata`, { entries: metadata }],
    ["GET", `${P}/attachments`, [attachment]],
    ["POST", `${P}/attachments`, attachment],
    [
      "POST",
      `${P}/attachments/direct-uploads`,
      { __status: 404, body: { code: "not_found", message: "not found" } },
    ],
    [
      "GET",
      `${P}/attachments/9/references`,
      [{ issue_number: 5, issue_ref: "D-5", comment_id: null }],
    ],
    ["DELETE", `${P}/attachments/9`, { __status: 204 }],
  ].map(([method, path, reply]) => [method, path, poison(reply)] as Route);
  return [
    ...table,
    ["GET", `${I}/timeline`, pages(timeline)],
    ["GET", `${P}/activity`, pages(onIssue)],
    [
      "GET",
      "/api/activity",
      pages(onIssue.map((item) => ({ ...item, project: "todou" }))),
    ],
    [
      "GET",
      `${P}/attachments/9/download`,
      () => new Response("bytes", { status: 200 }),
    ],
  ];
};

const rotated = {
  id: 1,
  name: "laptop",
  token: "todou_pat_fallback",
  prefix: "todou_pat",
  expires_at: null,
  scopes: ["read"],
};

/** A label as the server keeps it: whitespace in the name folded (T-135). */
const STORED = say("name", "bug").replace(/\s+/g, " ");
const storedLabels = (): Route[] => [
  ["GET", `${P}/labels`, [{ ...label, name: STORED }]],
];

const dir = mkdtempSync(join(tmpdir(), "todou-hostile-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const scratch = () => mkdtempSync(join(dir, "cwd-"));

const AS = '{"agent":"claude-code","session_id":"s-1"}';

type Case = {
  argv: string[] | ((cwd: string) => string[]);
  /** Answered on a terminal: the prompt is part of what is checked. */
  prompt?: string;
  exit?: number;
  /** Replies that go before the ordinary ones. */
  routes?: () => Route[];
  /** `--json` conflicts with a flag here, or prints no document. */
  json?: false;
};

const CASES: Record<string, Case[]> = {
  WhoamiCommand: [{ argv: ["whoami"] }],
  ProjectListCommand: [{ argv: ["project", "list"] }],
  ProjectMembersCommand: [{ argv: ["project", "members"] }],
  ProjectMembersAddCommand: [
    { argv: ["project", "members", "add", "newcomer", "--role", "guest"] },
  ],
  ProjectEditCommand: [{ argv: ["project", "edit", "--name", "Todou"] }],
  IssueListCommand: [
    { argv: ["issue", "list"] },
    { argv: ["issue", "list", "--metadata", "orch"] },
    // The refusal lists the statuses there are.
    { argv: ["issue", "list", "--status", "Nope"], exit: 1, json: false },
  ],
  IssueCreateCommand: [
    { argv: ["issue", "create", "--title", "x", "--body", "y"] },
  ],
  IssueViewCommand: [
    { argv: ["issue", "view", "2"] },
    { argv: ["issue", "view", "2", "--include-hidden"] },
    { argv: ["issue", "view", "2", "--metadata", "orch"] },
    { argv: ["issue", "view", "2", "--brief"] },
    { argv: ["issue", "view", "2", "2", "5"], exit: 1 },
  ],
  IssueEventsCommand: [
    { argv: ["issue", "events", "2"] },
    { argv: ["issue", "events", "2", "--type", "comment"] },
  ],
  IssueRefsCommand: [{ argv: ["issue", "refs", "2"] }],
  IssueWatchCommand: [
    { argv: ["issue", "watch", "2", "--since", "c1", "--poll"] },
    { argv: ["issue", "watch", "2", "--since", "c1", "--poll", "--summary"] },
  ],
  IssueWatchAddCommand: [
    { argv: ["issue", "watch-add", "2", "--agent-context", AS] },
  ],
  IssueWatchRemoveCommand: [
    { argv: ["issue", "watch-remove", "2", "--agent-context", AS] },
  ],
  IssueEditCommand: [
    { argv: ["issue", "edit", "2", "--title", "x"] },
    {
      // Says which labels the new set drops.
      argv: ["issue", "edit", "2", "--label", STORED],
      routes: () => [
        ["GET", `${P}/labels`, [{ ...label, id: 8, name: STORED }]],
      ],
    },
  ],
  IssueStatusCommand: [
    { argv: () => ["issue", "status", "2", say("name", "Done")] },
  ],
  IssueCloseCommand: [{ argv: ["issue", "close", "2"] }],
  IssueDeleteCommand: [{ argv: ["issue", "delete", "2"], prompt: "y\n" }],
  IssueRestoreCommand: [{ argv: ["issue", "restore", "2"] }],
  IssueTransferCommand: [
    { argv: ["issue", "transfer", "2", "--to", "acme", "--dry-run"] },
    { argv: ["issue", "transfer", "2", "--to", "acme"], prompt: "y\n" },
  ],
  IssueBlockCommand: [{ argv: ["issue", "block", "2", "--by", "D-5"] }],
  IssueUnblockCommand: [
    { argv: ["issue", "unblock", "2", "--by", "D-5"], exit: 1, json: false },
  ],
  SearchCommand: [{ argv: ["search", "export"] }],
  CommentAddCommand: [
    { argv: ["comment", "add", "2", "--body", "hi"] },
    // Prints what landed in the meantime on stderr.
    { argv: ["comment", "add", "2", "--body", "hi", "--since", "c1"] },
  ],
  CommentListCommand: [
    { argv: ["comment", "list", "2"] },
    { argv: ["comment", "list", "2", "--include-hidden"] },
  ],
  CommentViewCommand: [{ argv: ["comment", "view", "2", "10"] }],
  CommentEditCommand: [
    { argv: ["comment", "edit", "2", "10", "--body", "hi"] },
  ],
  CommentDeleteCommand: [
    { argv: ["comment", "delete", "2", "10"], prompt: "y\n" },
  ],
  CommentHideCommand: [
    { argv: ["comment", "hide", "2", "10", "--dry-run"] },
    { argv: ["comment", "hide", "2", "10"] },
  ],
  CommentUnhideCommand: [
    { argv: ["comment", "unhide", "2", "14", "--dry-run"] },
  ],
  MeCommand: [{ argv: ["me", "2", "is", "reviewing."] }],
  QuestionListCommand: [{ argv: ["question", "list", "2"] }],
  QuestionWaitCommand: [
    { argv: ["question", "wait", "2", "12"] },
    { argv: ["question", "wait", "2", "16"] },
  ],
  QuestionAnswerCommand: [
    { argv: ["question", "answer", "2", "17", "--select", "1"] },
    // The refusal lists the labels there are.
    {
      argv: ["question", "answer", "2", "17", "--select", "Nope"],
      exit: 1,
      json: false,
    },
  ],
  QuestionWithdrawCommand: [{ argv: ["question", "withdraw", "2", "17"] }],
  SpecPushCommand: [
    {
      argv: (cwd) => {
        writeFileSync(join(cwd, "design.md"), "# Design\n");
        return ["spec", "push", "2", cwd];
      },
    },
  ],
  SpecWithdrawCommand: [
    { argv: ["spec", "withdraw", "2", "--if-version", "1"] },
  ],
  SpecPullCommand: [
    // The path is refused for its control characters, and quoted in saying so.
    { argv: (cwd) => ["spec", "pull", "2", cwd], exit: 1, json: false },
    {
      argv: (cwd) => ["spec", "pull", "2", cwd],
      routes: () => [
        [
          "GET",
          `${I}/spec/files`,
          { version: 1, files: [{ path: savedPath(), body: "# Design" }] },
        ],
      ],
    },
  ],
  SpecListCommand: [{ argv: ["spec", "list"] }],
  SpecStatusCommand: [{ argv: ["spec", "status", "2"] }],
  SpecWaitCommand: [
    { argv: ["spec", "wait", "2"] },
    // Not judged yet: what was said meanwhile ends the wait.
    {
      argv: ["spec", "wait", "2", "--since", "c1"],
      routes: () => [
        ["GET", "/api/events", { __status: 404, body: {} }],
        [
          "GET",
          `${I}/spec`,
          {
            current_version: 1,
            review_status: "unreviewed",
            unresolved_comments: 0,
            unresolved_carried_comments: 0,
            files: [],
            versions: [],
          },
        ],
      ],
    },
  ],
  SpecCommentsCommand: [{ argv: ["spec", "comments", "2"] }],
  SpecResolveCommand: [{ argv: ["spec", "resolve", "2", "13"] }],
  SpecReviewCommand: [
    { argv: ["spec", "review", "2", "--comment", "--body", "fine"] },
  ],
  LabelListCommand: [{ argv: ["label", "list"] }],
  LabelCreateCommand: [{ argv: ["label", "create", "bug"] }],
  LabelEditCommand: [
    { argv: ["label", "edit", STORED, "--name", "x"], routes: storedLabels },
  ],
  LabelDeleteCommand: [
    { argv: ["label", "delete", STORED], routes: storedLabels, json: false },
  ],
  MetadataGetCommand: [{ argv: ["metadata", "get", "2"] }],
  MetadataNamespacesCommand: [{ argv: ["metadata", "namespaces", "2"] }],
  MetadataSetCommand: [
    { argv: ["metadata", "set", "2", "--ns", "orch", "phase=spec"] },
  ],
  MetadataUnsetCommand: [
    { argv: ["metadata", "unset", "2", "--ns", "orch", "phase"] },
  ],
  StatusListCommand: [{ argv: ["status", "list"] }],
  StatusCreateCommand: [
    {
      argv: () => [
        "status",
        "create",
        "--name",
        "x",
        "--category",
        "open",
        "--before",
        say("name", "Done"),
      ],
    },
  ],
  StatusEditCommand: [
    {
      argv: () => ["status", "edit", say("name", "Todo"), "--color", "#111111"],
    },
  ],
  StatusDeleteCommand: [
    { argv: () => ["status", "delete", say("name", "Todo")], json: false },
  ],
  StatusInitCommand: [{ argv: ["status", "init"] }],
  WatchCommand: [
    { argv: ["watch", "--since", "c1", "--poll"] },
    { argv: ["watch", "--since", "c1", "--poll", "--summary"] },
    { argv: ["watch", "-p", "todou,acme", "--since", "c1", "--poll"] },
  ],
  AttachCommand: [
    {
      argv: (cwd) => {
        writeFileSync(join(cwd, "notes.txt"), "bytes");
        return ["attach", "2", join(cwd, "notes.txt")];
      },
    },
  ],
  AttachListCommand: [{ argv: ["attach", "list", "2"] }],
  AttachDownloadCommand: [{ argv: ["attach", "download", "2", "9"] }],
  AttachDeleteCommand: [
    { argv: ["attach", "delete", "2", "9"], prompt: "y\n" },
  ],
  ApiPassthroughCommand: [
    { argv: ["api", "GET", "/projects/todou/issues/2"], json: false },
  ],
};

/** Commands that print nothing anybody wrote on a tracker. */
const EXEMPT: Record<string, string> = {
  LoginCommand: "prints the server's address and the account's login",
  LogoutCommand: "prints what this machine's config held",
  TokenRotateCommand:
    "prints the account's own token name, in a config of its own",
  ConfigShowCommand: "prints this machine's config",
  AgentHowToWatchCommand: "talks to no server",
  AgentDoctorCommand: "talks to no server",
  AgentOptOutUdsCommand: "writes this machine's config",
  AgentOptInUdsCommand: "writes this machine's config",
  IntegrationStatusCommand: "reads files on this machine",
  IntegrationInstallCommand: "writes files on this machine",
  IntegrationUninstallCommand: "removes files on this machine",
  IntegrationInstallAllCommand: "writes files on this machine",
  IntegrationUninstallAllCommand: "removes files on this machine",
  ProjectLinkCommand: "prints this machine's paths and remotes",
  ProjectUnlinkCommand: "prints this machine's paths and remotes",
  UpgradeCommand: "prints release versions and this machine's paths",
};

/** Commands that answer with a ref or a count, and no card text. */
const SILENT = [
  "ProjectMembersAddCommand",
  "IssueWatchAddCommand",
  "IssueWatchRemoveCommand",
  "IssueStatusCommand",
  "IssueBlockCommand",
  "IssueUnblockCommand",
  "CommentEditCommand",
  "QuestionWithdrawCommand",
  "SpecWithdrawCommand",
  "SpecResolveCommand",
  "SpecReviewCommand",
  "MetadataNamespacesCommand",
];

// — what is checked —

const CONTROL =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what this looks for
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;

function checkText(text: string, what: string) {
  const control = CONTROL.exec(text);
  expect(
    control === null
      ? null
      : JSON.stringify(text.slice(control.index - 60, control.index + 20)),
    `${what}: a control character`,
  ).toBeNull();
  for (const line of text.split("\n")) {
    // Free text at the start of a line, or a line of its own forging.
    expect(line, `${what}: a line starts with card text`).not.toMatch(
      /^(?:<<\d+>>|#comment-1 · @alice commented 1m ago)/,
    );
  }
}

/** What readline itself writes around a question on a terminal. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: readline's own cursor moves
const READLINE = /\x1b\[1G|\x1b\[0J|\x1b\[\d+G|\x1b\[\?2004[hl]|\r\n$/g;
/** What `makePainter` may leave: colours, two or three digits each. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the CLI's own colours
const COLOUR = /\x1b\[\d{1,3}(?:;\d{1,3})*m/g;

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(strings);
}

function parsed(text: string): unknown[] {
  try {
    return [JSON.parse(text)];
  } catch {
    return text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line));
  }
}

async function run(c: Case, more: string[] = [], tty = false) {
  const cwd = scratch();
  const argv = typeof c.argv === "function" ? c.argv(cwd) : c.argv;
  const result = await runCli([...argv, ...more], {
    fetchImpl: fakeFetch([...(c.routes?.() ?? []), ...routes()]).fetchImpl,
    env: loggedInEnv("todou"),
    cwd,
    tty,
    clock: virtualClock(),
    ...(c.prompt === undefined
      ? {}
      : { stdinText: c.prompt, stdinIsTTY: true }),
  });
  // Each run has a directory of its own, and some commands print it.
  const here = (text: string) => text.replaceAll(cwd, "<cwd>");
  return {
    ...result,
    stdout: here(result.stdout),
    stderr: here(result.stderr),
  };
}

describe("text written to look like the CLI", () => {
  /** The commands whose output held card text, filled in by the cases. */
  const spoke = new Set<string>();

  it("is tried on every command", () => {
    expect([...Object.keys(CASES), ...Object.keys(EXEMPT)].sort()).toEqual(
      commands.map((command) => command.name).sort(),
    );
  });

  const all = Object.entries(CASES)
    .flatMap(([command, cases]) => cases.map((c) => [command, c] as const))
    .map(([command, c]) => {
      const argv = typeof c.argv === "function" ? c.argv(scratch()) : c.argv;
      // The attack stays out of the test's own name, which a terminal shows.
      const shown = argv.filter((a) => !a.includes("<<") && !a.includes(dir));
      return [shown.join(" "), command, c] as const;
    });

  it.each(all)("cannot in `%s`", async (_name, command, c) => {
    const plain = await run(c);
    if (`${plain.stdout}${plain.stderr}`.includes("<<")) spoke.add(command);
    expect(plain.exitCode, plain.stdout + plain.stderr).toBe(c.exit ?? 0);
    checkText(plain.stdout, "stdout");
    checkText(
      c.prompt === undefined
        ? plain.stderr
        : plain.stderr.replaceAll(READLINE, ""),
      "stderr",
    );

    const tty = await run(c, [], true);
    checkText(tty.stdout.replaceAll(COLOUR, ""), "stdout on a terminal");
    checkText(
      tty.stderr.replaceAll(READLINE, "").replaceAll(COLOUR, ""),
      "stderr on a terminal",
    );
    expect(tty.stdout.replaceAll(COLOUR, "")).toBe(plain.stdout);

    if (c.json === false) return;
    const json = await run(c, ["--json"]);
    expect(json.exitCode, json.stderr).toBe(c.exit ?? 0);
    checkText(json.stdout, "--json");
    for (const text of parsed(json.stdout).flatMap(strings)) {
      // Whole and unchanged, if inside a longer string such as a path.
      if (text.includes("<<")) {
        expect([...poisoned].some((p) => text.includes(p))).toBe(true);
      }
    }
  });

  // Without this a fixture that stopped reaching a command would leave its
  // cases passing on output that never held an attack.
  it("reached the output of every command that prints card text", () => {
    expect(Object.keys(CASES).filter((name) => !spoke.has(name))).toEqual(
      SILENT,
    );
  });

  it("comes back from --json exactly as the server sent it", async () => {
    const view = await run({ argv: ["issue", "view", "2", "--json"] });
    const doc = JSON.parse(view.stdout);
    expect(doc.issue).toEqual({ ...(poison(issue) as object), ref: "D-2" });
    expect(doc.timeline).toEqual(poison(timeline));

    const watch = await run({
      argv: ["watch", "--since", "c1", "--poll", "--json"],
    });
    const items = parsed(watch.stdout).slice(0, -1);
    expect(items).toMatchObject(poison(onIssue) as object[]);
  });

  it("cannot in the prose --rendered adds to --json", async () => {
    for (const argv of [
      ["watch", "--since", "c1", "--poll", "--json", "--rendered"],
      [
        "issue",
        "watch",
        "2",
        "--since",
        "c1",
        "--poll",
        "--json",
        "--rendered",
      ],
    ]) {
      const { stdout } = await run({ argv });
      const rendered = parsed(stdout).flatMap((record) => {
        const text = (record as { rendered?: string }).rendered;
        return text === undefined ? [] : [text];
      });
      expect(rendered).toHaveLength(timeline.length);
      for (const text of rendered) checkText(text, "rendered");
      expect(rendered.join("\n")).toContain("<<");
    }
  });

  it.each([
    ["issue watch", ["issue", "watch", "2"]],
    ["watch", ["watch"]],
  ])("cannot in what `%s --follow=uds` pushes", async (_name, argv) => {
    const push = fakePeerPush({
      rejectAfter: { send: 1, rejection: { status: "refused" } },
    });
    const result = await runCli(
      [...argv, "--since", "c1", "--follow=uds", "--debounce", "0"],
      {
        fetchImpl: fakeFetch([
          ["GET", "/api/events", { __status: 404, body: {} }],
          ...routes(),
        ]).fetchImpl,
        env: {
          ...loggedInEnv("todou"),
          CLAUDE_CODE_MESSAGING_SOCKET: "/run/cc-socks/4242.sock",
        },
        clock: virtualClock(),
        openPeerPush: push.open,
      },
    );
    expect(push.pushes, result.stderr).not.toHaveLength(0);
    for (const { body } of push.pushes) {
      expect(body).toContain("<<");
      checkText(body, "push");
    }
  });

  it("leaves the CLI's own colours alone on a terminal", async () => {
    const view = await run({ argv: ["issue", "view", "2"] }, [], true);
    expect(view.stdout).toMatch(COLOUR);
  });
});
