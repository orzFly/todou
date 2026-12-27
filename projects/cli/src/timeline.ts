import type {
  AgentContext,
  TimelineComment,
  TimelineEvent,
  TimelineItem,
  TodouClient,
} from "@todou/shared";
import {
  BlockClearedPayload,
  BlockEdgePayload,
  compareLabelNames,
  enumValue,
  formatRef,
  isAction,
  isHidden,
  lazySchema,
  OpenedPayload,
  ProjectSlug,
  SpecPushedPayload,
  SpecReviewPayload,
  SpecWithdrawnPayload,
  sortLabels,
} from "@todou/shared";
import {
  continued,
  indented,
  inline,
  type Painter,
  type Person,
  personHandle,
  plural,
  quotedTitle,
  relativeTime,
  summarize,
} from "./format.ts";
import { drainPaged } from "./paginate.ts";
import {
  decodeAnswerEvent,
  decodeWithdrawalEvent,
  renderAnswerRecords,
  renderQuestions,
} from "./questions.ts";
import { shellArg } from "./shell-arg.ts";
import type { SelfFilter } from "./watch-loop.ts";

// Read-side copies only: added event metadata must not hide structured detail
// from an older CLI. Known fields still validate; raw JSON is never replaced.
const SpecPushedEventPayload = lazySchema(() => SpecPushedPayload.loose());
const SpecWithdrawnEventPayload = lazySchema(() =>
  SpecWithdrawnPayload.loose(),
);
const SpecReviewEventPayload = lazySchema(() => SpecReviewPayload.loose());
const OpenedEventPayload = lazySchema(() => OpenedPayload.loose());

/**
 * Reading and printing one issue's timeline. Extracted from
 * `commands/issue.ts` (T-243): the watch, comment, question and spec-wait
 * paths all need these helpers, and reaching into a command module for them
 * closed an import cycle back through `commands/spec.ts`.
 */

/** Cursor of the newest timeline entry (undefined on an empty timeline). */
export async function tailCursor(
  client: TodouClient,
  project: string,
  number: number,
): Promise<string | undefined> {
  const page = await client.getTimeline(project, number, {
    last: true,
    limit: 1,
  });
  return page.next_cursor ?? undefined;
}

/** Forward-drains one issue's timeline (cursor semantics: see drainPaged). */
export async function drainTimeline(
  client: TodouClient,
  project: string,
  number: number,
  opts: {
    after?: string;
    types?: string;
    includeHidden?: boolean;
  } & SelfFilter = {},
): Promise<{ items: TimelineItem[]; cursor: string | undefined }> {
  return drainPaged("timeline", opts.after, (after) =>
    client.getTimeline(project, number, {
      after,
      types: opts.types,
      exclude_actor: opts.excludeActor,
      exclude_agent_session: opts.excludeAgentSession,
      ...(opts.includeHidden === true ? { include_hidden: true } : {}),
      limit: 100,
    }),
  );
}

/** What deciding how to spell a reference takes: this project, and the directory. */
export type ReferenceOrigin = {
  refPrefix: string | null;
  /**
   * Project id → slug, for the `by_project_id` a reference event carries
   * (T-266). Preferred over the slug in the payload, which has to be read as
   * of the event's own instant and goes wrong once a slug changes hands.
   */
  slugOfProject?: (id: unknown) => string | null;
  /**
   * The id of the project being read, so a reference can be told local from
   * cross-project. Whether it is one or the other stopped being stored when
   * the two event types merged: a card moves, and the stored answer would be
   * wrong from then on.
   */
  projectId?: number;
  /** That project's slug, which is what `cardOf` keys its cards under. */
  project?: string;
};

/**
 * A card this entry mentions, by the address the line spells. Undefined for
 * every card the batch resolver did not get — a trashed one, one that moved
 * away, a read that failed — and each caller degrades to the line it printed
 * before rather than waiting for a second attempt (T-286).
 */
export type CardOf = (
  slug: string,
  number: number,
) => { title: string; body: string | null } | undefined;

/**
 * A member's display name by login, for the payloads that stored only the
 * login (`assigned`, `unassigned`, `opened`'s assignees). Undefined for
 * anyone the resolver could not name, and the line keeps the bare login.
 */
export type NameOf = (slug: string, login: string) => string | undefined;

/** Where the item is being shown from, for refs and command hints. */
export type TimelineRenderContext = ReferenceOrigin & {
  issueNumber: number;
  cardOf?: CardOf;
  nameOf?: NameOf;
};

/**
 * The one spelling of a comment id in this CLI. It is `comment view`'s
 * argument and the web's permalink fragment at once, so the string a reader
 * takes off a line pastes back into a command unchanged (T-283).
 */
export function commentRef(id: number): string {
  return `#comment-${id}`;
}

/** A run of adjacent hidden comments, collapsed into one line (T-281). */
export type HiddenRun = { type: "hidden_run"; comments: TimelineComment[] };

/** What a timeline read prints: an entry, or a placeholder standing for many. */
export type TimelineUnit = TimelineItem | HiddenRun;

/**
 * Collapse adjacent hidden comments into one placeholder each.
 *
 * Only *adjacent* ones, and events break a run: hiding the comments around a
 * status change must not take the status change off the page with them. This
 * is the rule the web's `groupTimeline` already applies to its own folds —
 * order is never rearranged, and any other kind of entry ends a group.
 */
export function groupHiddenRuns(items: TimelineItem[]): TimelineUnit[] {
  const units: TimelineUnit[] = [];
  for (const item of items) {
    if (item.type !== "comment" || !isHidden(item)) {
      units.push(item);
      continue;
    }
    const open = units.at(-1);
    if (open?.type === "hidden_run") open.comments.push(item);
    else units.push({ type: "hidden_run", comments: [item] });
  }
  return units;
}

/** The entries one unit stands for, for slicing and for `--json`. */
export function unitItems(unit: TimelineUnit): TimelineItem[] {
  return unit.type === "hidden_run" ? unit.comments : [unit];
}

export function hasHiddenRun(items: TimelineItem[]): boolean {
  return groupHiddenRuns(items).some((unit) => unit.type === "hidden_run");
}

/**
 * `… 7 hidden comments (#comment-3401 … #comment-3419)`.
 *
 * The id range travels with the count so a reader can `comment view` one of
 * them without expanding the whole run first.
 */
export function renderHiddenRun(run: HiddenRun, paint: Painter): string {
  const n = run.comments.length;
  const first = run.comments[0]?.id ?? 0;
  const last = run.comments.at(-1)?.id ?? first;
  const range =
    first === last
      ? commentRef(first)
      : `${commentRef(first)} … ${commentRef(last)}`;
  return paint("dim", `… ${n} hidden ${plural(n, "comment")} (${range})`);
}

/**
 * Printed once per output that collapsed anything, never per placeholder: a
 * card can carry eight runs, and repeating the flag eight times is noise
 * where saying it once is enough.
 *
 * It says what the gap is for as well as how to open it, because a reader —
 * an agent above all — who reads the gap as lost information goes and digs
 * up a discussion that already reached its conclusion.
 */
export const HIDDEN_HINT =
  "hint: comments were hidden to keep settled discussion out of this read — " +
  "what they concluded is in the remaining comments and the spec. " +
  "Add --include-hidden to read them.";

/**
 * A body on an activity line. A positive `summaryChars` cuts it to one
 * folded line — what `--summary` asks for; at 0 the whole body goes out,
 * first line on the header and the rest indented two spaces so a reader
 * (and a `^\S` split) can still tell one entry from the next. Two spaces,
 * not four: at four a fenced code block inside the body would parse as an
 * indented one.
 */
function bodyBlock(text: string, summaryChars: number): string {
  return summaryChars > 0 ? summarize(text, summaryChars) : continued(text);
}

/**
 * ` (claude-code, <session>)` for a write an agent reported provenance
 * for, empty for a human one — a stream several agent sessions write to is
 * unreadable without it, and `watch` filters by exactly this session id.
 *
 * `undefined` is in the signature because responses are cast, not parsed: a
 * server predating the field sends no such key, and reading `.agent` off
 * that would take down the whole line.
 */
function agentSuffix(context: AgentContext | null | undefined): string {
  if (context === undefined || context === null) return "";
  const session =
    context.session_id === undefined ? "" : `, ${inline(context.session_id)}`;
  return ` (${inline(context.agent)}${session})`;
}

/**
 * A person as a comment or answer line names them, provenance included.
 * Shared by both renderers so they cannot come to spell one author two
 * ways; the event lines paint themselves dim whole and inline the suffix
 * instead.
 */
function personLabel(
  user: Person,
  context: AgentContext | null | undefined,
  paint: Painter,
): string {
  const suffix = agentSuffix(context);
  // An empty suffix is kept out of `paint`, which would otherwise wrap it
  // in a pair of escape sequences around nothing.
  return `${paint("cyan", personHandle(user))}${suffix === "" ? "" : paint("dim", suffix)}`;
}

export function renderTimelineItem(
  item: TimelineItem,
  paint: Painter,
  ctx: TimelineRenderContext,
): string {
  const type = enumValue(item.type, "timeline item type");
  const when = relativeTime(item.created_at);
  const who = (user: Person): string =>
    personLabel(user, item.agent_context, paint);
  if (item.type === "comment") {
    const body = indented(item.body.trimEnd());
    // Unconditional since T-283: the id is what a reader hands back to
    // `comment view/edit/delete` and what `#comment-<id>` links to, and the
    // reasoning that called it noise inside a whole card was overruled.
    const id = `${paint("dim", `${commentRef(item.id)} ·`)} `;
    const edited = item.edited_at ? " (edited)" : "";
    // Only ever seen where the body is being shown anyway — `--include-hidden`
    // and `--only-hidden` — so it reads as "this one is put away", not as an
    // apology for a missing body (T-281).
    const away = isHidden(item) ? ` ${paint("dim", "(hidden)")}` : "";
    // A `/me` line reads as one sentence with its author's name (T-575).
    if (isAction(item)) {
      return `${id}* ${who(item.author)} ${inline(item.body)}${edited}${away} ${when}`;
    }
    if (item.component?.type === "spec_comment") {
      const anchor = item.component.anchor;
      const lines = anchorLines(anchor);
      const resolved = item.resolved_at === null ? "unresolved" : "resolved";
      const quote = paint("dim", indented(anchor.quote, "  > "));
      return `${id}${who(item.author)} commented on ${inline(anchor.path)}:${lines} (v${anchor.version}, ${resolved})${edited}${away} ${when}:\n${quote}\n${body}`;
    }
    const head = `${id}${who(item.author)} commented${edited}${away} ${when}`;
    if (item.component?.type !== "questions") return `${head}:\n${body}`;
    // How to answer goes on the header: below it every line is indented, and
    // an indented line is the author's text, never the CLI's advice.
    const asked = paint(
      "dim",
      `[questions ×${item.component.questions.length}, answer on the web or with \`todou question answer ${shellArg(ctx.issueNumber)} ${shellArg(item.id)}\`]`,
    );
    return [
      `${head} ${asked}:`,
      ...(body === "" ? [] : [body]),
      ...renderQuestions(item.component, paint),
    ].join("\n");
  }
  if (item.type !== "event") {
    return paint("dim", `Unknown timeline item: ${type} ${when}`);
  }
  enumValue(item.event_type, "event_type");
  const answered = decodeAnswerEvent(item);
  if (answered !== null) {
    return [
      `${who(item.actor)} answered ${commentRef(answered.comment_id)} ${when}:`,
      ...renderAnswerRecords(answered.answers, paint),
    ].join("\n");
  }
  const withdrawn = decodeWithdrawalEvent(item);
  if (withdrawn !== null) {
    const reason =
      withdrawn.reason === null ? "" : ` — ${continued(withdrawn.reason)}`;
    return `${who(item.actor)} withdrew ${commentRef(withdrawn.comment_id)} ${when}${reason}`;
  }
  if (item.event_type === "title_changed") {
    return paint(
      "dim",
      `${personHandle(item.actor)}${agentSuffix(item.agent_context)} renamed ${renamed(item.payload)} ${when}`,
    );
  }
  const detail = eventDetail(item, ctx);
  return paint(
    "dim",
    `${personHandle(item.actor)}${agentSuffix(item.agent_context)} ${item.event_type}${detail ? ` (${detail})` : ""} ${when}`,
  );
}

/** Where a spec annotation hangs: a line, a range, or the file as a whole. */
function anchorLines(anchor: {
  line_start: number | null;
  line_end: number | null;
}): string {
  if (anchor.line_start === null) return "file";
  return anchor.line_end === anchor.line_start
    ? `L${anchor.line_start}`
    : `L${anchor.line_start}-${anchor.line_end}`;
}

/**
 * What a bare `--summary` means. Truncating at all is opt-in since T-283 —
 * 83% of this tracker's comments are longer than this, and an agent handed
 * the first fifth of an instruction has to fetch the rest — so the number
 * only has to be the width someone asking for one line per entry wants.
 */
export const BARE_SUMMARY_CHARS = 120;

/** Where a one-line entry is being shown, and how much body it may show. */
export type ActivityLineContext = TimelineRenderContext & {
  /** The issue's ref as this stream spells it: "T-146", or "backend/7". */
  refLabel: string;
  /** 0 = the whole body; a positive width = cut to it, one line per entry. */
  summaryChars: number;
};

/**
 * One entry, one block — what a watch prints and a sentinel greps. The
 * header line starts at column 0 and every continuation line is indented,
 * so a `^\S` split still separates one entry from the next; `--summary`
 * asks for the stricter shape of exactly one line per entry.
 *
 * A comment shows its body, not just its type: a stream that says "user
 * commented" and stops there is one whose reader misses instructions
 * addressed to them, which is the failure T-175 was filed for — and one
 * that shows the first 120 characters leaves the reader fetching the rest
 * by hand, which is T-283. Events reuse `eventDetail` verbatim so the two
 * renderers cannot drift apart in how they word a status change.
 */
export function renderActivityLine(
  item: TimelineItem,
  paint: Painter,
  ctx: ActivityLineContext,
): string {
  const type = enumValue(item.type, "timeline item type");
  const ref = paint("bold", ctx.refLabel);
  const when = relativeTime(item.created_at);
  const who = (user: Person): string =>
    personLabel(user, item.agent_context, paint);
  if (item.type === "comment") {
    const edited = item.edited_at ? " (edited)" : "";
    if (isAction(item)) {
      const said = isHidden(item)
        ? paint("dim", "(hidden)")
        : inline(item.body);
      return `${ref} ${paint("dim", commentRef(item.id))} * ${who(item.author)} ${said}${edited} ${when}`;
    }
    const where =
      item.component?.type === "spec_comment"
        ? ` on ${inline(item.component.anchor.path)}:${anchorLines(item.component.anchor)} (v${item.component.anchor.version}, ${item.resolved_at === null ? "unresolved" : "resolved"})`
        : "";
    const questions =
      item.component?.type === "questions"
        ? ` [questions ×${item.component.questions.length}]`
        : "";
    // The badge is this block's count header, so it stays under `--summary`
    // even though the block it heads does not: the options are what makes
    // the entry multi-line, and the reader who asked for one line per entry
    // still has to learn there are questions waiting.
    const asked =
      ctx.summaryChars === 0 && item.component?.type === "questions"
        ? `\n${renderQuestions(item.component, paint, { descriptions: false }).join("\n")}`
        : "";
    // One entry per line here, so collapsing a run would mean nothing; what
    // the reader needs instead is an explained line rather than a blank body
    // where the elided text used to be (T-281).
    const said = isHidden(item)
      ? paint("dim", "(hidden)")
      : `${bodyBlock(item.body, ctx.summaryChars)}${asked}`;
    return `${ref} ${paint("dim", commentRef(item.id))} ${who(item.author)} commented${where}${edited} ${when}${questions}: ${said}`;
  }
  if (item.type !== "event") {
    return `${ref} ${paint("dim", `Unknown timeline item: ${type} ${when}`)}`;
  }
  enumValue(item.event_type, "event_type");
  const answered = decodeAnswerEvent(item);
  if (answered !== null) {
    const answers = answered.answers
      .map((a) => {
        const parts = [
          ...(a.declined ? ["declined"] : []),
          ...a.selected.map((s) => inline(s.label)),
          ...(a.other === null ? [] : [a.other]),
        ];
        return `${a.key}=${parts.join(", ")}`;
      })
      .join("; ");
    return `${ref} ${who(item.actor)} answered ${commentRef(answered.comment_id)} ${when}: ${bodyBlock(answers, ctx.summaryChars)}`;
  }
  const withdrawn = decodeWithdrawalEvent(item);
  if (withdrawn !== null) {
    const head = `${ref} ${who(item.actor)} withdrew ${commentRef(withdrawn.comment_id)} ${when}`;
    return withdrawn.reason === null
      ? head
      : `${head}: ${bodyBlock(withdrawn.reason, ctx.summaryChars)}`;
  }
  const opened = openedCard(item, ctx);
  if (opened !== undefined) {
    // The title rides on the header, quoted, the way `title_changed` spells a
    // rename — so everything after the colon is still the body, and nothing
    // after it is the title. It is not `--summary`'s business either (T-283):
    // 88 characters is the longest one this tracker has.
    const detail = eventDetail(item, ctx);
    const head = `${ref} ${paint(
      "dim",
      `${personHandle(item.actor)}${agentSuffix(item.agent_context)} opened ${quotedTitle(opened)}${detail ? ` (${detail})` : ""} ${when}`,
    )}`;
    const body = opened.body === null ? "" : opened.body.trim();
    return body === "" ? head : `${head}: ${bodyBlock(body, ctx.summaryChars)}`;
  }
  const detail = eventDetail(item, ctx);
  return `${ref} ${paint(
    "dim",
    `${personHandle(item.actor)}${agentSuffix(item.agent_context)} ${item.event_type}${detail ? ` (${detail})` : ""} ${when}`,
  )}`;
}

/**
 * The card an `opened` entry announces, or undefined when this line has to
 * stay as it was. The event's payload holds the card's opening status, labels
 * and assignees but never its title or body, so the whole shape depends on a resolver having run
 * (T-286); one that could not name the card leaves the plain line, which is
 * what every caller that passes no resolver at all gets.
 */
function openedCard(
  item: TimelineItem,
  ctx: TimelineRenderContext,
): { title: string; body: string | null } | undefined {
  if (item.type !== "event" || item.event_type !== "opened") return undefined;
  if (ctx.project === undefined) return undefined;
  return ctx.cardOf?.(ctx.project, ctx.issueNumber);
}

/** `"A" → "B"`, with an empty side spelled as the bare placeholder (T-785). */
function renamed(payload: Record<string, unknown>): string {
  const side = (value: unknown) => quotedTitle({ title: String(value ?? "") });
  return `${side(payload.from)} → ${side(payload.to)}`;
}

/**
 * The parenthetical after an event's type: what actually changed, plus a
 * follow-up command for spec events. Payloads are untyped over the wire,
 * so a shape this code does not recognize falls back to the scalar dump
 * instead of crashing on a newer server.
 */
function eventDetail(event: TimelineEvent, ctx: TimelineRenderContext): string {
  const payload = event.payload;
  switch (event.event_type) {
    case "opened": {
      const opened = OpenedEventPayload.safeParse(payload);
      if (!opened.success) return scalarDetail(payload);
      const { status, labels, assignees } = opened.data;
      return [
        inline(status.name),
        sortLabels(labels)
          .map((l) => inline(l.name))
          .join(", "),
        assignees.map((a) => assigneeHandle(a.login, ctx)).join(", "),
      ]
        .filter((part) => part !== "")
        .join(" · ");
    }
    case "closed":
    case "reopened":
    case "status_changed": {
      if (payload.from === undefined && payload.to === undefined) {
        return scalarDetail(payload);
      }
      return `${nested(payload.from, "name")} → ${nested(payload.to, "name")}`;
    }
    // `renderTimelineItem` words this one as prose before ever reaching
    // here; the one-line renderer has no room for prose and needs the
    // parenthetical, so the titles live here rather than in a scalar dump.
    case "title_changed":
      return renamed(payload);
    case "label_added":
    case "label_removed":
      return nested(payload.label, "name");
    case "assigned":
    case "unassigned":
      // The payload only ever stored `{id, login}` (T-149); the name, where
      // there is one, comes from the project's members as they are now.
      return assigneeHandle(nested(payload.user, "login"), ctx);
    // One event type since T-266. A reference from this project is spelled
    // in its format; one from elsewhere is spelled self-containedly, so it
    // pastes straight back into any command that takes an issue.
    case "referenced":
    case "cross_referenced": {
      const target = referenceTarget(payload, ctx);
      if (target === null) return scalarDetail(payload);
      const card =
        target.slug === null
          ? undefined
          : ctx.cardOf?.(target.slug, target.number);
      const title = card === undefined ? "" : ` ${quotedTitle(card)}`;
      // The comment the mention was written in, where the payload recorded
      // one: `comment view` takes this string as its argument (T-283).
      const where =
        typeof payload.by_comment === "number"
          ? ` ${commentRef(payload.by_comment)}`
          : "";
      return `by ${target.ref}${title}${where}`;
    }
    case "block_added":
    case "block_removed": {
      // Validate the required shape independently: an old or malformed
      // optional slug must not throw away a usable numeric address.
      const base = BlockEdgePayload.omit({ other_project: true }).safeParse(
        payload,
      );
      if (!base.success) return "details unavailable";
      const { other_project_id: id, other_number: number, role } = base.data;
      const target = blockTarget(id, number, payload.other_project);
      if (target === null) return "details unavailable";
      if (event.event_type === "block_added") {
        return role === "blocked" ? `blocked by ${target}` : `blocks ${target}`;
      }
      return role === "blocked"
        ? `removed block by ${target}`
        : `removed block on ${target}`;
    }
    case "block_cleared":
    case "block_reblocked": {
      const base = BlockClearedPayload.omit({
        blocker_project: true,
      }).safeParse(payload);
      if (!base.success) return "details unavailable";
      const target = blockTarget(
        base.data.blocker_project_id,
        base.data.blocker_number,
        payload.blocker_project,
      );
      if (target === null) return "details unavailable";
      return event.event_type === "block_cleared"
        ? `block by ${target} cleared`
        : `block by ${target} active again`;
    }
    case "moved_in": {
      const from =
        typeof payload.from_project === "string" &&
        typeof payload.from_number === "number"
          ? `${payload.from_project}/${payload.from_number}`
          : "another project";
      const status =
        typeof payload.status_from === "string" &&
        typeof payload.status_to === "string" &&
        payload.status_from !== payload.status_to
          ? ` (${inline(payload.status_from)} → ${inline(payload.status_to)})`
          : "";
      // Sorted here because events written before T-996 carry the order the
      // move happened to read them in.
      const dropped = Array.isArray(payload.dropped_labels)
        ? payload.dropped_labels
            .filter((l): l is string => typeof l === "string")
            .sort(compareLabelNames)
        : [];
      const lost =
        dropped.length > 0
          ? `; dropped labels: ${dropped.map(inline).join(", ")}`
          : "";
      return `from ${from}${status}${lost}`;
    }
    case "moved_out":
      return typeof payload.to_project === "string" &&
        typeof payload.to_number === "number"
        ? `to ${payload.to_project}/${payload.to_number}`
        : "to another project";
    case "attachment_added":
    case "attachment_deleted":
      return payload.attachment === undefined
        ? scalarDetail(payload)
        : nested(payload.attachment, "filename");
    case "spec_pushed": {
      const spec = SpecPushedEventPayload.safeParse(payload);
      if (!spec.success) return scalarDetail(payload);
      const files = (
        [
          [spec.data.added.length, "added"],
          [spec.data.changed.length, "changed"],
          [spec.data.removed.length, "removed"],
        ] as const
      )
        .filter(([n]) => n > 0)
        .map(([n, word]) => `${n} ${word}`)
        .join(", ");
      const message =
        spec.data.message === null ? "" : ` — ${inline(spec.data.message)}`;
      return `v${spec.data.version}${files ? `: ${files}` : ""}${message} · ${specPullHint(ctx, spec.data.version)}`;
    }
    case "spec_withdrawn": {
      const withdrawal = SpecWithdrawnEventPayload.safeParse(payload);
      if (!withdrawal.success) return scalarDetail(payload);
      const { version, reason } = withdrawal.data;
      return `v${version}${reason === null ? "" : ` — ${inline(reason)}`}`;
    }
    case "spec_review": {
      const review = SpecReviewEventPayload.safeParse(payload);
      if (!review.success) return scalarDetail(payload);
      const { version, verdict, annotation_count } = review.data;
      const outcome = {
        approve: "approved",
        request_changes: "changes requested",
        comment: "commented",
      }[verdict];
      const notes =
        annotation_count > 0 ? `, ${annotation_count} annotation(s)` : "";
      // A `comment` round that left no annotations has nothing to list, so
      // it points at the documents; every other combination keeps the hint
      // it already had.
      const hint =
        verdict === "approve" ||
        (verdict === "comment" && annotation_count === 0)
          ? specPullHint(ctx, version)
          : `use \`todou spec comments ${shellArg(ctx.issueNumber)} --unresolved\` to view`;
      return `v${version} ${outcome}${notes} · ${hint}`;
    }
    case "spec_comments_resolved": {
      if (!Array.isArray(payload.comment_ids)) return scalarDetail(payload);
      const paths = Array.isArray(payload.paths)
        ? payload.paths.filter((p): p is string => typeof p === "string")
        : [];
      const where =
        paths.length > 0 ? ` on ${paths.map(inline).join(", ")}` : "";
      return `${payload.comment_ids.length} annotation(s)${where}`;
    }
    default:
      return scalarDetail(payload);
  }
}

/** A login off an event payload, named the way `personHandle` names an actor. */
function assigneeHandle(login: string, ctx: TimelineRenderContext): string {
  const name =
    ctx.project === undefined ? undefined : ctx.nameOf?.(ctx.project, login);
  return personHandle({ login, display_name: name });
}

/** A null pair is redacted; a partial pair is malformed, not a direction. */
function blockTarget(
  id: number | null,
  number: number | null,
  slug: unknown,
): string | null {
  if (id === null && number === null) return "a card you cannot see";
  if (id === null || number === null) return null;
  const parsed = ProjectSlug.safeParse(slug);
  return `${parsed.success ? parsed.data : id}/${number}`;
}

/** Which card a reference event points at, and how this reader spells it. */
export type ReferenceTarget = {
  /** What follows `by `, in the spelling this stream uses. */
  ref: string;
  /** `cardOf`'s key for that card; null = no project here can name it. */
  slug: string | null;
  number: number;
};

/**
 * Where a reference came from, decided once for both readers of the answer:
 * the line that spells it, and the batch resolver that fetches its title
 * (activity-cards.ts). Two copies of this reasoning would eventually disagree
 * about which card a title belongs to, and a line naming one card while
 * quoting another's title is worse than a line with no title at all.
 *
 * `null` means the payload is a shape this code does not recognize, which is
 * the caller's cue to dump its scalars rather than invent a ref.
 */
export function referenceTarget(
  payload: Record<string, unknown>,
  ctx: ReferenceOrigin,
): ReferenceTarget | null {
  const number = payload.by_issue;
  if (typeof number !== "number") return null;
  const id = payload.by_project_id;
  const legacy =
    typeof payload.by_project === "string" ? payload.by_project : null;
  const local =
    // Neither spelling: a local reference from before the merge, which is
    // the only kind the old `referenced` type ever held.
    (typeof id !== "number" && legacy === null) ||
    (typeof id === "number" && id === ctx.projectId);
  if (local) {
    return {
      ref: formatRef(ctx.refPrefix, number),
      slug: ctx.project ?? null,
      number,
    };
  }
  const slug = ctx.slugOfProject?.(id) ?? legacy;
  // An id nobody could name still pastes back in: the server reads a
  // project id wherever it reads a slug.
  if (slug === null) {
    return typeof id === "number"
      ? { ref: `${id}/${number}`, slug: null, number }
      : null;
  }
  return { ref: `${slug}#${number}`, slug, number };
}

/**
 * Pinned to the entry's own version — the current version may already be
 * newer than the one this event talks about. `<empty-dir>` (rather than
 * `<dir>`) steers the reader away from a directory with existing files:
 * pull overwrites same-named files and keeps foreign .md files unless
 * --prune deletes them, and a hint should not suggest either hazard.
 */
function specPullHint(ctx: TimelineRenderContext, version: number): string {
  return `use \`todou spec pull ${shellArg(ctx.issueNumber)} --version ${shellArg(version)} <empty-dir>\` to view`;
}

/** A string field off a nested payload object; "?" mirrors the web's fallback. */
function nested(v: unknown, key: "name" | "login" | "filename"): string {
  return typeof v === "object" && v !== null && key in v
    ? inline(String((v as Record<string, unknown>)[key]))
    : "?";
}

function scalarDetail(payload: Record<string, unknown>): string {
  return Object.entries(payload)
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([k, v]) => inline(`${k}=${String(v)}`))
    .join(" ");
}
