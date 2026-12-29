import type {
  ActivityItem,
  CrossActivityItem,
  TodouClient,
} from "@todou/shared";
import { formatRef, TimelineFilterType, TodouError } from "@todou/shared";
import { Command, Option } from "clipanion";
import { activityCards, clearCardsAfterBatch } from "../activity-cards.ts";
import { cursorRecord, ProjectCommand } from "../api-command.ts";
import { openChangeNudges } from "../change-nudges.ts";
import { CliError } from "../errors.ts";
import { inline, makePainter, printable } from "../format.ts";
import {
  type HarnessMessaging,
  harnessMessaging,
} from "../harness/messaging.ts";
import { drainPaged } from "../paginate.ts";
import { parsePositiveInt, parseSeconds } from "../parse.ts";
import { type RefFormat, refFormat, withIssueRef } from "../refs.ts";
import {
  fetchRefSpelling,
  NO_REF_SPELLING,
  type RefSpelling,
} from "../resolve.ts";
import { shellArg } from "../shell-arg.ts";
import { BARE_SUMMARY_CHARS, renderActivityLine } from "../timeline.ts";
import {
  batchingWindows,
  cursorLines,
  deferOption,
  followOption,
  followTransport,
  openFollow,
  type Transport,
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
  type SelfFilter,
  type SelfFilterSource,
  type WatchMode,
  watchMode,
  watchRetryOptions,
  watchTimeoutSec,
} from "../watch-loop.ts";
import { isMinor } from "../watch-tiers.ts";

export class WatchCommand extends ProjectCommand {
  static paths = [["watch"]];
  static usage = Command.Usage({
    description: "Wait for activity by others across one or more projects",
    details: `
      Like \`issue watch\`, but across every issue of one or more
      projects: prints timeline entries (each tagged with its issue
      number) that appear after \`--since <cursor>\`. \`-p a,b\` watches a
      comma-separated project list as one merged, time-ordered stream;
      \`--all-projects\` watches every project the token can read,
      re-enumerated as it runs, so projects created mid-watch join the
      stream (conflicts with -p). One's own entries are skipped unless
      \`--any-actor\` is set — the default answers "did anyone else do
      anything?".

      "One's own" means this agent session, not this account: a fleet of
      agents sharing one machine account can see each other's work, while
      the watcher's own writes stay filtered. Entries carrying no agent
      session (the web UI, a shell without a harness) are judged by
      account, as before. A server predating T-121 ignores the session and
      filters the whole account — the old blind spot, but never an error.

      \`--mine\` narrows the stream to what concerns this account: every
      entry on a card that was assigned to it when the entry happened, the
      assignment and unassignment naming it (the last thing a card that
      leaves says), the \`moved_out\` of a card it held, comments, card
      bodies or answers that @-mentioned it (a review that names it in
      several places says so once), the answer to or withdrawal of a
      question it asked, and the review or withdrawal of a spec version it
      pushed. On a card it does not hold, those entries alone, not the
      card's later replies. Judged when each entry happened, so a resume
      replays the same entries however the assignees moved since — except
      the answer to a question deleted since, which a replay no longer
      delivers.

      It is the account, not the agent session: assignees and mentions
      only ever name accounts, so on a machine account shared by a fleet
      \`--mine\` means every card the fleet holds — an orchestrator's
      portfolio, not one worker's card (\`issue watch <n>\` is that). An
      @ of the account wakes every \`--mine\` watcher on it — so one session
      calls its siblings by mentioning the shared account, and only the
      session that wrote it stays asleep (a write carrying no session, as
      from the web, is every watcher's own on that account, as above). Not
      delivered: an @ added by editing
      an existing comment or body, which writes no new entry. Cursors are
      unchanged and resume without gaps; a server predating T-576 ignores
      the filter, and the watch then says so once on stderr and delivers
      everything. A server predating T-997 knows the cards and the
      mentions but not the answers and reviews: the watch then says so
      once on stderr and carries on without them, so those reach it only
      on cards it holds.

      Cursors of a single-project watch are interchangeable with \`issue
      view\`/\`issue watch\` cursors of the same project, unchanged. A
      multi-project watch prints a composite cursor instead — an opaque
      envelope holding one position per project. Feed it back to a
      multi-project \`--since\` to resume every project exactly; projects
      it lacks start at the envelope's newest position. A plain
      single-project cursor is also accepted by a multi-project
      \`--since\`, as the common starting position for every watched
      project — so an \`issue view\` cursor can bootstrap a multi-project
      watch. The reverse does not hold: a composite cursor fed to a
      single-project watch (or \`issue watch\`) is rejected by the server
      as a malformed cursor. Multi-project mode needs a server with
      \`GET /activity\` (T-93); against an older server it fails with a
      clear error while single-project mode keeps working.

      Without \`--json\` an entry prints as one block: a header line —
      \`<ref> #comment-<id> <who> <what> <when>:\` — and then the comment's
      body **in full**, so a sentinel reading the stream sees what was said
      rather than its first fifth. Continuation lines are indented two
      spaces, which keeps a \`^\\S\` split one-entry-per-piece and leaves a
      fenced code block inside a body intact: a line that is not indented is
      the CLI's own, and \`--json\` has the text exactly as it was written.
      \`<who>\` is \`@login [marks] (display name)\`, where \`[agent]\` is an
      agent's account and \`[guest]\` a guest of the project. An entry an
      agent wrote names its harness and session after the author —
      \`(claude-code, <session>)\` — which is how sibling sessions sharing a
      machine account are told apart, and it is the same session id this
      command filters on. A comment carrying questions has them appended:
      each question and its option labels, descriptions left out. The batch
      ends with its \`cursor:\` line, as before.

      Two kinds of entry are about a card rather than about a change, and
      both name it: an \`opened\` entry carries the card's title, quoted,
      the status, labels and assignees it was opened with —
      \`(Next · area:cli, kind:bug · @alice)\`, absent from cards opened
      before the server recorded them — and then its body in the same block
      shape a comment uses; a reference
      carries the title of the card it came from, spelled that project's way
      (\`by acme#31 "…"\`) when it is not the one being read. **A title is
      never cut** — not by \`--summary\`, which governs bodies. A card that
      cannot be read — trashed, moved away, or a read that failed — leaves
      the line exactly as it was, title and all absent.

      \`--summary\` asks for the stricter shape instead: exactly one line
      per entry, body folded onto it and cut. Bare it means
      ${BARE_SUMMARY_CHARS} characters, \`--summary=<n>\` picks the width,
      and \`--summary=0\` is the default again — the whole body. **Only the
      \`=\` form is accepted**: a flag whose argument is optional cannot
      also take a space-separated one, so \`--summary 10\` fails with an
      extraneous-argument error instead of quietly cutting at 10.
      \`--json\` has always emitted whole bodies and is untouched, so the
      two modes now agree on their default.

      Exit codes: 0 = new entries were printed (in any watched project) or
      a \`--poll\` finished its one check, news or not; 3 = a blocking watch
      timed out with nothing new; 1 = error; 4 = gave up on a network
      outage (see below). Under \`--forever\` only 0 and 1 remain.

      \`--poll --print-cursor\` writes the next cursor alone to stdout and
      exits 0 whether or not anything was new — the cursor is the product,
      so "nothing new" is not a failure. That is the whole of bootstrapping
      a position: \`cursor=$(todou watch -p <proj> --poll --print-cursor)\`,
      with no JSON and no \`jq\` in the way. It conflicts with \`--json\`,
      which already ends its batch with a cursor record.

      \`--json\` emits NDJSON: one compact JSON record per line, so a file
      this is appended to stays parseable line by line. Each item line has
      the shape it always had — \`issue_number\`, \`issue_ref\` (that
      number in its project's spelling) and \`project\` (its slug) — and
      the batch ends with one \`{"type":"cursor","next_cursor":…}\`
      record; feed that next_cursor back into \`--since\` to never miss or
      repeat an entry. An empty poll prints that cursor record alone.
      Single-project mode adds \`ref_format\` (\`{prefix, token}\`) to the
      cursor record, so an empty poll still states the spelling; a
      cross-project stream has no one format and leaves it out. Resume
      from the **last** cursor record seen: item lines no cursor record
      follows yet are replayed on the next run, never dropped.

      Each item line also carries \`cursor\`, its own resume position: a
      plain cursor single-project, an envelope across projects, either one
      resuming right after that entry — so a consumer can persist its place
      per entry rather than per batch. A server predating T-667 sends none,
      and the line then has no \`cursor\`; the batch's cursor record is
      unchanged either way. \`--rendered\` adds \`rendered\`: the block the
      same entry prints without \`--json\`, \`--summary\` included, with no
      colour and without the batch's \`since:\`/\`cursor:\` lines.

      stdout carries data only — retry progress and other notes go to
      stderr — so redirect them apart (\`> feed.ndjson 2> feed.err\`)
      rather than merging them with \`2>&1\`.

      Migrating off the old \`{ items, next_cursor }\` envelope (v0.2.0):
      \`jq -r .next_cursor\` becomes
      \`jq -r 'select(.type=="cursor").next_cursor'\` (or
      \`tail -n1 | jq -r .next_cursor\`), and \`jq .items[]\` becomes
      \`jq 'select(.type!="cursor")'\`. Bootstrapping a cursor from an
      empty poll needs no change: that output is the single cursor record.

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

      Where the server offers a change feed, a blocking watch subscribes
      to it and reacts the moment something lands instead of waiting out
      \`--interval\`; against a server without one it polls exactly as
      before, silently. The feed only ever says "there may be something
      to pull" — entries themselves still come from the cursor, so a
      dropped or missed push costs latency and never an entry. A timed
      drain stays on as a backstop, but never more often than
      \`--interval\`, which remains the pace outright whenever the feed is
      down. Nothing else moves: same cursors, same filters, same exit
      codes. \`--poll\` drains once and never subscribes.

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
      see for itself that nothing went missing.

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
    `,
    examples: [
      [
        "Block until anyone else touches any issue",
        "todou watch -p todou --timeout 300",
      ],
      [
        "Watch two projects as one stream",
        "todou watch -p frontend,backend --timeout 300",
      ],
      [
        "Everything the token can see, one-shot",
        "todou watch --all-projects --poll --json",
      ],
      [
        "One-shot poll for foreign comments since a cursor",
        'todou watch --poll --since "$CURSOR" --type comment',
      ],
      [
        "One line per entry instead of whole bodies (note the `=`)",
        "todou watch -p todou --poll --summary=120",
      ],
      [
        "Bootstrap a cursor at now",
        "cursor=$(todou watch -p todou --poll --print-cursor)",
      ],
      [
        "Sentinel: one wake-up per burst of edits",
        "todou watch -p todou --timeout 3300 --debounce 45",
      ],
      [
        "Sentinel that only ever returns with news",
        'todou watch -p todou --since "$CURSOR" --debounce 15 --forever',
      ],
      [
        "Only what concerns this account, across every project",
        "todou watch --all-projects --mine --follow=uds",
      ],
      [
        "Stay resident and push each batch into this Claude Code session",
        "todou watch -p todou --follow=uds",
      ],
      [
        "Stay resident and stream each batch to stdout",
        "todou watch -p todou --follow --debounce 0",
      ],
      [
        "Stay resident and stream one JSON line per entry, with its text",
        "todou watch -p todou --json --rendered --follow",
      ],
      [
        "Feed a script, line by line",
        'todou watch -p todou --poll --since "$CURSOR" --json | jq -r \'select(.type=="comment") | .issue_ref + ": " + .body\'',
      ],
    ],
  });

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
  anyActor = Option.Boolean("--any-actor", false, {
    description: "Include one's own entries too",
  });
  allProjects = Option.Boolean("--all-projects", false, {
    description: "Watch every accessible project (conflicts with -p)",
  });
  summary = Option.String("--summary", {
    tolerateBoolean: true,
    description: `Truncate bodies to this many chars, one line per entry (bare --summary = ${BARE_SUMMARY_CHARS}; default 0 = the whole body; --summary=<n> only, not --summary <n>)`,
  });
  mine = Option.Boolean("--mine", false, {
    description:
      "Only entries that concern this account: its cards, entries that @-mention it, and answers to its questions and reviews of its spec versions",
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
    // Every one of these is decided before the first request: a watch that
    // cannot push has to say so up front, not after a batch is in hand with
    // nowhere to send it.
    //
    // Read once and carried: the refusal below and the dial further down have
    // to be talking about the same endpoint, and resolving it twice makes a
    // disagreement between them representable.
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
    const slugs = this.resolveSlugs();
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
    const self = this.anyActor
      ? fixedSelfFilter({})
      : await resolveSelfFilter(client, this.sessionSource(), retry, (line) =>
          this.note(line),
        );
    const paint = makePainter(this.context.stdout, this.context.env);
    // Transport, not truth (T-123). While the user-level change feed
    // (T-122) is up, the loop idles on it instead of on --interval; every
    // other thing this command does — the cursor it drains from, the
    // self-filter it drains with, what it prints, what it exits with — is
    // the same code as when it polled. A server without the feed, or a
    // feed that drops, silently costs latency and nothing else. `--poll`
    // drains once and leaves, so a subscription would be pure overhead.
    const nudges = this.poll
      ? null
      : await openChangeNudges({
          client,
          projects: slugs === null ? null : new Set(slugs),
          intervalSec,
          clock: this.clock,
          declare: this.invisible ? undefined : { kind: "watch" },
          context: () => this.liveAgentContext(),
        });
    try {
      const code = await this.watch(client, {
        slugs,
        mode,
        retry,
        types,
        timeoutSec,
        intervalSec,
        debounceSec,
        deferSec,
        summaryChars,
        self,
        paint,
        transport,
        messaging,
        wait: nudges?.wait,
        lastAlive: nudges?.lastAlive,
      });
      // Under --print-cursor the cursor is the product, and an empty poll
      // produced it just as well as a busy one — so 3 ("nothing new") is not
      // a failure to report. Exit 3 stays the default poll's answer.
      return this.printCursor ? 0 : code;
    } finally {
      nudges?.close();
    }
  }

  private async watch(
    client: TodouClient,
    opts: {
      slugs: string[] | null;
      mode: WatchMode;
      retry: RetryOptions;
      types: string | undefined;
      timeoutSec: number;
      intervalSec: number;
      debounceSec: number;
      deferSec: number;
      summaryChars: number;
      self: SelfFilterSource;
      paint: ReturnType<typeof makePainter>;
      transport: Transport | null;
      messaging: HarnessMessaging;
      wait: ((maxMs: number) => Promise<void>) | undefined;
      lastAlive: (() => number) | undefined;
    },
  ): Promise<number> {
    const {
      slugs,
      mode,
      retry,
      types,
      timeoutSec,
      intervalSec,
      debounceSec,
      deferSec,
      summaryChars,
      self,
      paint,
    } = opts;
    const scope = mineScope(this.mine, (line) => this.note(line));
    const scopeApplied = scopeEchoCheck(scope.value(), (line) =>
      this.note(line),
    );
    const onQuiet = (
      _cursor: string | undefined,
      totalMs: number,
      held: number,
    ) => this.note(quietNote("still watching", timeoutSec, totalMs, held));
    // A batch nobody will read as prose pays for no card titles. `--json`
    // item lines carry no title — putting fields on what a script parses is
    // its own decision, the line T-283 drew — unless `--rendered` asks for
    // the prose too, and `--print-cursor` writes a position and nothing
    // else. A uds push body is prose either way, which is why the transport
    // and not just `--json` decides this.
    const wantsCards =
      opts.transport === "uds" ||
      this.rendered ||
      (!this.json && !this.printCursor);
    // A push body is read by a model, never by a terminal: makePainter with
    // no stream sees no isTTY and hands back the identity function.
    const plain = makePainter(undefined, this.context.env);

    if (slugs !== null && slugs.length === 1) {
      // Single-project mode: the published v0.1.0 contract — a plain
      // server cursor, interchangeable with `issue view`/`issue watch` —
      // stays untouched. (A composite --since lands on the server
      // verbatim and is rejected as malformed, loudly.) The only
      // addition is the `project` field on JSON items.
      const project = slugs[0] as string;
      const baseline =
        this.since ??
        (
          await retryTransient(
            () => client.getActivity(project, { last: true, limit: 1 }),
            retry,
          )
        ).next_cursor ??
        undefined;
      const spelling = await fetchRefSpelling(client, project);
      const { refPrefix } = spelling;
      const ref_format = refFormat(refPrefix);
      // Filled in by the drain below, read at render time: the titles and
      // bodies of the cards this batch is about (T-286).
      const cards = activityCards(client);

      // One renderer behind all three consumers — the one-shot batch, a
      // standing batch on stdout, and a push body — so no reader ever has
      // to reconcile two spellings of the same entry. `--rendered` is a
      // fourth, which is why the per-entry half stands on its own.
      const renderOne = (
        item: ActivityItem,
        pen: ReturnType<typeof makePainter>,
      ) =>
        renderActivityLine(item, pen, {
          ...spelling,
          refLabel: formatRef(refPrefix, item.issue_number),
          issueNumber: item.issue_number,
          summaryChars,
          project,
          cardOf: cards.cardOf,
          nameOf: cards.nameOf,
        });
      const renderHuman = (
        items: ActivityItem[],
        since: string | undefined,
        cursor: string | undefined,
        pen: ReturnType<typeof makePainter>,
      ) =>
        [
          ...items.map((item) => renderOne(item, pen)),
          ...cursorLines(since, cursor, pen),
        ].join("\n");
      const emit = (
        items: ActivityItem[],
        since: string | undefined,
        cursor: string | undefined,
      ) =>
        this.outputBatch(
          [
            ...items.map((item) => ({
              ...withIssueRef(item, refPrefix),
              project,
              ...(this.rendered
                ? { rendered: printable(renderOne(item, plain)) }
                : {}),
            })),
            cursorRecord(cursor, ref_format),
          ],
          () => renderHuman(items, since, cursor, paint),
        );

      const follow = await openFollow<ActivityItem>({
        transport: opts.transport,
        label: `todou watch -p ${shellArg(project)}`,
        subject: project,
        following: project,
        baseline,
        intervalSec,
        wait: opts.wait,
        lastAlive: opts.lastAlive,
        render: (items, since, cursor) =>
          renderHuman(items, since, cursor, plain),
        emit,
        messaging: opts.messaging,
        frame: this.pushFrame(),
        session: () => this.ownSession(),
        home: this.context.home,
        clock: this.clock,
        signal: this.watchLifetime?.signal,
        note: (line) => this.note(line),
        open: this.context.openPeerPush,
      });
      try {
        return await runWatchLoop<ActivityItem>({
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
            onQuiet(cursor, totalMs, held);
          },
          drain: async (after) => {
            const page = await drainActivity(client, project, {
              after,
              types,
              scope,
              onPage: scopeApplied,
              ...(await self.params()),
            });
            if (wantsCards) {
              await cards.add(
                page.items.map((item) => ({
                  ...spelling,
                  item,
                  project,
                  number: item.issue_number,
                })),
              );
            }
            return page;
          },
          onItems: (items, cursor) => {
            follow.seen(cursor);
            if (this.printCursor) return this.emitCursorOnly(cursor);
            if (!follow.silent) emit(items, follow.since(), cursor);
          },
          onEmpty: (cursor) => {
            follow.seen(cursor);
            this.emitEmpty(cursor, timeoutSec, paint, ref_format);
          },
        });
      } finally {
        await follow.finish();
      }
    }

    // Multi-project mode: a thin client over GET /activity — the server
    // fans out per project and owns the composite-cursor semantics, so
    // --since and next_cursor pass through opaquely.
    const projects = slugs?.join(",");
    // Per project, not just its prefix: telling one of its own references
    // from a foreign one takes the project's id as well (T-286).
    const spellings = new Map<string, RefSpelling>();
    if (slugs !== null) {
      for (const slug of slugs) {
        spellings.set(slug, await fetchRefSpelling(client, slug));
      }
    }
    // Under --all-projects the watch set lives server-side, so ref
    // spellings are fetched as slugs first appear in the stream. This runs
    // inside the drain (async context); fetchRefSpelling never throws, so
    // it cannot eat into the retry budget.
    const ensureSpellings = async (items: CrossActivityItem[]) => {
      for (const item of items) {
        if (!spellings.has(item.project)) {
          spellings.set(
            item.project,
            await fetchRefSpelling(client, item.project),
          );
        }
      }
    };
    const spellingOf = (slug: string): RefSpelling =>
      spellings.get(slug) ?? NO_REF_SPELLING;
    // A prefix-less project would spell its refs as an ambiguous "#N", so
    // the fallback spelling carries the slug; both forms resolve back as
    // issue refs on the command line.
    const spell = (item: CrossActivityItem): string => {
      const prefix = spellingOf(item.project).refPrefix;
      return prefix === null
        ? `${item.project}/${item.issue_number}`
        : formatRef(prefix, item.issue_number);
    };
    const cards = activityCards(client);

    const baseline =
      this.since ??
      (
        await retryTransient(
          () =>
            client
              .getCrossActivity({ projects, last: true, limit: 1 })
              .catch(rethrow404AsHint),
          retry,
        )
      ).next_cursor ??
      undefined;

    const renderOne = (
      item: CrossActivityItem,
      pen: ReturnType<typeof makePainter>,
    ) =>
      renderActivityLine(item, pen, {
        ...spellingOf(item.project),
        refLabel: spell(item),
        issueNumber: item.issue_number,
        summaryChars,
        project: item.project,
        cardOf: cards.cardOf,
        nameOf: cards.nameOf,
      });
    const renderHuman = (
      items: CrossActivityItem[],
      since: string | undefined,
      cursor: string | undefined,
      pen: ReturnType<typeof makePainter>,
    ) =>
      [
        ...items.map((item) => renderOne(item, pen)),
        ...cursorLines(since, cursor, pen),
      ].join("\n");
    const emit = (
      items: CrossActivityItem[],
      since: string | undefined,
      cursor: string | undefined,
    ) =>
      // No ref_format on the cursor record here: the stream spans projects
      // that may each spell refs differently, so the format lives per item.
      this.outputBatch(
        [
          ...items.map((item) => ({
            ...withIssueRef(item, spellingOf(item.project).refPrefix),
            ...(this.rendered
              ? { rendered: printable(renderOne(item, plain)) }
              : {}),
          })),
          cursorRecord(cursor),
        ],
        () => renderHuman(items, since, cursor, paint),
      );

    const follow = await openFollow<CrossActivityItem>({
      transport: opts.transport,
      label: `todou watch ${projects === undefined ? "--all-projects" : `-p ${shellArg(projects)}`}`,
      // The slug list is already de-duplicated, and joining it whole rather
      // than truncating keeps six watched projects merely long-named.
      subject: slugs === null ? "all" : slugs.join("-"),
      following: slugs === null ? "all-projects" : slugs.join(","),
      baseline,
      intervalSec,
      wait: opts.wait,
      lastAlive: opts.lastAlive,
      render: (items, since, cursor) =>
        renderHuman(items, since, cursor, plain),
      emit,
      messaging: opts.messaging,
      frame: this.pushFrame(),
      session: () => this.ownSession(),
      home: this.context.home,
      clock: this.clock,
      note: (line) => this.note(line),
      signal: this.watchLifetime?.signal,
      open: this.context.openPeerPush,
    });
    try {
      return await runWatchLoop<CrossActivityItem>({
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
          onQuiet(cursor, totalMs, held);
        },
        drain: async (after) => {
          const page = await drainCrossActivity(client, projects, {
            after,
            types,
            scope,
            onPage: scopeApplied,
            ...(await self.params()),
          });
          await ensureSpellings(page.items);
          if (wantsCards) {
            await cards.add(
              page.items.map((item) => ({
                ...spellingOf(item.project),
                item,
                project: item.project,
                number: item.issue_number,
              })),
            );
          }
          return page;
        },
        onItems: (items, cursor) => {
          follow.seen(cursor);
          if (this.printCursor) return this.emitCursorOnly(cursor);
          if (!follow.silent) emit(items, follow.since(), cursor);
        },
        onEmpty: (cursor) => {
          follow.seen(cursor);
          this.emitEmpty(cursor, timeoutSec, paint);
        },
      });
    } finally {
      await follow.finish();
    }
  }

  /**
   * The watch set: a comma-separated -p (or TODOU_PROJECT) list, or null
   * for --all-projects, where enumeration is the server's job — done per
   * request, so a long watch picks up projects created after it started.
   */
  private resolveSlugs(): string[] | null {
    if (this.allProjects) {
      if (this.project !== undefined) {
        throw new CliError(
          "--all-projects conflicts with -p/--project",
          "pass an explicit project list or the flag, not both",
        );
      }
      return null;
    }
    const slugs = [
      ...new Set(
        this.requireProject()
          .split(",")
          .map((slug) => slug.trim())
          .filter((slug) => slug !== ""),
      ),
    ];
    if (slugs.length === 0) {
      throw new CliError("-p/--project names no project");
    }
    return slugs;
  }

  private emitCursorOnly(cursor: string | undefined): void {
    this.print(printableCursor(cursor, "in the watch set"));
  }

  private emitEmpty(
    cursor: string | undefined,
    timeoutSec: number,
    paint: ReturnType<typeof makePainter>,
    format?: RefFormat,
  ): void {
    if (this.printCursor) {
      this.emitCursorOnly(cursor);
      return;
    }
    this.outputBatch([cursorRecord(cursor, format)], () =>
      [
        this.poll ? "no new activity" : `no new activity within ${timeoutSec}s`,
        ...(cursor === undefined ? [] : [paint("dim", `cursor: ${cursor}`)]),
      ].join("\n"),
    );
  }
}

/**
 * A 404 in multi-project mode is ambiguous: an unknown project in the
 * list, or a server that predates GET /activity entirely. Name both — a
 * sentinel migrating early must learn it needs a server deploy, not a
 * different cursor.
 */
function rethrow404AsHint(error: unknown): never {
  if (error instanceof TodouError && error.status === 404) {
    throw new CliError(
      error.message === "404"
        ? "GET /activity is not available on this server"
        : inline(error.message),
      "a listed project does not exist, or the server predates multi-project watch (T-93) — single-project watch works either way",
    );
  }
  throw error;
}

/** `--mine`: every axis of "concerns this account" the server knows. */
const MINE_T576 = ["assigned", "mentioned"];
const MINE_T997 = ["answered", "reviewed"];

/**
 * A server that predates `scope` ignores it and hands back the whole
 * stream, which still resumes correctly — so the watch carries on, but says
 * once that it is not narrowed, rather than letting a reader take the noise
 * for news that concerns it.
 */
function scopeEchoCheck(
  scope: string | undefined,
  note: (line: string) => void,
): (page: { scope?: string[] }) => void {
  let warned = false;
  return (page) => {
    if (scope === undefined || warned || page.scope !== undefined) return;
    warned = true;
    note(
      "warning: this server predates --mine (T-576) and ignored it — every entry in the watch set is being delivered",
    );
  };
}

/**
 * What `--mine` sends, narrowed once if the server is older than T-997. A
 * server that knows `scope` checks the values in order and refuses the
 * first it does not know, and one predating T-997 knows only T-576's two —
 * so dropping both of T-997's values at once means one resend is enough.
 * Only that refusal narrows: its message is fixed in that older server's
 * code, and no newer server says it.
 */
function mineScope(mine: boolean, note: (line: string) => void) {
  let narrowed = false;
  return {
    value: (): string | undefined =>
      mine
        ? (narrowed ? MINE_T576 : [...MINE_T576, ...MINE_T997]).join(",")
        : undefined,
    narrowed: (error: unknown): boolean => {
      if (
        narrowed ||
        !(error instanceof TodouError) ||
        error.status !== 422 ||
        !MINE_T997.some((value) =>
          error.message.startsWith(`unknown activity scope "${value}"`),
        )
      ) {
        return false;
      }
      narrowed = true;
      note(
        "warning: this server predates answers and reviews in --mine (T-997) — they reach this watch only on cards assigned to this account",
      );
      return true;
    },
  };
}

type MineScope = ReturnType<typeof mineScope>;

/** Sends `request` with the current scope, and once more if it narrowed. */
async function withScope<T>(
  scope: MineScope,
  request: (scope: string | undefined) => Promise<T>,
): Promise<T> {
  try {
    return await request(scope.value());
  } catch (error) {
    if (!scope.narrowed(error)) throw error;
    return request(scope.value());
  }
}

type DrainOpts = {
  after?: string;
  types?: string;
  scope: MineScope;
  onPage: (page: { scope?: string[] }) => void;
} & SelfFilter;

/** Forward-drains the project activity stream (same shape as drainTimeline). */
async function drainActivity(
  client: TodouClient,
  project: string,
  opts: DrainOpts,
): Promise<{ items: ActivityItem[]; cursor: string | undefined }> {
  return drainPaged("activity", opts.after, async (after) => {
    const page = await withScope(opts.scope, (scope) =>
      client.getActivity(project, {
        after,
        types: opts.types,
        scope,
        exclude_actor: opts.excludeActor,
        exclude_agent_session: opts.excludeAgentSession,
        limit: 100,
      }),
    );
    opts.onPage(page);
    return page;
  });
}

/** Forward-drains GET /activity across the watch set (undefined = all). */
async function drainCrossActivity(
  client: TodouClient,
  projects: string | undefined,
  opts: DrainOpts,
): Promise<{ items: CrossActivityItem[]; cursor: string | undefined }> {
  return drainPaged("activity", opts.after, async (after) => {
    const page = await withScope(opts.scope, (scope) =>
      client.getCrossActivity({
        projects,
        after,
        types: opts.types,
        scope,
        exclude_actor: opts.excludeActor,
        exclude_agent_session: opts.excludeAgentSession,
        limit: 100,
      }),
    ).catch(rethrow404AsHint);
    opts.onPage(page);
    return page;
  });
}
