/**
 * What counts as activity: the one statement of the rule, for writing, for
 * filling in and for checking alike (T-1226). Raise `INSIGHTS_VERSION` when it
 * changes, so that what is stored is worked out again.
 */
type Payload = Record<string, unknown>;
type Check = (value: unknown) => boolean;

/**
 * Why an event is or is not evidence. `excluded` ones are well formed and left
 * out on purpose: a question closed by hiding it, a title set to itself.
 * `malformed` ones are of a kind that counts, with a payload no writer of ours
 * produces; they are logged by the check, and never fail a read.
 */
export type Verdict = "counts" | "excluded" | "malformed";

const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString: Check = (value) => typeof value === "string";
const isText: Check = (value) => typeof value === "string" && value.length > 0;
const isId: Check = (value) => Number.isSafeInteger(value) && Number(value) > 0;
const isCount: Check = (value) =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const has = (value: Payload, key: string) => Object.hasOwn(value, key);

/** Absent is fine; present, it has to be right. */
const optional = (value: Payload, key: string, check: Check) =>
  !has(value, key) || check(value[key]);

const listOf = (value: unknown, check: Check): value is unknown[] =>
  Array.isArray(value) && value.every(check);

const onlyKeys = (value: unknown, keys: readonly string[]): value is Payload =>
  isObject(value) && Object.keys(value).every((key) => keys.includes(key));

const isStatus = (value: unknown): value is Payload =>
  isObject(value) && isId(value.id) && isText(value.name);
const isLabel: Check = (value) =>
  isObject(value) &&
  isId(value.id) &&
  optional(value, "name", isText) &&
  optional(value, "color", isString);
const isUser: Check = (value) =>
  isObject(value) && isId(value.id) && isText(value.login);

const judged = (wellFormed: boolean, counts = true): Verdict =>
  !wellFormed ? "malformed" : counts ? "counts" : "excluded";

const statusChange = (p: Payload): Verdict => {
  const { from, to } = p;
  if (!isStatus(to)) return "malformed";
  if (from === null) return "counts";
  return isStatus(from) ? judged(true, from.id !== to.id) : "malformed";
};

const labelChange = (p: Payload) => judged(isLabel(p.label));
const assigneeChange = (p: Payload) => judged(isUser(p.user));

const blockChange = (p: Payload) =>
  judged(
    isId(p.edge_id) &&
      (p.role === "blocked" || p.role === "blocker") &&
      isId(p.other_project_id) &&
      isId(p.other_number),
  );

const isSelection: Check = (value) =>
  onlyKeys(value, ["index", "label"]) &&
  isCount(value.index) &&
  isString(value.label);

const isAnswer = (value: unknown): value is Payload => {
  if (!onlyKeys(value, ["key", "selected", "other", "declined"])) return false;
  const { key, selected, other, declined } = value;
  if (typeof key !== "string") return false;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(key)) return false;
  if (!listOf(selected, isSelection)) return false;
  if (other !== null && !isText(other)) return false;
  if (declined === true) return selected.length === 0;
  return declined === false && (selected.length > 0 || isText(other));
};

function questionAnswered(p: Payload): Verdict {
  if (!onlyKeys(p, ["comment_id", "answers", "via"])) return "malformed";
  const { answers } = p;
  if (!isId(p.comment_id)) return "malformed";
  if (!listOf(answers, isAnswer) || answers.length === 0) return "malformed";
  // Before `via` was written, hiding a question left all of it declined, which
  // cannot be told from somebody declining it.
  if (!has(p, "via"))
    return judged(
      true,
      answers.some((answer) => (answer as Payload).declined === false),
    );
  return judged(p.via === "answer" || p.via === "hide", p.via === "answer");
}

// All three lists are empty when a withdrawn version is pushed again as it was.
// That counts: it is up for review once more. Any other push without a change
// writes no event.
const specPushed = (p: Payload) =>
  judged(
    onlyKeys(p, ["version", "message", "added", "changed", "removed"]) &&
      isId(p.version) &&
      (p.message === null || isString(p.message)) &&
      [p.added, p.changed, p.removed].every((list) => listOf(list, isString)),
  );

const VERDICTS: readonly unknown[] = ["approve", "request_changes", "comment"];

const specReview = (p: Payload) =>
  judged(
    onlyKeys(p, ["version", "verdict", "comment_id", "annotation_count"]) &&
      isId(p.version) &&
      VERDICTS.includes(p.verdict) &&
      (p.comment_id === null || isId(p.comment_id)) &&
      isCount(p.annotation_count),
  );

const specCommentsResolved = (p: Payload) =>
  judged(
    listOf(p.comment_ids, isId) &&
      optional(p, "paths", (paths) => listOf(paths, isString)) &&
      optional(p, "via", (via) => via === "hide"),
    !has(p, "via") && Array.isArray(p.comment_ids) && p.comment_ids.length > 0,
  );

// `{}` before T-605, the opening status, labels and assignees since.
const opened = (p: Payload) =>
  judged(
    Object.keys(p).length === 0 ||
      (onlyKeys(p, ["status", "labels", "assignees"]) &&
        isStatus(p.status) &&
        listOf(p.labels, isLabel) &&
        listOf(p.assignees, isUser)),
  );

// Empty on a card without a title (T-785), so on either side.
const titleChanged = (p: Payload) =>
  judged(isString(p.from) && isString(p.to), p.from !== p.to);

const attachmentAdded = ({ attachment }: Payload) =>
  judged(
    isObject(attachment) &&
      isId(attachment.id) &&
      isText(attachment.filename) &&
      isCount(attachment.size),
  );

/**
 * Only these events can be evidence; a new kind stays out until it is put here.
 * A Map, so that a kind called `constructor` finds nothing.
 */
const RULES: ReadonlyMap<string, (payload: Payload) => Verdict> = new Map([
  ["opened", opened],
  ["closed", statusChange],
  ["reopened", statusChange],
  ["status_changed", statusChange],
  ["title_changed", titleChanged],
  ["label_added", labelChange],
  ["label_removed", labelChange],
  ["assigned", assigneeChange],
  ["unassigned", assigneeChange],
  ["attachment_added", attachmentAdded],
  ["question_answered", questionAnswered],
  ["spec_pushed", specPushed],
  ["spec_review", specReview],
  ["spec_comments_resolved", specCommentsResolved],
  ["block_added", blockChange],
  ["block_removed", blockChange],
]);

export const ACTIVITY_EVENT_TYPES: readonly string[] = [...RULES.keys()];

export function judgeActivity(type: string, payload: unknown): Verdict {
  const rule = RULES.get(type);
  if (rule === undefined) return "excluded";
  return isObject(payload) ? rule(payload) : "malformed";
}

/**
 * Whether an event of this kind and payload is activity. Comments are never
 * looked at: an answered question and a pushed spec stay evidence after the
 * comment that went with them is deleted.
 */
export function countsAsActivity(type: string, payload: unknown): boolean {
  return judgeActivity(type, payload) === "counts";
}

/**
 * The project whose readers alone are told who wrote this event, or null when
 * every reader of the card is. This is `authorHiddenCondition` for the one kind
 * of evidence it is about: an edge dropped from the card at its other end
 * (T-1055).
 */
export function authorKeptTo(type: string, payload: unknown): number | null {
  if (type !== "block_removed" || !isObject(payload)) return null;
  if (String(payload.from_here) === "true") return null;
  return isId(payload.other_project_id)
    ? (payload.other_project_id as number)
    : null;
}
