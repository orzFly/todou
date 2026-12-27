import type {
  AgentContext,
  BlockRef,
  Issue,
  IssueListItem,
  IssueReferenceEntry,
  IssueUpdateInput,
  IssueWatchMark,
  Label,
  MoveIssueResult,
  TimelineItem,
  TodouClient,
} from "@todou/shared";
import {
  AgentContext as AgentContextSchema,
  compareLabelNames,
  formatRef,
  MovedError,
  sortLabels,
  TimelineFilterType,
  TodouError,
} from "@todou/shared";
import { Command, Option } from "clipanion";
import {
  activityCards,
  clearCardsAfterBatch,
  listTitles,
} from "../activity-cards.ts";
import { cursorRecord, ProjectCommand } from "../api-command.ts";
import { readBody } from "../body.ts";
import { openChangeNudges } from "../change-nudges.ts";
import { bodyDoc } from "../diagram-report.ts";
import { CliError } from "../errors.ts";
import {
  elision,
  indented,
  inline,
  makePainter,
  type Painter,
  personHandle,
  printable,
  printableJson,
  quotedTitle,
  relativeTime,
  table,
  titleText,
} from "../format.ts";
import {
  type HarnessMessaging,
  harnessMessaging,
} from "../harness/messaging.ts";
import {
  parseChoice,
  parsePositiveInt,
  parseSeconds,
  splitCommaList,
} from "../parse.ts";
import { confirm } from "../prompt.ts";
import { refFormat, withRef } from "../refs.ts";
import {
  ensureLabels,
  fetchProjectDirectory,
  fetchRefPrefix,
  fetchRefSpelling,
  resolveAssignees,
  resolveClosedStatus,
  resolveLabels,
  resolveStatus,
  resolveStatuses,
} from "../resolve.ts";
import { shellArg } from "../shell-arg.ts";
import {
  BARE_SUMMARY_CHARS,
  commentRef,
  drainTimeline,
  groupHiddenRuns,
  HIDDEN_HINT,
  hasHiddenRun,
  referenceTarget,
  renderActivityLine,
  renderHiddenRun,
  renderTimelineItem,
  type TimelineUnit,
  tailCursor,
  unitItems,
} from "../timeline.ts";
import {
  batchingWindows,
  cursorLines,
  deferOption,
  followOption,
  followTransport,
  openFollow,
} from "../watch-follow.ts";
import {
  checkPrintCursor,
  checkRendered,
  fixedSelfFilter,
  normalizeTypes,
  printableCursor,
  quietNote,
  type RetryOptions,
  resolveSelfFilter,
  retryTransient,
  runWatchLoop,
  type SelfFilterSource,
  watchMode,
  watchRetryOptions,
  watchTimeoutSec,
} from "../watch-loop.ts";
import { isMinor } from "../watch-tiers.ts";
import { metadataInline, renderMetadata, selectorOf } from "./metadata.ts";
import { specVerdict } from "./spec.ts";

function issueRow(
  issue: IssueListItem,
  refPrefix: string | null,
  /** Only under `--metadata`; the column does not exist otherwise (T-282). */
  withMetadata = false,
): string[] {
  // Old servers omit both fields entirely; undefined reads as "not unread"
  // and the marker degrades to the plain dot (T-77). The count is exact —
  // terminal columns self-size, so the web's 99+ cap buys nothing here.
  const count = issue.unread_comments ?? 0;
  return [
    issue.unread ? (count > 0 ? `● (+${count})` : "●") : "",
    formatRef(refPrefix, issue.number),
    titleText(issue),
    inline(issue.status.name),
    sortLabels(issue.labels)
      .map((l) => inline(l.name))
      .join(","),
    // Logins, not display names (T-149): comma-joined names containing
    // spaces read ambiguously, and this column is what gets pasted back
    // into `--assignee`.
    issue.assignees.map((a) => a.login).join(","),
    // In the trash the useful time is when the card went in — deleting
    // deliberately leaves updated_at alone, so it would show pre-deletion
    // activity here. Everywhere else deleted_at is null and nothing changes.
    relativeTime(issue.deleted_at ?? issue.updated_at),
    ...(withMetadata ? [metadataInline(issue.metadata ?? [])] : []),
  ];
}

/**
 * One direction of a card's block edges, as one line (T-377).
 *
 * Hidden entries are counted rather than listed: they have no name to print,
 * and what the reader needs from them is that something they cannot see is
 * in the way. The trash note rides only on `blocked by`, where it says the
 * thing the refs cannot — that this edge will not clear itself — while on
 * `blocks` it would only restate the state of the card already on screen.
 * `(closed)` is the mirror image (T-886): it says the far card no longer
 * waits, which only means something on `blocks`, since on `blocked by` the
 * closed card is this one.
 */
function blockLine(
  refs: BlockRef[],
  direction: "blocked by" | "blocks",
  projectSlug: string,
): string | null {
  if (refs.length === 0) return null;
  const parts: string[] = [];
  let hiddenOpen = 0;
  let hiddenCleared = 0;
  let hiddenClosed = 0;
  for (const ref of refs) {
    const closed =
      direction === "blocks" && ref.cleared_at === null && ref.blocked_closed;
    if (ref.hidden) {
      if (ref.cleared_at !== null) hiddenCleared += 1;
      else if (closed) hiddenClosed += 1;
      else hiddenOpen += 1;
      continue;
    }
    // A `#N` from another project has to carry that project's name to mean
    // anything here; a `P-N` already names its holder deployment-wide.
    const own = ref.ref ?? `#${ref.number}`;
    const spelled =
      ref.project === projectSlug ||
      ref.project === null ||
      !own.startsWith("#")
        ? own
        : `${ref.project}${own}`;
    const note =
      ref.cleared_at !== null
        ? " (cleared)"
        : closed
          ? " (closed)"
          : direction === "blocked by" && ref.blocker_deleted
            ? " (in the trash)"
            : "";
    parts.push(`${spelled}${note}`);
  }
  const cards = (n: number) => `${n} card${n === 1 ? "" : "s"} you cannot see`;
  if (hiddenOpen > 0) parts.push(cards(hiddenOpen));
  if (hiddenCleared > 0) parts.push(`${cards(hiddenCleared)} (cleared)`);
  if (hiddenClosed > 0) parts.push(`${cards(hiddenClosed)} (closed)`);
  return `${direction}: ${parts.join(", ")}`;
}

export class IssueListCommand extends ProjectCommand {
  static paths = [["issue", "list"]];
  static usage = Command.Usage({
    description: "List issues with filters",
    details:
      "gh's spellings work too: `-l/--label`, `-a/--assignee`, `-L/--limit`, `-S/--search`, and `-s/--state open|closed|all`. `--status` and the label flags are repeatable and comma-splittable (`--status Next,'In Progress'`), and match **any** of the named values — a card has one status, so several can only mean \"any of these\".",
  });

  status = Option.Array("--status", [], {
    description: "Filter by status name (repeatable; matches any)",
  });
  state = Option.String("-s,--state", {
    description: "open | closed | all (gh's spelling of --open/--closed)",
  });
  open = Option.Boolean("--open", false, {
    description: "Only open-category statuses",
  });
  closed = Option.Boolean("--closed", false, {
    description: "Only closed-category statuses",
  });
  labels = Option.Array("-l,--label,--labels", [], {
    description: "Filter by label name (repeatable; matches any)",
  });
  assignee = Option.String("-a,--assignee", {
    description: "Filter by assignee login (or `me`/`@me`)",
  });
  query = Option.String("-q,-S,--query,--search", {
    description: "Full-text filter",
  });
  limit = Option.String("-L,--limit", { description: "Page size (1–100)" });
  sort = Option.String("--sort", "created", {
    description: "created | updated | number",
  });
  order = Option.String("--order", "desc", { description: "asc | desc" });
  unread = Option.Boolean("--unread", false, {
    description: "Only issues with unread activity by other users",
  });
  deleted = Option.Boolean("--deleted", false, {
    description: "List the trash instead (newest deletion first)",
  });
  blocked = Option.Boolean("--blocked", false, {
    description: "Only issues still waiting for another issue",
  });
  unblocked = Option.Boolean("--unblocked", false, {
    description: "Only issues nothing is holding up",
  });
  metadata = Option.Array("--metadata", [], {
    description: "Add a column of metadata in these namespaces (* = all)",
  });

  protected async run(client: TodouClient): Promise<void> {
    const project = this.requireProject();
    const statusNames = splitCommaList(this.status);
    const pickers = [
      statusNames.length > 0,
      this.state,
      this.open,
      this.closed,
    ].filter(Boolean).length;
    if (pickers > 1) {
      throw new CliError(
        "--status, --state, --open, and --closed are mutually exclusive",
        "pick one — e.g. `--state open` alone, or `--status 'In Progress'` alone",
      );
    }
    const state =
      this.state === undefined
        ? undefined
        : parseChoice(
            this.state.toLowerCase(),
            ["open", "closed", "all"],
            "--state",
          );
    if (this.blocked && this.unblocked) {
      throw new CliError(
        "--blocked and --unblocked are mutually exclusive",
        "leave both off to list either kind",
      );
    }

    // The protocol has taken a list here all along (`status` is csvIds
    // server-side, and the client joins arrays with commas) — the single
    // value was the CLI's own restriction.
    const status =
      statusNames.length > 0
        ? (await resolveStatuses(client, project, statusNames)).map((s) => s.id)
        : undefined;
    const labelNames = splitCommaList(this.labels);
    const label =
      labelNames.length > 0
        ? (await resolveLabels(client, project, labelNames)).map((l) => l.id)
        : undefined;
    const assignee = this.assignee
      ? (await resolveAssignees(client, project, [this.assignee]))[0]
      : undefined;

    const page = await client.listIssues(project, {
      status,
      label,
      assignee,
      category:
        this.open || state === "open"
          ? "open"
          : this.closed || state === "closed"
            ? "closed"
            : undefined,
      q: this.query,
      sort: parseChoice(this.sort, ["created", "updated", "number"], "--sort"),
      order: parseChoice(this.order, ["asc", "desc"], "--order"),
      limit: this.limit ? parsePositiveInt(this.limit, "--limit") : undefined,
      deleted: this.deleted ? true : undefined,
      blocked: this.blocked ? true : this.unblocked ? false : undefined,
      metadata:
        this.metadata.length === 0 ? undefined : selectorOf(this.metadata),
    });

    const shown = this.unread
      ? { ...page, items: page.items.filter((i) => i.unread) }
      : page;

    const refPrefix = await fetchRefPrefix(client, project);
    this.output(
      {
        ...shown,
        items: shown.items.map((item) => withRef(item, refPrefix)),
        ref_format: refFormat(refPrefix),
      },
      () => {
        if (shown.items.length === 0) {
          if (this.deleted) return "the trash is empty";
          return this.unread ? "no unread issues" : "no issues";
        }
        const paint = makePainter(this.context.stdout, this.context.env);
        const body = table(
          shown.items.map((i) =>
            issueRow(i, refPrefix, this.metadata.length > 0),
          ),
        );
        const n = shown.items.length;
        // A count nobody has to derive: `--json | jq length` was the only way
        // to answer "how many", and it re-fetched the page to do it.
        const footer = shown.next_cursor
          ? `${n} issue${n === 1 ? "" : "s"} shown · more available (raise --limit)`
          : `${n} issue${n === 1 ? "" : "s"}`;
        return `${body}\n${paint("dim", footer)}`;
      },
    );
  }
}

/** One card as `issue view` got it: read, or the reason it could not be. */
type ViewedIssue = {
  number: number;
  /**
   * The project the card was actually read from. Not always the one that was
   * asked for: following a move lands in another project, and `number` above
   * is then that project's number, so the two have to travel together or
   * every ref spelled from them names a different, possibly real card
   * (T-246).
   */
  slug: string;
  /** Undefined exactly when `error` is set. */
  issue?: Issue;
  /** Empty under `--brief`, which fetches no timeline at all. */
  timeline: TimelineItem[];
  /** How many older entries `--last` cut off this card. */
  omitted: number;
  /** Where a watch on this card would resume; never set under `--brief`. */
  cursor?: string;
  /** The address that was asked for, when it redirected here (T-231). */
  movedFrom?: { slug: string; number: number; asTyped?: string };
  error?: TodouError;
};

/**
 * How to name the address a card was asked for. `slug/number` normally, but
 * a ref that named its project only through a prefix has no slug to spell:
 * the holder may be a project this account cannot name, so it was asked for
 * by id, and `moved from 68/158` says less than the `CH-158` that was typed.
 */
function movedFromRef(from: {
  slug: string;
  number: number;
  asTyped?: string;
}): string {
  return from.asTyped ?? `${from.slug}/${from.number}`;
}

/** How this command spells one card's number; see `spellRef`. */
type CardRef = {
  spelled: string;
  /** The landing project's prefix, for refs written inside the card. */
  prefix: string | null;
  /** The landing project's slug, so a block edge into it reads as local. */
  projectSlug?: string;
  /** Project id → slug, for naming who a reference event came from. */
  slugOfProject?: (id: unknown) => string | null;
  /** The landing project's own id, so a local reference reads as local. */
  projectId?: number | undefined;
};

/** Between two cards of a batch, in `── timeline ──`'s visual language. */
const CARD_DIVIDER = "────────";

export class IssueViewCommand extends ProjectCommand {
  static paths = [
    ["issue", "view"],
    ["issue", "show"],
  ];
  static usage = Command.Usage({
    description: "Show one or more issues with their full timeline",
    details: `
      Each \`<number>\` also accepts \`<project>/<number>\` (like
      \`todou/16\`), the prefixed form \`T-16\`, or a full issue URL;
      \`issue show\` is an alias of \`issue view\`.

      A prefix is resolved to the project that holds it rather than read as
      a number in the current one. A prefix nobody holds, one several
      projects hold, or one that contradicts \`-p/--project\` is refused,
      naming what to write instead.

      **Several numbers read several cards in one call** — space-separated,
      all in the same project. They are fetched concurrently and printed in
      the order given, separated by a dim rule, each with its own cursor
      line. A number that cannot be read (deleted, never existed, no access)
      prints an error line **in its own place** and the other cards are
      printed anyway; the exit code is then 1, so a typo is never mistaken
      for a quiet card. A number repeated within one call is read once.

      A line that is not indented is the CLI's own; what people wrote on the
      card is indented, the body included. A person is
      \`@login [marks] (display name)\`: \`[agent]\` is an agent's account,
      \`[guest]\` a guest of this project, and a harness and session after
      them are what the writer reported. Control characters are spelled out,
      as in \`\\x1b[2J\`. \`--json\` has every text exactly as it was written.

      Three opt-in slices cut what a card costs to read; the default is
      unchanged and still prints everything.

      \`--brief\` is the header, the status/labels/assignees line and the
      spec line — no body, no timeline. It fetches no timeline pages and
      **does not advance the read marker**: nothing was shown, so nothing
      was read. \`--timeline\` is the other half, dropping the body and
      keeping the header for context. \`--last <N>\` keeps only the newest
      N entries and says how many it dropped. One set of flags applies to
      every card of the batch.

      All three shape \`--json\` the same way they shape the human output:
      \`--brief\` emits \`{issue, ref_format}\`, and \`--last\` slices the
      \`timeline\` array. **Exactly one number keeps that shape unchanged**;
      two or more emit one document \`{items, ref_format}\` instead, where
      each item is \`{number, issue, timeline, next_cursor}\` or
      \`{number, error: {status, code, message}}\`, in the order asked for.
    `,
    examples: [
      ["Just the header and status", "$0 issue view 16 --brief"],
      ["What happened lately", "$0 issue view 16 --timeline --last 10"],
      ["Scan a whole batch at once", "$0 issue view 12 15 23 --brief"],
    ],
  });

  numbers = Option.Rest({ required: 1 });
  brief = Option.Boolean("--brief", false, {
    description: "Header and meta only — no body, no timeline",
  });
  timelineOnly = Option.Boolean("--timeline", false, {
    description: "Skip the body, keep the timeline",
  });
  last = Option.String("--last", {
    description: "Keep only the newest N timeline entries",
  });
  metadata = Option.Array("--metadata", [], {
    description: "Also show metadata in these namespaces (* = all)",
  });
  includeHidden = Option.Boolean("--include-hidden", false, {
    description: "Print hidden comments in full instead of a placeholder",
  });

  protected async run(client: TodouClient): Promise<number> {
    if (this.brief && this.timelineOnly) {
      throw new CliError(
        "--brief and --timeline ask for opposite halves of the card",
        "drop one — `--brief` is header+meta, `--timeline` is the timeline",
      );
    }
    if (this.brief && this.last !== undefined) {
      throw new CliError(
        "--brief prints no timeline for --last to trim",
        "use `--timeline --last N` for the newest N entries",
      );
    }
    const last =
      this.last === undefined
        ? undefined
        : parsePositiveInt(this.last, "--last");
    const { project, numbers, asTyped } = await this.resolveIssueRefs(
      client,
      this.numbers,
    );

    const paint = makePainter(this.context.stdout, this.context.env);
    // Concurrent, because the whole point of a batch is not paying for it
    // card by card; the input order is restored for output either way.
    const [requestPrefix, directory, cards] = await Promise.all([
      fetchRefPrefix(client, project),
      fetchProjectDirectory(client),
      Promise.all(
        numbers.map((n, i) =>
          this.fetchCard(client, project, n, last, asTyped[i]),
        ),
      ),
    ]);

    // A card that followed a move spells its number in the format of the
    // project it landed in, so the prefix has to be fetched per project that
    // actually turned up. `fetchReferenceConfig` memoises per project and
    // answers null instead of throwing, so the extra asks cost nothing and
    // cannot fail the view.
    const prefixes = new Map<string, string | null>([[project, requestPrefix]]);
    await Promise.all(
      [...new Set(cards.map((card) => card.slug))]
        .filter((slug) => !prefixes.has(slug))
        .map(async (slug) =>
          prefixes.set(slug, await fetchRefPrefix(client, slug)),
        ),
    );
    const refOf = (card: ViewedIssue): CardRef => {
      const prefix = prefixes.get(card.slug) ?? null;
      return {
        prefix,
        projectSlug: card.slug,
        spelled: this.spellRef(card, prefix),
        slugOfProject: directory.slugOf,
        projectId: directory.idOf(card.slug) ?? undefined,
      };
    };

    // One number is the old command, down to the byte: the failure is the
    // command's failure, and the payload keeps the shape scripts read.
    const only = cards.length === 1 ? (cards[0] as ViewedIssue) : undefined;
    if (only !== undefined) {
      if (only.error !== undefined) throw only.error;
      this.output(this.jsonCard(only, refOf(only), { envelope: true }), () =>
        this.withHiddenHint(
          this.renderCard(only, paint, refOf(only)),
          cards,
          paint,
        ),
      );
      await this.markRead(client, only);
      return 0;
    }

    this.output(
      {
        items: cards.map((card) => this.jsonCard(card, refOf(card), {})),
        // One `ref_format` cannot describe several projects, so the envelope
        // of a batch describes the request; each card's own `ref` is the
        // authority on how that card is spelled.
        ref_format: refFormat(requestPrefix),
      },
      () =>
        this.withHiddenHint(
          cards
            .map((card) => this.renderCard(card, paint, refOf(card)))
            .join(`\n\n${paint("dim", CARD_DIVIDER)}\n\n`),
          cards,
          paint,
        ),
    );
    for (const card of cards) await this.markRead(client, card);
    return cards.some((card) => card.error !== undefined) ? 1 : 0;
  }

  /**
   * A card reached by following a move carries its landing project's name,
   * because the bare number reads as a card of the project that was asked
   * for — and in the case that turned this up, that was a different card
   * that really existed there (T-246). Both spellings are accepted back as
   * arguments, so the line stays copy-pasteable.
   */
  private spellRef(card: ViewedIssue, prefix: string | null): string {
    const ref = formatRef(prefix, card.number);
    return card.movedFrom === undefined ? ref : `${card.slug}/${ref}`;
  }

  /**
   * One card's payload. A `TodouError` is the card's own outcome, not the
   * batch's — anything else is a bug or an outage and is left to blow up.
   */
  private async fetchCard(
    client: TodouClient,
    project: string,
    number: number,
    last: number | undefined,
    asTyped?: string,
  ): Promise<ViewedIssue> {
    try {
      const issue = await client.getIssue(project, number, {
        // Absent unless asked for, so a plain `issue view` sends the same
        // request and prints the same bytes it did before (T-282).
        ...(this.metadata.length === 0
          ? {}
          : { metadata: selectorOf(this.metadata) }),
      });
      if (this.brief)
        return { number, slug: project, issue, timeline: [], omitted: 0 };
      const { items: drained, cursor } = await drainTimeline(
        client,
        project,
        number,
        { includeHidden: this.includeHidden },
      );
      // `--last` counts placeholders, not the comments behind them: on a card
      // whose tail is all hidden, slicing entries first would answer ten
      // placeholders and not one body (T-281).
      const units = this.includeHidden
        ? drained.map((item) => item as TimelineUnit)
        : groupHiddenRuns(drained);
      const kept = last === undefined ? units : units.slice(-last);
      return {
        number,
        slug: project,
        issue,
        timeline: kept.flatMap(unitItems),
        omitted: units.length - kept.length,
        ...(cursor === undefined ? {} : { cursor }),
      };
    } catch (error) {
      // A card that moved is still readable — at its new address. Following
      // it here rather than erroring is what makes an old ref in a script
      // keep working; the note says where it went.
      if (error instanceof MovedError) {
        const { slug, number: landed } = error.movedTo;
        const card = await this.fetchCard(client, slug, landed, last, asTyped);
        // Overwriting on the way out of a chain of moves is deliberate: the
        // note names the address that was asked for, not the middle hops.
        return {
          ...card,
          movedFrom: {
            slug: project,
            number,
            ...(asTyped === undefined ? {} : { asTyped }),
          },
        };
      }
      if (!(error instanceof TodouError)) throw error;
      return { number, slug: project, timeline: [], omitted: 0, error };
    }
  }

  /**
   * The hint goes on the whole output, once, however many cards collapsed
   * something: it explains the gap, and a batch of eight cards needs that
   * explained once.
   */
  private withHiddenHint(
    text: string,
    cards: ViewedIssue[],
    paint: Painter,
  ): string {
    if (this.includeHidden) return text;
    const collapsed = cards.some((card) => hasHiddenRun(card.timeline));
    return collapsed ? `${text}\n\n${paint("dim", HIDDEN_HINT)}` : text;
  }

  private renderCard(card: ViewedIssue, paint: Painter, ref: CardRef): string {
    if (card.issue === undefined) {
      const error = card.error as TodouError;
      const spelled = paint("bold", ref.spelled);
      return `${spelled} · error: ${inline(error.message)} (${error.status})`;
    }
    const moved =
      card.movedFrom === undefined
        ? ""
        : `${paint("dim", `moved from ${movedFromRef(card.movedFrom)}`)}\n`;
    return (
      moved +
      renderIssue(
        card.issue,
        card.timeline,
        card.cursor,
        paint,
        ref,
        this.brief
          ? {}
          : {
              body: !this.timelineOnly,
              omitted: card.omitted,
              collapseHidden: !this.includeHidden,
            },
      )
    );
  }

  private jsonCard(
    card: ViewedIssue,
    ref: CardRef,
    opts: { envelope?: boolean },
  ): Record<string, unknown> {
    const head = opts.envelope ? {} : { number: card.number };
    // A single card's envelope describes that card, so it states the format
    // of the project the card was read from.
    const tail = opts.envelope ? { ref_format: refFormat(ref.prefix) } : {};
    if (card.issue === undefined) {
      const error = card.error as TodouError;
      return {
        ...head,
        error: {
          status: error.status,
          code: error.code,
          message: error.message,
        },
        ...tail,
      };
    }
    return {
      ...head,
      issue: { ...card.issue, ref: ref.spelled },
      // The human output says `moved from …`; without this a script could
      // not tell it had been handed a card of another project at all.
      // `slug`/`number` stay the address that was asked for whatever the
      // caller typed, so a script reading them is unaffected by `as_typed`.
      ...(card.movedFrom === undefined
        ? {}
        : {
            moved_from: {
              slug: card.movedFrom.slug,
              number: card.movedFrom.number,
              ...(card.movedFrom.asTyped === undefined
                ? {}
                : { as_typed: card.movedFrom.asTyped }),
            },
          }),
      // `--brief` fetched no timeline, so it reports none — the same
      // omission the human output makes.
      ...(this.brief
        ? {}
        : { timeline: card.timeline, next_cursor: card.cursor ?? null }),
      ...tail,
    };
  }

  /**
   * Viewing advances the server-side read position (T-46), pinned to the
   * newest entry actually shown so anything landing after the fetch stays
   * unread. After the output on purpose, and best-effort: an old server
   * (404) or a network blip must never fail the view itself. A card that
   * failed to load, and every card under `--brief`, showed nothing and so
   * read nothing.
   */
  private async markRead(
    client: TodouClient,
    card: ViewedIssue,
  ): Promise<void> {
    if (this.brief || card.issue === undefined) return;
    const tail = card.timeline.at(-1)?.created_at;
    try {
      await client.markIssueRead(
        card.slug,
        card.number,
        tail === undefined ? {} : { up_to: tail },
      );
    } catch {
      // Markers refresh on the next successful view.
    }
  }
}

export class IssueEventsCommand extends ProjectCommand {
  static paths = [["issue", "events"]];
  static usage = Command.Usage({
    description: "Show an issue's events — the timeline minus the comments",
    details: `
      \`<number>\` also accepts \`<project>/<number>\` or a full issue URL.

      The audit half of a card: who moved the status, who assigned whom,
      which spec version landed. Every line starts with \`event <id> ·\`,
      the id \`#event-<id>\` links to — spelled out because comment ids and
      event ids are separate sequences and a bare number would be
      ambiguous. The other half is \`comment list\`.

      \`--type\` takes \`issue watch\`'s spellings and filters server-side,
      \`comment\` included when that is what you want. Without it the drain
      is unfiltered and the comments are dropped here instead — asking the
      server for every event type by name would silently miss whichever
      type it learned after this CLI was built.

      Like \`issue view --brief\`, this **does not advance the read
      marker**: half a card is not a read card. \`--json\` emits one
      document — \`{events, next_cursor, ref_format}\` — not the NDJSON a
      watch streams, because this read is bounded.
    `,
    examples: [
      ["Who touched this card, and when", "$0 issue events 16"],
      ["Only the links in", "$0 issue events 16 --type referenced"],
      ["The last thing that happened", "$0 issue events 16 --last 1"],
    ],
  });

  number = Option.String({ required: true });
  types = Option.String("--type", {
    description: `Comma-separated filter: ${TimelineFilterType.options.join(", ")}`,
  });
  last = Option.String("--last", {
    description: "Keep only the newest N events",
  });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const last =
      this.last === undefined
        ? undefined
        : parsePositiveInt(this.last, "--last");
    const types =
      this.types === undefined ? undefined : normalizeTypes(this.types);

    const { items, cursor } = await drainTimeline(client, project, number, {
      types,
    });
    // An explicit --type is the caller's own list and is left alone; the
    // default drops exactly what `comment list` covers.
    const matched =
      types === undefined ? items.filter((i) => i.type !== "comment") : items;
    const events = last === undefined ? matched : matched.slice(-last);
    const omitted = matched.length - events.length;

    const spelling = await fetchRefSpelling(client, project);
    const refPrefix = spelling.refPrefix;
    const paint = makePainter(this.context.stdout, this.context.env);
    this.output(
      {
        events,
        next_cursor: cursor ?? null,
        ref_format: refFormat(refPrefix),
      },
      () =>
        [
          ...(events.length === 0
            ? [types === undefined ? "no events" : "nothing matches --type"]
            : []),
          ...(omitted > 0 ? [paint("dim", elision(omitted, "event"))] : []),
          // "event 3", not a bare "3": comment ids and event ids are
          // separate sequences that overlap, so an unqualified number reads
          // as whichever kind the reader happened to expect. A `--type
          // comment` entry needs no such qualifier — the comment renderer
          // heads it `#comment-<id>`, which says which sequence it is.
          ...events.map((item) =>
            item.type !== "event"
              ? renderTimelineItem(item, paint, {
                  issueNumber: number,
                  ...spelling,
                })
              : `${paint("dim", `event ${item.id} ·`)} ${renderTimelineItem(
                  item,
                  paint,
                  { issueNumber: number, ...spelling },
                )}`,
          ),
          ...(cursor === undefined
            ? []
            : [
                paint(
                  "dim",
                  `cursor: ${cursor} (issue watch --since <cursor>)`,
                ),
              ]),
        ].join("\n"),
    );
    // No markIssueRead: like `--brief`, a slice that hides every comment
    // cannot be what marks the card read (T-183).
  }
}

export class IssueRefsCommand extends ProjectCommand {
  static paths = [["issue", "refs"]];
  static usage = Command.Usage({
    description: "Show the cards linking to an issue and the cards it links to",
    details: `
      \`<number>\` also accepts \`<project>/<number>\` or a full issue URL.

      \`linked from\` counts a link that has since been edited out of its
      card; \`links to\` reads this card's body and comments as they stand
      now. Each card appears once per side, at its current address, with
      the first place the link was written and \`+N\` for the rest. \`⇄\`
      marks a card on both sides.

      \`--json\` prints the endpoint's response as it is.
    `,
    examples: [
      ["Who mentioned this card", "$0 issue refs 16"],
      ["The same, for a script", "$0 issue refs 16 --json"],
    ],
  });

  number = Option.String({ required: true });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const refs = await client.getIssueReferences(project, number);
    if (this.json) {
      this.output(refs, () => "");
      return;
    }

    const spelling = await fetchRefSpelling(client, project);
    const origin = { ...spelling, project };
    const targetOf = (entry: IssueReferenceEntry) =>
      referenceTarget(
        { by_project_id: entry.project_id, by_issue: entry.number },
        origin,
      );
    const wanted = new Map<string, Set<number>>();
    for (const entry of [...refs.linked_from, ...refs.links_to]) {
      const target = targetOf(entry);
      if (target?.slug == null) continue;
      const group = wanted.get(target.slug) ?? new Set<number>();
      group.add(target.number);
      wanted.set(target.slug, group);
    }
    const titles = new Map(
      await Promise.all(
        [...wanted].map(
          async ([slug, numbers]) =>
            [slug, await listTitles(client, slug, [...numbers])] as const,
        ),
      ),
    );

    const keyOf = (e: IssueReferenceEntry) => `${e.project_id}/${e.number}`;
    const to = new Set(refs.links_to.map(keyOf));
    const both = new Set(
      refs.linked_from.map(keyOf).filter((key) => to.has(key)),
    );
    const paint = makePainter(this.context.stdout, this.context.env);
    const line = (entry: IssueReferenceEntry) => {
      const target = targetOf(entry);
      const ref = target?.ref ?? `${entry.project_id}/${entry.number}`;
      const title =
        target?.slug == null
          ? undefined
          : titles.get(target.slug)?.get(target.number);
      const place =
        entry.comment_id === null ? "body" : commentRef(entry.comment_id);
      const more = entry.more > 0 ? ` +${entry.more}` : "";
      return [
        `  ${ref}`,
        ...(title === undefined ? [] : [titleText({ title })]),
        paint("dim", `(${place}${more})`),
        ...(both.has(keyOf(entry)) ? ["⇄"] : []),
      ].join("  ");
    };
    const section = (heading: string, entries: IssueReferenceEntry[]) => [
      `${heading} (${entries.length})`,
      ...(entries.length === 0 ? ["  none"] : entries.map(line)),
    ];
    this.output(refs, () =>
      [
        ...section("linked from", refs.linked_from),
        ...section("links to", refs.links_to),
      ].join("\n"),
    );
  }
}

export class IssueWatchCommand extends ProjectCommand {
  static paths = [["issue", "watch"]];
  static usage = Command.Usage({
    description: "Wait for new timeline activity on an issue",
    details: `
      Prints timeline entries that appear after \`--since <cursor>\` (cursors
      come from \`issue view --json\`, this command's own output, or a prior
      watch). Without \`--since\`, watching starts at "now" and history is
      skipped.

      One's own entries are skipped, the same way \`todou watch\` skips
      them: "one's own" means this agent session, so sibling agents sharing
      a machine account stay visible, and entries carrying no agent session
      (the web UI, a shell without a harness) are judged by account.
      \`--any-actor\` keeps everything; \`--exclude-actor\` replaces the
      default with one named account.

      Blocks until something new arrives or \`--timeout\` elapses; \`--poll\`
      checks once and returns immediately. Exit codes: 0 = new entries were
      printed, or a \`--poll\` finished its one check, news or not;
      3 = a blocking watch timed out with nothing new; 1 = error; 4 = gave
      up on a network outage (see below). Under \`--forever\` only 0 and 1
      remain.

      Without \`--json\` an entry prints as one block: a header line —
      \`<ref> #comment-<id> <who> <what> <when>:\` — and then the comment's
      body **in full**, so a reader of the stream sees what was said rather
      than its first fifth. Continuation lines are indented two spaces,
      which keeps a \`^\\S\` split one-entry-per-piece and leaves a fenced
      code block inside a body intact: a line that is not indented is the
      CLI's own, and \`--json\` has the text exactly as it was written.
      \`<who>\` is \`@login [marks] (display name)\`, where \`[agent]\` is an
      agent's account and \`[guest]\` a guest of the project. An entry an
      agent wrote names its harness and session after the author —
      \`(claude-code, <session>)\` — which is how sibling sessions sharing a
      machine account are told apart, and it is the same session id this
      command filters on. A
      comment carrying questions has them appended: each question and its
      option labels, descriptions left out. The batch ends with its
      \`cursor:\` line, as before.

      Two kinds of entry are about a card rather than about a change, and
      both name it: an \`opened\` entry carries the card's title, quoted, and
      then its body in the same block shape a comment uses; a reference
      carries the title of the card it came from, spelled that project's way
      (\`by acme#31 "…"\`) when it is not this one. **A title is never
      cut** — not by \`--summary\`, which governs bodies. A card that cannot
      be read — trashed, moved away, or a read that failed — leaves the line
      exactly as it was, title and all absent.

      \`--summary\` asks for the stricter shape instead: exactly one line
      per entry, body folded onto it and cut. Bare it means
      ${BARE_SUMMARY_CHARS} characters, \`--summary=<n>\` picks the width,
      and \`--summary=0\` is the default again — the whole body. **Only the
      \`=\` form is accepted**: a flag whose argument is optional cannot
      also take a space-separated one, so \`--summary 10\` fails with an
      extraneous-argument error instead of quietly cutting at 10.
      \`--json\` has always emitted whole bodies and is untouched, so the
      two modes now agree on their default.

      \`--poll --print-cursor\` writes the next cursor alone to stdout and
      exits 0 whether or not anything was new — the cursor is the product,
      so "nothing new" is not a failure. That is the whole of bootstrapping
      a position: \`cursor=$(todou issue watch <n> --poll --print-cursor)\`,
      with no JSON and no \`jq\` in the way. It conflicts with \`--json\`,
      which already ends its batch with a cursor record. A card that has
      moved prints nothing and exits 1: its re-anchored cursor is a position
      in another project, and handing that back as this card's would be
      worse than capturing nothing.

      \`--json\` emits NDJSON: one compact JSON record per line, so a file
      this is appended to stays parseable line by line. Item lines have the
      shape they always had, and the batch ends with one
      \`{"type":"cursor","next_cursor":…,"ref_format":…}\` record; feed
      that next_cursor back into \`--since\` to never miss or repeat an
      entry, and resume from the **last** cursor record seen. An empty poll
      prints that record alone. Timeline entries carry no issue number, so
      \`ref_format\` (\`{prefix, token}\`) is where this project's ref
      spelling comes from: \`token + number\`.

      Each item line also carries \`cursor\`, its own resume position, so a
      consumer can persist its place per entry rather than per batch. A
      server predating T-667 sends none, and the line then has no
      \`cursor\`; the batch's cursor record is unchanged either way.
      \`--rendered\` adds \`rendered\`: the block the same entry prints
      without \`--json\`, \`--summary\` included, with no colour and without
      the batch's \`since:\`/\`cursor:\` lines.

      stdout carries data only — retry progress and other notes go to
      stderr — so redirect them apart (\`> feed.ndjson 2> feed.err\`)
      rather than merging them with \`2>&1\`. Migrating off the old
      \`{ items, next_cursor }\` envelope (v0.2.0):
      \`jq -r .next_cursor\` becomes
      \`jq -r 'select(.type=="cursor").next_cursor'\`, and \`jq .items[]\`
      becomes \`jq 'select(.type!="cursor")'\`; bootstrapping a cursor from
      an empty poll needs no change.

      Transient failures (connection refused/reset, a request left without
      an answer for a minute, 5xx) are retried with exponential backoff and
      jitter: a blocking watch keeps retrying for at least ~2 minutes (14
      consecutive failures — enough to ride out a slow deploy restart);
      \`--poll\` fails fast after 3. Each one is a line on stderr, saying how
      long they have gone on once that passes a minute. Exhausting the budget
      exits 4 — unlike 1, just rerun with the same \`--since\` cursor and
      nothing is missed or repeated.

      \`--forever\` makes the wait one trustworthy call, with no re-run loop
      around it: it never exits on a timeout and never gives up on an
      outage, so it returns only with entries (0) or a fatal error (1).
      Across every retry and every quiet phase it re-drains from the cursor
      it already holds, never a fresh "now", so entries landing in a gap are
      delivered rather than skipped. \`--timeout\` then means the heartbeat
      interval (default 600s): one \`still watching — nothing new in …\`
      line to stderr per elapsed interval, which is how a reader tells
      waiting apart from wedged. Conflicts with \`--poll\`.

      Entries come in two tiers. Minor ones — references, attachments
      added or deleted, resolved spec comments, and a block edge seen from
      the blocker's end — are held up to \`--defer\` seconds (default 300)
      and leave with the next batch of anything else; everything else is
      urgent. \`--debounce N\` batches a burst of urgent entries into one
      wake-up: an urgent entry is due N seconds after it *happened* (its
      \`created_at\`), a minor one \`--defer\` seconds after, and everything
      held goes out together when the earliest is due — a later arrival
      never pushes that back. A resume whose \`--since\` back-fills old
      history is already past due and returns immediately. \`--timeout\`
      only bounds the quiet phase, which held minor entries do not end: a
      watch that catches urgent news right before the deadline still gets
      its full window, and one that reaches it holding only minor entries
      returns them with exit 0. \`--type\` does not change a tier, so ask
      for \`--defer 0\` alongside \`--type referenced\`. \`--poll\` ignores
      both windows. \`--debounce\` is off by default — the first urgent
      entry returns immediately, and \`--debounce 0\` says the same
      explicitly.

      \`--follow\` stops the watch from exiting with its first batch: it
      stays resident and delivers every batch as it arrives, which spares an
      agent a tool call per batch — and spares it forgetting to re-open the
      watch at all. It implies \`--forever\` and defaults \`--debounce\` to
      15 seconds. Under \`--json\` on stdout both windows default to 0, as a
      script reading lines pays nothing per batch; conflicts with
      \`--poll\` and \`--print-cursor\`.

      The transport is explicit, never guessed. \`--follow\` and
      \`--follow=stdout\` write each batch to stdout in the format above,
      which is what a supervisor that runs a command and reads its output
      wants. \`--follow=uds\` (alias \`--follow=claude-code-messaging\`)
      instead pushes each batch as a message into the agent session that
      started this command, and refuses up front where there is none to push
      to — Claude Code offers that socket itself, omp once
      \`todou integration install omp\` has been run in it, and
      \`todou agent how-to-watch\` answers for the session you are in.
      Auto-detection would get the first case wrong: a supervisor runs this
      command *from* the session, so the socket is in its environment too.

      Under \`--follow=uds\` stdout stays empty while pushing works — a
      background task's stdout is delivered in full when the process exits,
      so printing as well as pushing would hand every batch over twice. Each
      push carries the range it covers as \`since:\` and \`cursor:\` lines,
      and one push's \`cursor\` is the next one's \`since\`, so a reader can
      see for itself that nothing went missing. The receiving session names
      the sender \`todou-watch-<slug>-<number>\`, which is how a batch from
      this card is told apart from one a project-wide \`todou watch\` sent.

      A server that gives no usable answer for five minutes is news too, and
      stderr does not reach that session: one push says so and how long it
      has been, and another says when the server is back.

      Delivery is confirmed, and an unconfirmable push degrades rather than
      going out blind. If the receiving session holds, refuses or drops a
      message — or its socket is gone — the watch writes the batches it
      cannot account for, plus the cursor, to stdout, explains itself on
      stderr, and exits 0: exactly the pre-\`--follow\` behaviour, only with
      the accumulated batches. Nothing is lost on the way there: a push that
      fails to write is re-sent with the next batch, and every exit path —
      including a fatal error — flushes the unconfirmed entries and the
      position first, so a restart resumes from that \`--since\`.

      \`--follow=codex\` instead delivers into the Codex thread named by
      \`CODEX_THREAD_ID\` through \`codex queue\`, including in the App over
      SSH. Each batch waits for the current turn to end and starts a later
      turn, so activity for another card is not absorbed by the current work.
      Requires \`codex\` on PATH or an absolute \`TODOU_CODEX_BIN\`.
      Failed or uncertain queue admission stops and prints the
      unconfirmed events and cursor; inspect the chat before replaying. It
      never retries an uncertain push.

      A card that moves mid-watch is not followed, with or without
      \`--follow\`: a single-issue cursor is a row position in the project
      the card has left, so the watch hands back the new ref and a cursor to
      re-anchor from and leaves reopening the watch to the caller.
    `,
    examples: [
      [
        "Wait up to 5 minutes for anything new",
        "todou issue watch 33 --timeout 300",
      ],
      [
        "One-shot poll for new comments since a cursor",
        'todou issue watch 33 --poll --since "$CURSOR" --type comment',
      ],
      [
        "One line per entry instead of whole bodies (note the `=`)",
        "todou issue watch 33 --poll --summary=120",
      ],
      [
        "Bootstrap a cursor at now",
        "cursor=$(todou issue watch 33 --poll --print-cursor)",
      ],
      [
        "Batch a burst of edits into one wake-up",
        "todou issue watch 33 --timeout 3300 --debounce 45",
      ],
      [
        "Wait for a verdict, however long it takes",
        'todou issue watch 33 --since "$CURSOR" --debounce 15 --forever',
      ],
      [
        "Stay resident and push each batch into this Claude Code session",
        "todou issue watch 33 --follow=uds",
      ],
      [
        "Stay resident and stream one JSON line per entry, with its text",
        "todou issue watch 33 --json --rendered --follow",
      ],
      [
        "Feed a script, line by line",
        'todou issue watch 33 --poll --since "$CURSOR" --json | jq -r \'select(.type=="comment").body\'',
      ],
    ],
  });

  number = Option.String({ required: true });
  since = Option.String("--since", {
    description: "Only entries after this cursor (default: now)",
  });
  invisible = Option.Boolean("--invisible", false, {
    description: "Do not show this watch to others as a live watcher",
  });
  poll = Option.Boolean("--poll", false, {
    description: "Check once and exit instead of blocking",
  });
  forever = Option.Boolean("--forever", false, {
    description:
      "Wait until entries arrive or a fatal error — never time out, retry outages indefinitely (conflicts with --poll)",
  });
  timeout = Option.String("--timeout", {
    description:
      "Give up after this many seconds (default 60; with --forever, seconds between heartbeats, default 600)",
  });
  interval = Option.String("--interval", {
    description: "Seconds between server polls (default 2)",
  });
  debounce = Option.String("--debounce", {
    description:
      "Batch urgent entries until this many seconds after the first one happened (default: return immediately; 15 with --follow)",
  });
  defer = deferOption();
  types = Option.String("--type", {
    description: `Comma-separated filter: ${TimelineFilterType.options.join(", ")}`,
  });
  excludeActor = Option.String("--exclude-actor", {
    description: 'Ignore entries by this login ("me" = the current token)',
  });
  anyActor = Option.Boolean("--any-actor", false, {
    description: "Include one's own entries too",
  });
  summary = Option.String("--summary", {
    tolerateBoolean: true,
    description: `Truncate bodies to this many chars, one line per entry (bare --summary = ${BARE_SUMMARY_CHARS}; default 0 = the whole body; --summary=<n> only, not --summary <n>)`,
  });
  printCursor = Option.Boolean("--print-cursor", false, {
    description: "With --poll: print the next cursor alone and exit 0",
  });
  rendered = Option.Boolean("--rendered", false, {
    description:
      "With --json: add each entry's human-readable block as `rendered`",
  });
  follow = followOption();

  protected bindWatchOwner(): boolean {
    return !this.poll;
  }

  protected async run(client: TodouClient): Promise<number> {
    // Ahead of resolveIssueRef, which is a network round trip: `--follow=uds`
    // with no socket in the environment fails whatever the card turns out to
    // be, so there is nothing to look up first. Same "before any I/O" rule
    // `todou watch` keeps, and the same fact a test can assert — no calls.
    //
    // Read once and carried down to `openFollow`: the refusal here and the
    // dial there have to be talking about the same endpoint.
    const messaging: HarnessMessaging =
      this.watchLifetime?.owner ??
      (await harnessMessaging(this.context.env, this.context.processTree));
    const transport = followTransport({
      raw: this.follow,
      poll: this.poll,
      printCursor: this.printCursor,
      socket: messaging.socket,
      codex: messaging.codex,
    });
    checkPrintCursor(this.printCursor, { poll: this.poll, json: this.json });
    checkRendered(this.rendered, this.json);
    const { project, number } = await this.resolveIssueRef(client, this.number);
    // A standing watch is a `--forever` watch with somewhere to deliver to:
    // it must never come back empty-handed either, and the conflict with
    // --poll is already refused above, so watchMode cannot object.
    const mode = watchMode(this.poll, this.forever || transport !== null);
    const retry = watchRetryOptions(
      mode,
      (line) => this.note(line),
      this.clock,
    );
    retry.signal = this.watchLifetime?.signal;
    const types =
      this.types === undefined ? undefined : normalizeTypes(this.types);
    const self = await this.resolveFilter(client, project, retry);
    const timeoutSec = watchTimeoutSec(this.timeout, mode);
    const intervalSec =
      this.interval === undefined
        ? 2
        : parseSeconds(this.interval, "--interval");
    const { debounceSec, deferSec } = batchingWindows({
      debounce: this.debounce,
      defer: this.defer,
      transport,
      json: this.json,
    });
    const summaryChars =
      this.summary === undefined || this.summary === false
        ? 0
        : this.summary === true
          ? BARE_SUMMARY_CHARS
          : parsePositiveInt(this.summary, "--summary", { zero: true });

    // Baseline before the loop: the newest entry regardless of filter, so
    // "from now" never replays history. Also 404s early on a bad number.
    let baseline: string | undefined;
    try {
      baseline =
        this.since ??
        (await retryTransient(
          () => tailCursor(client, project, number),
          retry,
        )) ??
        undefined;
    } catch (error) {
      // A single-issue cursor is a row position in the source database, so
      // it cannot survive the move. Rather than follow silently and resume
      // from a position that means nothing there, hand back the new ref and
      // a cursor to re-anchor from, and let the caller decide.
      if (!(error instanceof MovedError)) throw error;
      const { slug, number: landed } = error.movedTo;
      const cursor = await arrivalCursor(client, slug, landed);
      if (this.printCursor) {
        // A command substitution would capture the prose below whole and
        // call it a cursor, and the re-anchored cursor is a position in
        // another project: handing that back as this card's is worse than
        // capturing nothing.
        throw new CliError(
          `this issue moved to ${slug}/${landed}`,
          cursor === null
            ? `re-open the watch there: todou issue watch ${shellArg(`${slug}/${landed}`)} --poll --print-cursor`
            : `re-anchor with: todou issue watch ${shellArg(`${slug}/${landed}`)} --since ${shellArg(cursor)}`,
        );
      }
      this.output({ moved_to: error.movedTo, cursor }, () =>
        [
          `moved to ${slug}/${landed}`,
          ...(cursor === null
            ? []
            : [
                `re-anchor with: todou issue watch ${shellArg(`${slug}/${landed}`)} --since ${shellArg(cursor)}`,
              ]),
        ].join("\n"),
      );
      return 0;
    }
    const paint = makePainter(this.context.stdout, this.context.env);
    const spelling = await fetchRefSpelling(client, project);
    const { refPrefix } = spelling;
    // Timeline entries carry no issue number of their own, so the envelope
    // is the only place a watcher can read the project's ref format off.
    const ref_format = refFormat(refPrefix);
    // A batch nobody will read as prose pays for no card titles; see the
    // same predicate in commands/watch.ts.
    const wantsCards =
      transport === "uds" || this.rendered || (!this.json && !this.printCursor);
    // Resolved by the drain below, read at render time (T-286).
    const cards = activityCards(client);
    // A push body is read by a model, never by a terminal: makePainter with
    // no stream sees no isTTY and hands back the identity function.
    const plain = makePainter(undefined, this.context.env);
    // One renderer behind all three consumers — the one-shot batch, a
    // standing batch on stdout, and a push body — so no reader ever has to
    // reconcile two spellings of the same entry. `--rendered` is a fourth,
    // which is why the per-entry half stands on its own.
    const renderOne = (
      item: TimelineItem,
      pen: ReturnType<typeof makePainter>,
    ) =>
      renderActivityLine(item, pen, {
        ...spelling,
        refLabel: formatRef(refPrefix, number),
        issueNumber: number,
        summaryChars,
        project,
        cardOf: cards.cardOf,
        nameOf: cards.nameOf,
      });
    const renderHuman = (
      items: TimelineItem[],
      since: string | undefined,
      cursor: string | undefined,
      pen: ReturnType<typeof makePainter>,
    ) =>
      [
        ...items.map((item) => renderOne(item, pen)),
        ...cursorLines(since, cursor, pen),
      ].join("\n");
    const emit = (
      items: TimelineItem[],
      since: string | undefined,
      cursor: string | undefined,
    ) =>
      this.outputBatch(
        [
          ...(this.rendered
            ? items.map((item) => ({
                ...item,
                rendered: printable(renderOne(item, plain)),
              }))
            : items),
          cursorRecord(cursor, ref_format),
        ],
        () => renderHuman(items, since, cursor, paint),
      );
    const emitCursorOnly = (cursor: string | undefined) => {
      this.print(printableCursor(cursor, "on this issue"));
    };
    // Transport, not truth (T-123): the feed only says "there may be
    // something to pull", so the cursor, the filters and the exit codes are
    // the same code as when this polled. A watch on one card narrows the
    // feed to that card — see openChangeNudges on why an event carrying no
    // issue number still wakes us. `--poll` drains once, so a subscription
    // would be pure overhead.
    const nudges = this.poll
      ? null
      : await openChangeNudges({
          client,
          projects: new Set([project]),
          issue: number,
          intervalSec,
          clock: this.clock,
          declare: this.invisible ? undefined : { kind: "watch" },
          context: () => this.liveAgentContext(),
        });
    // The ref a header and a following line share: prefix-less projects
    // spell a card `<slug>/<number>` rather than an ambiguous `#N`.
    const issueRef =
      refPrefix === null
        ? `${project}/${number}`
        : formatRef(refPrefix, number);
    try {
      const follow = await openFollow<TimelineItem>({
        transport,
        // The header is there to be re-run by hand, and that form names no
        // project and needs quoting to survive a shell.
        label: `todou issue watch ${shellArg(issueRef)}`,
        // An identifier, not a ref: `slug-number` is already unique and
        // short, and the ref spelling has a job of its own in the label.
        subject: `${project}-${number}`,
        following: issueRef,
        baseline,
        intervalSec,
        wait: nudges?.wait,
        lastAlive: nudges?.lastAlive,
        render: (items, since, cursor) =>
          renderHuman(items, since, cursor, plain),
        emit,
        messaging,
        frame: this.pushFrame(),
        session: () => this.ownSession(),
        home: this.context.home,
        clock: this.clock,
        signal: this.watchLifetime?.signal,
        note: (line) => this.note(line),
        open: this.context.openPeerPush,
      });
      try {
        return await runWatchLoop<TimelineItem>({
          ...mode,
          timeoutSec,
          intervalSec,
          batching: { debounceSec, deferSec, isMinor },
          baseline,
          retry: { ...retry, outage: follow.outage },
          clock: this.clock,
          wait: follow.wait,
          afterItems: clearCardsAfterBatch(cards, follow.afterItems),
          shouldStop: follow.shouldStop,
          signal: follow.signal,
          onStop: follow.stopped,
          onQuiet: (cursor, totalMs, held) => {
            follow.seen(cursor);
            this.note(quietNote("still watching", timeoutSec, totalMs, held));
          },
          drain: async (after) => {
            const page = await drainTimeline(client, project, number, {
              after,
              types,
              ...(await self.params()),
            });
            if (wantsCards) {
              await cards.add(
                page.items.map((item) => ({
                  ...spelling,
                  item,
                  project,
                  number,
                })),
              );
            }
            return page;
          },
          onItems: (items, cursor) => {
            follow.seen(cursor);
            if (this.printCursor) return emitCursorOnly(cursor);
            if (!follow.silent) emit(items, follow.since(), cursor);
          },
          onEmpty: (cursor) => {
            if (this.printCursor) return emitCursorOnly(cursor);
            this.outputBatch([cursorRecord(cursor, ref_format)], () =>
              [
                this.poll
                  ? "no new activity"
                  : `no new activity within ${timeoutSec}s`,
                ...(cursor === undefined
                  ? []
                  : [paint("dim", `cursor: ${cursor}`)]),
              ].join("\n"),
            );
          },
        });
      } finally {
        await follow.finish();
      }
    } finally {
      nudges?.close();
    }
  }

  /**
   * Whose entries to drop. The default is the self-filter `todou watch`
   * uses — the two commands answered "who is me?" differently until T-121,
   * which is how an agent ended up woken by its own comment. An explicit
   * --exclude-actor names an account instead, and cannot be combined with
   * --any-actor: one asks to drop entries, the other to keep them all.
   */
  private async resolveFilter(
    client: TodouClient,
    project: string,
    retry: RetryOptions,
  ): Promise<SelfFilterSource> {
    const named = this.excludeActor;
    if (named !== undefined) {
      if (this.anyActor) {
        throw new CliError(
          "--any-actor conflicts with --exclude-actor",
          "pass one or the other",
        );
      }
      const [excludeActor] = await retryTransient(
        () => resolveAssignees(client, project, [named]),
        retry,
      );
      return fixedSelfFilter({ excludeActor });
    }
    return this.anyActor
      ? fixedSelfFilter({})
      : resolveSelfFilter(client, this.sessionSource(), retry, (line) =>
          this.note(line),
        );
  }
}

/**
 * Where a watch should resume on the card's new home: the position of the
 * arrival itself, so everything the card has done since the move is
 * delivered and its copied history is not replayed.
 */
async function arrivalCursor(
  client: TodouClient,
  project: string,
  number: number,
): Promise<string | null> {
  const page = await client.getTimeline(project, number, {
    types: "moved_in",
    last: true,
    limit: 1,
  });
  return page.next_cursor ?? null;
}

/**
 * A mark belongs to an agent session, named by the header every write
 * carries (T-669). `--agent-context` is how one process marks a card for
 * another, so it stands in for the detected context on every request.
 */
abstract class IssueWatchMarkCommandBase extends ProjectCommand {
  numbers = Option.Rest({ required: 1 });
  agentContextFlag = Option.String("--agent-context", {
    description:
      'Mark as this agent session (JSON, e.g. \'{"agent":"claude-code","session_id":"…"}\') instead of the detected one',
  });

  protected override agentContextOverride(): AgentContext | undefined {
    if (this.agentContextFlag === undefined) return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(this.agentContextFlag);
    } catch {
      throw new CliError(
        "--agent-context is not valid JSON",
        `pass an object such as '{"agent":"claude-code","session_id":"…"}'`,
      );
    }
    const parsed = AgentContextSchema.safeParse(raw);
    if (!parsed.success) {
      throw new CliError(
        "--agent-context does not match the agent context shape",
        'it takes "agent" (required), "session_id" and "model"',
      );
    }
    return parsed.data;
  }

  /** Before any request: with no session to belong to, there is nothing to send. */
  protected requireAgentContext(): void {
    if (this.agentContext !== null) return;
    throw new CliError(
      "no agent context to watch as",
      `pass --agent-context '{"agent":…,"session_id":…}'`,
    );
  }
}

export class IssueWatchAddCommand extends IssueWatchMarkCommandBase {
  static paths = [
    ["issue", "watch-add"],
    ["issue", "watch-renew"],
  ];
  static usage = Command.Usage({
    description: "Mark cards as being worked on by an agent session",
    details: `
      Each \`<number>\` also accepts \`<project>/<number>\` or a full issue
      URL; all of them must be in one project. \`issue watch-renew\` is the
      same command under a second name.

      **A mark expires unless it is renewed.** Running this again before it
      does resets the expiry to now + \`--ttl\` (default 900 seconds, at
      most 3600); it never adds to what was left. Marks live in the
      server's memory, so a server restart drops them until the next
      renewal.

      The mark belongs to the agent session this process runs in, or to the
      one \`--agent-context\` names.
    `,
    examples: [
      [
        "Mark a card for an agent this process runs",
        `todou issue watch-add 16 --agent-context '{"agent":"claude-code","session_id":"s-demo"}'`,
      ],
      [
        "Renew several cards for ten minutes",
        "todou issue watch-renew 16 17 23 --ttl 600",
      ],
    ],
  });

  ttl = Option.String("--ttl", {
    description: "Seconds until the mark expires (default 900, at most 3600)",
  });

  protected async run(client: TodouClient): Promise<void> {
    this.requireAgentContext();
    let ttl: number | undefined;
    if (this.ttl !== undefined) {
      ttl = Number(this.ttl);
      if (!Number.isInteger(ttl)) {
        throw new CliError(
          `--ttl must be a whole number of seconds, got "${this.ttl}"`,
        );
      }
    }
    const { project, numbers } = await this.resolveIssueRefs(
      client,
      this.numbers,
    );
    const refPrefix = await fetchRefPrefix(client, project);
    const marks: IssueWatchMark[] = [];
    for (const number of numbers) {
      const mark = await client.watchIssue(
        project,
        number,
        ttl === undefined ? {} : { ttl_seconds: ttl },
      );
      marks.push(mark);
      // Streamed, so a batch that fails on card three has said which landed.
      if (!this.json) {
        this.print(
          `${formatRef(refPrefix, number)} watched until ${mark.expires_at}`,
        );
      }
    }
    if (this.json) this.output(marks, () => "");
  }
}

export class IssueWatchRemoveCommand extends IssueWatchMarkCommandBase {
  static paths = [["issue", "watch-remove"]];
  static usage = Command.Usage({
    description: "Remove an agent session's mark from cards",
    details: `
      Each \`<number>\` also accepts \`<project>/<number>\` or a full issue
      URL; all of them must be in one project. Removing a mark that is not
      there succeeds.
    `,
    examples: [
      [
        "Remove the mark set for an agent",
        `todou issue watch-remove 16 --agent-context '{"agent":"claude-code","session_id":"s-demo"}'`,
      ],
    ],
  });

  protected async run(client: TodouClient): Promise<void> {
    this.requireAgentContext();
    const { project, numbers } = await this.resolveIssueRefs(
      client,
      this.numbers,
    );
    const refPrefix = await fetchRefPrefix(client, project);
    for (const number of numbers) {
      await client.unwatchIssue(project, number);
      if (!this.json) {
        this.print(`${formatRef(refPrefix, number)} watch removed`);
      }
    }
    if (this.json) this.output([], () => "");
  }
}

export class IssueCreateCommand extends ProjectCommand {
  static paths = [["issue", "create"]];
  static usage = Command.Usage({
    description: "Create an issue",
    details:
      "A body alone is enough: `--title` may be left out, unless the project requires one.\n\ngh's short flags work too (`-t`, `-b`, `-F`, `-l`, `-a`). A `--label` the project does not have yet is created on the spot, with a color derived from its name.\n\n`issue edit`'s `--add-label`/`--add-assignee` are accepted here as plain aliases of `--label`/`--assignee` — a new issue has no existing set, so adding and setting coincide. `--remove-label`/`--remove-assignee` are refused for the same reason: there is nothing yet to remove.",
  });

  title = Option.String("-t,--title");
  body = Option.String("-b,--body");
  bodyFile = Option.String("-F,--body-file", {
    description: "Body from a file, or - for stdin",
  });
  allowBodyPath = Option.Boolean("--allow-body-path", false, {
    description: "Post a --body that is a path as literal text",
  });
  // `--add-label` is `issue edit`'s spelling, carried over as a pure alias:
  // with no existing set to add to, "add these" and "set these" are the same
  // request, and refusing the habit only costs a retry (T-193).
  labels = Option.Array("-l,--label,--labels,--add-label,--add-labels", [], {
    description: "Repeatable and comma-splittable; unknown names are created",
  });
  assignees = Option.Array(
    "-a,--assignee,--assignees,--add-assignee,--add-assignees",
    [],
  );
  status = Option.String("--status");
  // Declared only to be refused with a pointer: clipanion's own rejection
  // ("Unsupported option name") names no alternative, and this is the other
  // half of the edit habit --add-label answers above (T-193).
  removeLabels = Option.Array("--remove-label,--remove-labels", []);
  removeAssignees = Option.Array("--remove-assignee,--remove-assignees", []);

  protected async run(client: TodouClient): Promise<void> {
    const project = this.requireProject();
    if (this.removeLabels.length > 0) {
      throw new CliError(
        "a new issue has no labels to remove",
        "--remove-label belongs to `issue edit`; on create, `--label` names the labels the issue starts with",
      );
    }
    if (this.removeAssignees.length > 0) {
      throw new CliError(
        "a new issue has no assignees to remove",
        "--remove-assignee belongs to `issue edit`; on create, `--assignee` names the assignees the issue starts with",
      );
    }
    const body = await readBody({
      body: this.body,
      bodyFile: this.bodyFile,
      stdin: this.context.stdin,
      isTTY: isTTY(this.context.stdin),
      env: this.context.env,
      cwd: this.context.cwd,
      allowBodyPath: this.allowBodyPath,
      note: (line) => this.note(line),
    });
    const issue = await client.createIssue(project, {
      title: this.title ?? "",
      body,
      status_id: this.status
        ? (await resolveStatus(client, project, this.status)).id
        : undefined,
      label_ids: (
        await ensureLabels(client, project, splitCommaList(this.labels), (l) =>
          this.note(l),
        )
      ).map((l) => l.id),
      assignee_ids: await resolveAssignees(
        client,
        project,
        splitCommaList(this.assignees),
      ),
    });
    const created = withRef(issue, await fetchRefPrefix(client, project));
    this.output(created, () => `${created.ref} created: ${titleText(created)}`);
    await this.reportDiagrams(
      [await bodyDoc(body, this, `issue-${issue.number}.md`)],
      { kind: "issue", project, number: issue.number },
    );
  }
}

export class IssueEditCommand extends ProjectCommand {
  static paths = [
    ["issue", "edit"],
    ["issue", "update"],
  ];
  static usage = Command.Usage({
    description: "Edit one or more issues' fields, labels, or assignees",
    details: `
      Each \`<number>\` also accepts \`<project>/<number>\` or a full issue
      URL. \`issue update\` is an alias of \`issue edit\`; to change only the
      status there is also \`issue status <number> <status>\`.

      **Several numbers apply one set of flags to every card**, in the order
      given, all in the same project: \`issue edit 12 15 23 --status Next\`
      is the same as running the single-card edit three times. There is no
      per-card value — for different changes, make different calls — and
      \`--title\`/\`--body\` are refused outright on a batch, since one title
      across several cards has no honest use.

      A batch is **checked before it writes**: every card is read first, and
      a number that cannot be read fails the whole command with nothing
      written. Once writing starts it goes card by card in order, printing
      each \`ref updated\` as it lands, and **stops at the first failure** —
      naming the card that failed and the ones not attempted, so a rerun is
      the remaining numbers. Applying the same flags twice is a no-op, so
      rerunning the whole list is safe too.

      Two ways to write labels, and they cannot be mixed:
      \`--add-label\`/\`--remove-label\` edit the set in place (gh's flags),
      while \`--label\`/\`--labels\` **replace** it wholesale — anything not
      named is dropped, and the dropped names are printed. Both spellings
      are repeatable and comma-splittable, and any label the project does
      not have yet is created on the spot. On a batch the names are resolved
      once, but which ids each card ends up with is computed from that
      card's own current set.

      \`--json\` on a single number is unchanged (the updated issue). Two or
      more emit \`{items, ref_format}\`; a batch that fails partway emits
      \`{items, error, not_attempted, ref_format}\` and exits 1, so the
      account is complete either way.
    `,
    examples: [
      [
        "Add one label, keep the rest",
        "todou issue edit 3 --add-label 'area:cli'",
      ],
      [
        "Make these the only labels",
        "todou issue edit 3 --labels 'area:cli,kind:bug'",
      ],
      ["Move a batch along", "todou issue edit 12 15 23 --status Next"],
    ],
  });

  numbers = Option.Rest({ required: 1 });
  title = Option.String("-t,--title");
  body = Option.String("-b,--body");
  bodyFile = Option.String("-F,--body-file");
  allowBodyPath = Option.Boolean("--allow-body-path", false, {
    description: "Post a --body that is a path as literal text",
  });
  status = Option.String("--status");
  setLabels = Option.Array("-l,--label,--labels", [], {
    description: "Replace the whole label set with these",
  });
  addLabels = Option.Array("--add-label,--add-labels", []);
  removeLabels = Option.Array("--remove-label,--remove-labels", []);
  addAssignees = Option.Array("--add-assignee,--add-assignees", []);
  removeAssignees = Option.Array("--remove-assignee,--remove-assignees", []);

  protected async run(client: TodouClient): Promise<number> {
    const set = splitCommaList(this.setLabels);
    const add = splitCommaList(this.addLabels);
    const remove = splitCommaList(this.removeLabels);
    const addAssignees = splitCommaList(this.addAssignees);
    const removeAssignees = splitCommaList(this.removeAssignees);
    // Both label styles are read-modify-write — the API only takes whole
    // lists — but they answer different questions, so mixing them is
    // refused rather than resolved in some order the caller would have to
    // guess (T-135). Before any request: this is a usage error, not an
    // outcome.
    if (set.length > 0 && (add.length > 0 || remove.length > 0)) {
      throw new CliError(
        "--label/--labels replaces the whole label set; --add-label/--remove-label edit it",
        "pass one style or the other, not both",
      );
    }
    const editsLabels = set.length + add.length + remove.length > 0;
    const editsAssignees = addAssignees.length + removeAssignees.length > 0;
    const writesBody = this.body !== undefined || this.bodyFile !== undefined;

    const { project, numbers, spellings } = await this.resolveIssueRefs(
      client,
      this.numbers,
    );
    if (
      this.title === undefined &&
      !writesBody &&
      this.status === undefined &&
      !editsLabels &&
      !editsAssignees
    ) {
      throw new CliError("nothing to change", "pass at least one edit flag");
    }
    if (numbers.length > 1 && (this.title !== undefined || writesBody)) {
      throw new CliError(
        "--title/--body sets one value, and this call names several cards",
        "give them their own titles one call at a time — a batch is for status, labels and assignees",
      );
    }

    // What every card gets, resolved once however many cards there are.
    const shared: IssueUpdateInput = {};
    if (this.title !== undefined) shared.title = this.title;
    if (writesBody) {
      shared.body = await readBody({
        body: this.body,
        bodyFile: this.bodyFile,
        stdin: this.context.stdin,
        isTTY: false,
        env: this.context.env,
        cwd: this.context.cwd,
        allowBodyPath: this.allowBodyPath,
        note: (line) => this.note(line),
      });
    }
    if (this.status !== undefined) {
      shared.status_id = (await resolveStatus(client, project, this.status)).id;
    }
    const note = (line: string) => this.note(line);
    const replace =
      set.length > 0 ? await ensureLabels(client, project, set, note) : null;
    const addedLabels = (await ensureLabels(client, project, add, note)).map(
      (l) => l.id,
    );
    // Removals stay strict: inventing a label just to drop it is a no-op
    // that hides the typo behind it.
    const removedLabels = new Set(
      (await resolveLabels(client, project, remove)).map((l) => l.id),
    );
    const addedPeople = await resolveAssignees(client, project, addAssignees);
    const removedPeople = new Set(
      await resolveAssignees(client, project, removeAssignees),
    );

    // Reading first buys two things: the base of every read-modify-write,
    // and — for a batch — the guarantee that a mistyped number is caught
    // before any card has an event on it. A lone card with neither
    // read-modify-write flag needs neither, and pays for neither.
    const before =
      editsLabels || editsAssignees || numbers.length > 1
        ? await this.readAll(client, project, numbers, spellings)
        : [];

    const refPrefix = await fetchRefPrefix(client, project);
    const written: Array<Issue & { ref: string }> = [];
    for (const [i, number] of numbers.entries()) {
      const current = before[i];
      const input: IssueUpdateInput = { ...shared };
      if (editsLabels && current !== undefined) {
        input.label_ids = this.labelIdsFor(current, spellings[i] ?? "", {
          project,
          replace,
          added: addedLabels,
          removed: removedLabels,
        });
      }
      if (editsAssignees && current !== undefined) {
        input.assignee_ids = [
          ...new Set([...current.assignees.map((a) => a.id), ...addedPeople]),
        ].filter((id) => !removedPeople.has(id));
      }

      let issue: Issue;
      try {
        issue = await client.updateIssue(project, number, input);
      } catch (error) {
        // One card's failure is the command's failure, worded as it always
        // was. A batch has partial work to account for instead.
        if (numbers.length === 1 || !(error instanceof TodouError)) throw error;
        return this.reportPartial(
          error,
          number,
          numbers.slice(i + 1),
          written,
          refPrefix,
        );
      }
      const row = withRef(issue, refPrefix);
      written.push(row);
      // Streamed, not collected: a batch that dies on card four has
      // already told stdout which three landed.
      if (numbers.length > 1 && !this.json) {
        this.print(`${row.ref} updated`);
      }
    }

    const single = numbers.length === 1 ? written[0] : undefined;
    if (single !== undefined) {
      this.output(single, () => `${single.ref} updated`);
      if (shared.body !== undefined) {
        await this.reportDiagrams(
          [await bodyDoc(shared.body, this, `issue-${single.number}.md`)],
          { kind: "issue", project, number: single.number },
        );
      }
      return 0;
    }
    if (this.json) {
      this.print(
        printableJson({ items: written, ref_format: refFormat(refPrefix) }, 2),
      );
    }
    return 0;
  }

  /**
   * Every target card, or a refusal naming all the numbers that could not
   * be read. All-or-nothing on purpose: a typo in a list of a dozen must
   * not leave the first eight edited.
   */
  private async readAll(
    client: TodouClient,
    project: string,
    numbers: number[],
    spellings: string[],
  ): Promise<Issue[]> {
    const settled = await Promise.allSettled(
      numbers.map((number) => client.getIssue(project, number)),
    );
    const bad = settled.flatMap((result, i) =>
      result.status === "rejected"
        ? [{ raw: spellings[i] ?? String(numbers[i]), reason: result.reason }]
        : [],
    );
    const first = bad[0];
    if (first === undefined) {
      return settled.map((r) => (r as PromiseFulfilledResult<Issue>).value);
    }
    if (numbers.length === 1 || !(first.reason instanceof TodouError)) {
      throw first.reason;
    }
    throw new CliError(
      `cannot read ${bad.map((b) => b.raw).join(", ")}: ${first.reason.message}`,
      "nothing was written — a batch reads every card before it edits any",
    );
  }

  /** stdout gets the account, stderr the diagnosis, and the run exits 1. */
  private reportPartial(
    error: TodouError,
    number: number,
    notAttempted: number[],
    written: Array<Issue & { ref: string }>,
    refPrefix: string | null,
  ): number {
    if (this.json) {
      this.print(
        printableJson(
          {
            items: written,
            error: {
              number,
              status: error.status,
              code: error.code,
              message: error.message,
            },
            not_attempted: notAttempted,
            ref_format: refFormat(refPrefix),
          },
          2,
        ),
      );
      return 1;
    }
    const rest =
      notAttempted.length === 0
        ? ""
        : `; not attempted: ${notAttempted
            .map((n) => formatRef(refPrefix, n))
            .join(", ")}`;
    throw new CliError(
      `failed on ${formatRef(refPrefix, number)}: ${inline(error.message)}${rest}`,
      notAttempted.length === 0
        ? undefined
        : "rerun with the numbers that were not attempted — the same flags twice are a no-op",
    );
  }

  /**
   * One card's new label set. Names were resolved once for the whole batch;
   * what stays per-card is which ids this card ends up with, since both
   * styles start from the set it already carries.
   */
  private labelIdsFor(
    issue: Issue,
    spelling: string,
    plan: {
      project: string;
      replace: Label[] | null;
      added: number[];
      removed: Set<number>;
    },
  ): number[] {
    if (plan.replace !== null) {
      const kept = new Set(plan.replace.map((l) => l.id));
      const dropped = sortLabels(issue.labels.filter((l) => !kept.has(l.id)));
      if (dropped.length > 0) {
        // The flag is one agents reach for meaning "add" (T-135), so the
        // one chance to catch a mistaken wipe is the moment it happens.
        this.note(
          `--label/--labels replaces the whole label set — removed ${dropped
            .map((l) => inline(l.name))
            .join(", ")}`,
        );
        this.note(
          `to add without replacing: todou issue edit ${shellArg(spelling)} -p ${shellArg(plan.project)} ` +
            `--add-label ${shellArg(dropped[0]?.name ?? "<name>")}`,
        );
      }
      return plan.replace.map((l) => l.id);
    }
    return [
      ...new Set([...issue.labels.map((l) => l.id), ...plan.added]),
    ].filter((id) => !plan.removed.has(id));
  }
}

/**
 * Not a third path on `IssueEditCommand`: the spelling agents reach for puts
 * the status in a second positional, and edit has only one (T-187).
 */
export class IssueStatusCommand extends ProjectCommand {
  static paths = [
    ["issue", "status"],
    ["issue", "move"],
  ];
  static usage = Command.Usage({
    description:
      "Move an issue to a status — an alias for `issue edit --status`",
    details: `
      \`<number>\` also accepts \`<project>/<number>\` or a full issue URL;
      \`issue move\` is an alias of \`issue status\`. Status names resolve
      exactly as they do on \`issue edit --status\`, and an unknown one is
      refused with the same error.

      Both positionals are required. The current status is read back with
      \`issue view --brief\`; letting a missing second argument turn this
      into a read would make writing and reading differ by nothing more
      visible than the number of arguments.
    `,
    examples: [
      ["Start work on a card", "todou issue status 16 'In Progress'"],
      ["Put it back in the queue", "todou issue move 16 Next"],
    ],
  });

  number = Option.String({ required: true });
  status = Option.String({ required: true });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const target = await resolveStatus(client, project, this.status);
    const issue = await client.updateIssue(project, number, {
      status_id: target.id,
    });
    const updated = withRef(issue, await fetchRefPrefix(client, project));
    this.output(updated, () => `${updated.ref} updated`);
  }
}

export class IssueCloseCommand extends ProjectCommand {
  static paths = [["issue", "close"]];
  static usage = Command.Usage({
    description: "Move an issue to a closed status",
    details:
      "`<number>` also accepts `<project>/<number>` or a full issue URL.",
  });

  number = Option.String({ required: true });
  status = Option.String("--status", {
    description: "A specific closed status (default: first by position)",
  });
  comment = Option.String("-c,--comment", {
    description: "Leave a comment before closing",
  });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const target = await resolveClosedStatus(client, project, this.status);
    const text = this.comment;
    const comment =
      text === undefined
        ? undefined
        : await client.createComment(project, number, text);
    const issue = await client.updateIssue(project, number, {
      status_id: target.id,
    });
    const closed = withRef(issue, await fetchRefPrefix(client, project));
    this.output(closed, () => `${closed.ref} closed (${inline(target.name)})`);
    if (comment !== undefined && text !== undefined) {
      await this.reportDiagrams(
        [
          {
            text,
            location: { kind: "scratch", name: `comment-${comment.id}.md` },
          },
        ],
        { kind: "comment", project, number, commentId: comment.id },
      );
    }
  }
}

export class IssueDeleteCommand extends ProjectCommand {
  static paths = [["issue", "delete"]];
  static usage = Command.Usage({
    description: "Move an issue to the trash",
    details:
      "Reversible — `issue restore` brings the card and everything on it back, and the number is never reused. While it is in the trash the issue is visible only to project admins and its author (`issue list --deleted`), references to it read as plain text, and every write to it is refused.\n\nPrompts unless `-y/--yes` is given, and refuses to run unprompted off a TTY. `<number>` also accepts `<project>/<number>` or a full issue URL.",
  });

  number = Option.String({ required: true });
  yes = Option.Boolean("-y,--yes", false, {
    description: "Skip the confirmation prompt",
  });

  protected async run(client: TodouClient): Promise<number> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const issue = withRef(
      await client.getIssue(project, number),
      await fetchRefPrefix(client, project),
    );

    if (!this.yes) {
      if (!isTTY(this.context.stdin)) {
        throw new CliError(
          "refusing to delete without a confirmation",
          `pass -y/--yes: todou issue delete ${shellArg(this.number)} -y`,
        );
      }
      const ok = await confirm(
        this.context.stdin,
        this.context.stderr,
        `Move ${issue.ref} ${quotedTitle(issue)} to the trash?`,
      );
      if (!ok) {
        this.note("cancelled");
        return 1;
      }
    }

    await client.deleteIssue(project, number);
    this.output({ ...issue, deleted: true }, () => `${issue.ref} deleted`);
    return 0;
  }
}

export class IssueTransferCommand extends ProjectCommand {
  static paths = [["issue", "transfer"]];
  static usage = Command.Usage({
    description: "Move an issue to another project",
    details:
      "The card takes a new number in the destination and its old address becomes a permanent redirect, so links to it — `#comment-N`, attachment URLs, other cards' timelines — keep working. References the card's own text wrote at the old address — a bare `#12`, a `PREFIX-12`, a `#comment-N` — are respelled once into the qualified `old-project#12` form, so they keep naming what they named; each body or comment this rewrites records a revision holding the original text and is not marked edited. Statuses map by name and fall back to the destination's default; labels and assignees the destination has no match for are dropped and reported. Moving back into a project the card has lived in before reclaims its original number. Needs the admin role in both projects.\n\nPrompts with the mapping unless `-y/--yes` is given, and refuses to run unprompted off a TTY. `<number>` also accepts `<project>/<number>`, `T-16`, or a full issue URL.\n\nA single-issue watch cursor does not survive the move: `issue watch` prints the new ref and a cursor to re-anchor from.",
  });

  number = Option.String({ required: true });
  to = Option.String("--to", { required: true, description: "Target project" });
  dryRun = Option.Boolean("--dry-run", false, {
    description: "Print the mapping and change nothing",
  });
  yes = Option.Boolean("-y,--yes", false, {
    description: "Skip the confirmation prompt",
  });

  protected async run(client: TodouClient): Promise<number> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const prefix = await fetchRefPrefix(client, project);
    const ref = formatRef(prefix, number);

    if (this.dryRun) {
      const preview = await client.moveIssue(project, number, {
        to_project: this.to,
        dry_run: true,
      });
      this.output(preview, () =>
        [
          `${ref} would move to ${this.to}`,
          preview.moved_to.number === null
            ? "  would take a new number"
            : `  would reinhabit ${this.to}/${preview.moved_to.number}`,
          ...mappingLines(preview),
        ].join("\n"),
      );
      return 0;
    }

    if (!this.yes) {
      if (!isTTY(this.context.stdin)) {
        throw new CliError(
          "refusing to move without a confirmation",
          `pass -y/--yes: todou issue transfer ${shellArg(this.number)} --to ${shellArg(this.to)} -y`,
        );
      }
      // The preview costs one request and is the same computation the move
      // itself runs, so what is confirmed is what will happen.
      const preview = await client.moveIssue(project, number, {
        to_project: this.to,
        dry_run: true,
      });
      for (const line of mappingLines(preview)) this.note(line);
      const ok = await confirm(
        this.context.stdin,
        this.context.stderr,
        `Move ${ref} to ${this.to}?`,
      );
      if (!ok) {
        this.note("cancelled");
        return 1;
      }
    }

    const result = await client.moveIssue(project, number, {
      to_project: this.to,
      dry_run: false,
    });
    const landed = result.moved_to.number as number;
    const newPrefix = await fetchRefPrefix(client, result.moved_to.slug);
    this.output(result, () =>
      [
        `${ref} → ${result.moved_to.slug}/${landed} (${formatRef(newPrefix, landed)})`,
        ...(result.reinhabited ? ["  reinhabited its previous number"] : []),
        ...mappingLines(result),
      ].join("\n"),
    );
    return 0;
  }
}

/** The lines both the preview and the result print, in the same order. */
function mappingLines(result: MoveIssueResult): string[] {
  const lines: string[] = [];
  const { status, dropped_labels, dropped_assignees } = result.mapping;
  if (status.from !== status.to) {
    lines.push(`  status: ${inline(status.from)} → ${inline(status.to)}`);
  }
  if (dropped_labels.length > 0) {
    lines.push(
      `  dropped labels: ${[...dropped_labels].sort(compareLabelNames).map(inline).join(", ")}`,
    );
  }
  if (dropped_assignees.length > 0) {
    lines.push(
      `  dropped assignees: ${dropped_assignees.map((u: { login: string }) => `@${u.login}`).join(", ")}`,
    );
  }
  return lines;
}

export class IssueRestoreCommand extends ProjectCommand {
  static paths = [["issue", "restore"]];
  static usage = Command.Usage({
    description: "Take an issue back out of the trash",
    details:
      "`<number>` also accepts `<project>/<number>` or a full issue URL. Restoring is not destructive, so it never prompts.",
  });

  number = Option.String({ required: true });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const issue = withRef(
      await client.restoreIssue(project, number),
      await fetchRefPrefix(client, project),
    );
    this.output(
      issue,
      () => `${issue.ref} restored (${inline(issue.status.name)})`,
    );
  }
}

/**
 * `issue block` / `issue unblock` (T-377). Two flags rather than two
 * subcommands per direction: `--by` and `--blocks` are the two ends of one
 * relation, and which end you are standing on is the only thing that differs.
 */
abstract class IssueBlockCommandBase extends ProjectCommand {
  number = Option.String({ required: true });
  by = Option.Array("--by", [], {
    description: "Issue this one waits for (repeatable, comma-splittable)",
  });
  blocks = Option.Array("--blocks", [], {
    description: "Issue that waits for this one (repeatable)",
  });

  /** The refs of each direction, checked for "you named nothing". */
  protected directions(): { by: string[]; blocks: string[] } {
    const by = splitCommaList(this.by);
    const blocks = splitCommaList(this.blocks);
    if (by.length === 0 && blocks.length === 0) {
      throw new CliError(
        "name at least one issue",
        "`--by <ref>` for what this card waits for, `--blocks <ref>` for what waits for it",
      );
    }
    return { by, blocks };
  }

  /** The card's two directions, printed the way `issue view` prints them. */
  protected printBlocks(
    project: string,
    blockedBy: BlockRef[],
    blocking: BlockRef[],
  ): void {
    this.output({ blocked_by: blockedBy, blocks: blocking }, () => {
      const lines = [
        blockLine(blockedBy, "blocked by", project),
        blockLine(blocking, "blocks", project),
      ].filter((line): line is string => line !== null);
      return lines.length === 0 ? "no blocks on this issue" : lines.join("\n");
    });
  }
}

export class IssueBlockCommand extends IssueBlockCommandBase {
  static paths = [["issue", "block"]];
  static usage = Command.Usage({
    description: "Record that one issue is waiting for another",
    details:
      "Each ref is any spelling the deployment resolves — `#31`, `T-31`, `other#31`, a full URL. Declaring a block twice changes nothing, so a replay is free. Both cards get a timeline entry: the one being waited on should know somebody is waiting.\n\nNothing is refused because of a block: a blocked card still takes comments, status changes and work. What it gets is a fact anyone can query — `issue list --blocked`, the badge, and a notification on this card when the blocker crosses the project's clear line.",
    examples: [
      ["This card waits for two others", "$0 issue block 374 --by T-372,T-373"],
      ["That card waits for this one", "$0 issue block 372 --blocks T-374"],
    ],
  });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const { by, blocks } = this.directions();
    let blockedBy: BlockRef[] = [];
    let blocking: BlockRef[] = [];
    for (const ref of by) {
      blockedBy = (await client.addIssueBlockedBy(project, number, ref))
        .blocked_by;
    }
    for (const ref of blocks) {
      blocking = (await client.addIssueBlocks(project, number, ref)).blocks;
    }
    // The direction nobody touched still gets printed, so the line the reader
    // sees is the card's whole state rather than half of it.
    const issue = await client.getIssue(project, number);
    this.printBlocks(
      project,
      by.length > 0 ? blockedBy : (issue.blocked_by ?? []),
      blocks.length > 0 ? blocking : (issue.blocks ?? []),
    );
  }
}

export class IssueUnblockCommand extends IssueBlockCommandBase {
  static paths = [["issue", "unblock"]];
  static usage = Command.Usage({
    description: "Drop a recorded block between two issues",
    details:
      "Takes the same refs `issue block` takes and finds the edge itself. An edge whose far end you cannot read has no ref to name it with; `issue view --json` carries its `edge_id`, and `todou api DELETE /projects/<p>/issues/<n>/blocked-by/<edge_id>` removes it.",
    examples: [["Stop waiting for a card", "$0 issue unblock 374 --by T-372"]],
  });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const { by, blocks } = this.directions();
    const issue = await client.getIssue(project, number);

    for (const ref of by) {
      await client.removeIssueBlockedBy(
        project,
        number,
        this.edgeOf(issue.blocked_by ?? [], ref, project, "--by"),
      );
    }
    for (const ref of blocks) {
      await client.removeIssueBlocks(
        project,
        number,
        this.edgeOf(issue.blocks ?? [], ref, project, "--blocks"),
      );
    }
    const after = await client.getIssue(project, number);
    this.printBlocks(project, after.blocked_by ?? [], after.blocks ?? []);
  }

  /** The edge on this card that `typed` names, by any spelling of its far end. */
  private edgeOf(
    refs: BlockRef[],
    typed: string,
    project: string,
    flag: string,
  ): number {
    const wanted = typed.trim();
    for (const ref of refs) {
      if (ref.hidden) continue;
      const local = ref.project === project;
      const spellings = [
        ref.ref,
        ref.project === null ? null : `${ref.project}#${ref.number}`,
        ref.project === null ? null : `${ref.project}/${ref.number}`,
        ref.project === null || ref.ref === null
          ? null
          : `${ref.project}/${ref.ref}`,
        // A bare number means this project, so it may only match a card of it.
        local ? `#${ref.number}` : null,
        local ? String(ref.number) : null,
      ];
      if (spellings.includes(wanted)) return ref.edge_id;
    }
    const hidden = refs.filter((ref) => ref.hidden).length;
    throw new CliError(
      `this issue has no ${flag} block on ${wanted}`,
      hidden > 0
        ? `${hidden} of its blocks point at cards you cannot see — see \`issue unblock --help\``
        : "`todou issue view` lists the ones it does have",
    );
  }
}

function isTTY(stream: unknown): boolean {
  return Boolean((stream as { isTTY?: boolean })?.isTTY);
}

/**
 * Which parts of a card `issue view` was asked for. Header and meta are not
 * optional — a slice with no card on it is not readable, whichever half was
 * wanted.
 */
type IssueSections = {
  /** Dropped by `--timeline`; `--brief` passes an empty timeline instead. */
  body?: boolean;
  /** How many older entries `--last` cut, for the elision line. */
  omitted?: number;
  /** False under `--include-hidden`, where the bodies are the point (T-281). */
  collapseHidden?: boolean;
};

function renderIssue(
  issue: Issue,
  timeline: TimelineItem[],
  cursor: string | undefined,
  paint: Painter,
  ref: CardRef,
  sections: IssueSections,
): string {
  const lines: string[] = [];
  lines.push(`${paint("bold", `${ref.spelled} ${titleText(issue)}`)}`);
  lines.push(
    [
      `status: ${inline(issue.status.name)}`,
      issue.labels.length > 0
        ? `labels: ${sortLabels(issue.labels)
            .map((l) => inline(l.name))
            .join(", ")}`
        : null,
      issue.assignees.length > 0
        ? `assignees: ${issue.assignees.map(personHandle).join(", ")}`
        : null,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  lines.push(
    paint(
      "dim",
      `opened by ${personHandle(issue.author)} ${relativeTime(issue.created_at)} · updated ${relativeTime(issue.updated_at)}`,
    ),
  );
  if (issue.spec_version !== null) {
    const status = specVerdict(issue.spec_review_status);
    const unresolved =
      issue.spec_unresolved_comments > 0
        ? ` · ${issue.spec_unresolved_comments} unresolved comment(s)`
        : "";
    lines.push(
      `spec: v${issue.spec_version} · ${status}${unresolved} (todou spec status/pull/comments)`,
    );
  }
  // Beside `spec:` and above everything optional: an agent reading a card to
  // decide whether to start needs this in the default output, and `--json`
  // is not where that decision is made.
  for (const line of [
    blockLine(issue.blocked_by ?? [], "blocked by", ref.projectSlug ?? ""),
    blockLine(issue.blocks ?? [], "blocks", ref.projectSlug ?? ""),
  ]) {
    if (line !== null) lines.push(line);
  }
  if (issue.metadata !== undefined && issue.metadata.length > 0) {
    lines.push(
      "",
      paint("dim", "── metadata ──"),
      renderMetadata(issue.metadata),
    );
  }
  if (sections.body && issue.body.trim() !== "") {
    lines.push("", indented(issue.body.trimEnd()));
  }
  if (timeline.length > 0) {
    lines.push("", paint("dim", "── timeline ──"));
    const omitted = sections.omitted ?? 0;
    if (omitted > 0) {
      lines.push(paint("dim", elision(omitted, "entry", "entries")));
    }
    const units = sections.collapseHidden
      ? groupHiddenRuns(timeline)
      : timeline.map((item) => item as TimelineUnit);
    for (const unit of units) {
      lines.push(
        unit.type === "hidden_run"
          ? renderHiddenRun(unit, paint)
          : renderTimelineItem(unit, paint, {
              issueNumber: issue.number,
              refPrefix: ref.prefix,
              ...(ref.slugOfProject === undefined
                ? {}
                : { slugOfProject: ref.slugOfProject }),
              ...(ref.projectId === undefined
                ? {}
                : { projectId: ref.projectId }),
            }),
      );
    }
  }
  if (cursor !== undefined) {
    lines.push(
      "",
      paint("dim", `cursor: ${cursor} (issue watch --since <cursor>)`),
    );
  }
  return lines.join("\n");
}
