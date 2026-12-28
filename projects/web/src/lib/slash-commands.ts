import {
  type ArgValue,
  type CommandDef,
  type CommandRegistry,
  commandLinesOf,
  createCommandRegistry,
  didYouMean,
  type ParsedDraft as OrzParsedDraft,
  slugifyCommandName,
  type ValueOption,
  type ValueProviders,
} from "@orz/query";
import type {
  CapabilityId,
  CommandInput,
  CrossedReason,
  HideSelection,
  Label,
  Member,
  MemberRole,
  Status,
  TimelineItem,
} from "@todou/shared";
import {
  actionTextProblem,
  can,
  canonicalizeLabelName,
  SKIP_REASON_LABEL,
  selectHidable,
} from "@todou/shared";
import { displayNameOf } from "@/components/shared/user-chip.tsx";

/**
 * Slash commands (T-161), todou's half: which commands a page offers, what
 * each one compiles to, and what a draft that carries them means. The
 * grammar of a command line is `@orz/query`'s: a command is an ordinary
 * draft line that happens to parse, the panel only helps type it, and both
 * the editor and the send read the same verdict from the same registry.
 */

/**
 * What the parse layer emits. `/hide-all` cannot compile to a `CommandInput`
 * here: the id list comes from draining the timeline, which is async, while
 * everything in this file is pure and re-runs on every keystroke. So the
 * draft carries the intent and the composer resolves it at submit time.
 *
 * Two names for what looks like one thing, deliberately: an intent a
 * keystroke can revoke and an id list a transaction will apply are not the
 * same value, and collapsing them would put an empty `comment_ids` sentinel
 * on the wire.
 */
export type DraftCommand =
  | CommandInput
  | { type: "hide_all"; hidden: boolean; force: boolean };

/**
 * `/me` (T-575), which is not a command at all but a statement about the
 * body: the submission's comment is an action. Kept out of `DraftCommand` so
 * nothing that folds commands into fields has to know it exists.
 */
export type ActionDraft = { type: "action"; text: string };

export type SlashCommand = DraftCommand | ActionDraft;

/** The registry and the names its arguments are checked against. */
export type CommandSet = {
  registry: CommandRegistry<SlashCommand>;
  providers: ValueProviders;
  /**
   * The status each argument-less status command moves the card to, by
   * command name, so the panel can draw it as a status (T-926). A command's
   * `detail` is text, which has no room for the colour.
   */
  targets: ReadonlyMap<string, Status>;
  /** The card's spec as `/approve` and `/request-changes` judge it; null is none. */
  spec: SpecCommandState | null;
  /**
   * The commands this page has that the reader's role does not run, by name
   * (T-1092). They stay in the registry, or `/close` from a reporter would go
   * out as prose; the panel leaves them out.
   */
  refused: ReadonlySet<string>;
};

/**
 * What `/approve` and `/request-changes` (T-1002) need to know of the card's
 * spec to say before the send what the server would refuse. The server judges
 * again: what is read here can be a moment old.
 */
export type SpecCommandState = {
  /** The card's current version. */
  version: number;
  withdrawn: boolean;
  pushedByMe: boolean;
  approvedThisRound: boolean;
  /** Annotations the reader staged on the spec page and has not submitted. */
  staged: number;
};

/**
 * Options carry what they name, so the panel draws a status, a label or a
 * person the way the rest of the app does.
 */
export type StatusOption = ValueOption & { status: Status };
export type LabelOption = ValueOption & { label: Label };
export type MemberOption = ValueOption & { user: Member["user"] };

/**
 * Fixed names win over the ones derived from status names. A status called
 * "Close" would otherwise shadow `/close`, and which one the user meant is
 * unknowable; the loser stays reachable as `/status Close`.
 */
const RESERVED = new Set([
  "close",
  "reopen",
  "status",
  "label",
  "unlabel",
  "assign",
  "unassign",
  "hide-all",
  "unhide-all",
  "me",
  "approve",
  "request-changes",
]);

/** Which page the registry is for; not every command exists on both. */
export type CommandSurface = "comment" | "new-issue";

/**
 * `command` for a reader who may not run it: read from the same lines, and
 * broken whatever it is given. The argument is free text taken as typed, so
 * that `/status nowhere` and an unclosed quote are answered with the reason
 * that matters and not with one the author would fix in vain.
 */
function refusedCommand(
  command: CommandDef<SlashCommand>,
): CommandDef<SlashCommand> {
  return {
    ...command,
    args: command.args.map((arg) => ({
      ...arg,
      value: { kind: "free" },
      verbatim: true,
    })),
    foundByValue: false,
    compile: () => null,
    invalidReason: () =>
      `/${command.name}: you can't run this command in this project`,
  };
}

/** `--status` aside, the same rule the CLI's `resolveClosedStatus` follows. */
function firstClosedStatus(statuses: Status[]): Status | undefined {
  return statuses
    .filter((s) => s.category === "closed")
    .sort((a, b) => a.position - b.position)[0];
}

/** The project default when it is open, else the first open status. */
function defaultOpenStatus(statuses: Status[]): Status | undefined {
  const open = statuses
    .filter((s) => s.category === "open")
    .sort((a, b) => a.position - b.position);
  return open.find((s) => s.is_default) ?? open[0];
}

/** The one argument every todou command takes at most, as typed. */
const only = (args: readonly ArgValue[]): string => {
  const value = args[0];
  return typeof value === "string" ? value.trim() : "";
};

/**
 * Why `typed` names nothing, as `@orz/query` says it of a named value: the
 * nearest of `candidates`, when one is near enough, as a suggestion.
 */
function nothingNamed(
  command: string,
  typed: string,
  candidates: readonly string[],
  compare = typed,
): string {
  const suggestion = didYouMean(compare, candidates);
  const reason = `/${command}: nothing named "${typed}"`;
  return suggestion === null
    ? reason
    : `${reason} (did you mean "${suggestion}"?)`;
}

/**
 * Every argument takes the rest of its line, as a todou command always has:
 * `/label In Progress` needs no quotes, and `/assign alice bob` is one login
 * that does not exist, not two. A quoted argument is one word, so `/label
 * "Won't fix"` works too.
 */
export function buildCommandRegistry({
  statuses,
  labels,
  members,
  me,
  surface,
  role,
  spec = null,
}: {
  statuses: Status[];
  labels: Label[];
  members: Member[];
  me: { id: number; login: string } | undefined;
  surface: CommandSurface;
  /** The reader's here; null is nobody, who runs nothing. */
  role: MemberRole | null;
  spec?: SpecCommandState | null;
}): CommandSet {
  const commands: CommandDef<SlashCommand>[] = [];
  const targets = new Map<string, Status>();
  const refused = new Set<string>();
  /** `needs` is all the server asks of whoever sends it. */
  const offer = (
    needs: readonly CapabilityId[],
    command: CommandDef<SlashCommand>,
  ) => {
    if (needs.every((cap) => can(role, cap))) {
      commands.push(command);
      return;
    }
    refused.add(command.name);
    commands.push(refusedCommand(command));
  };
  // What the server asks before any command of the page's submission.
  const gate = surface === "comment" ? "comment.commands" : "issue.triage";

  const statusByName = (name: string): Status | undefined =>
    statuses.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
  const statusCommand = (
    name: string,
    target: Status,
    summary: string,
  ): CommandDef<SlashCommand> => {
    targets.set(name, target);
    return {
      name,
      detail: `→ ${target.name}`,
      args: [],
      summarize: () => summary,
      compile: () => ({ type: "status", status_id: target.id }),
    };
  };

  const closed = firstClosedStatus(statuses);
  if (closed !== undefined) {
    offer([gate], statusCommand("close", closed, "close"));
  }
  const reopened = defaultOpenStatus(statuses);
  if (reopened !== undefined) {
    offer([gate], statusCommand("reopen", reopened, "reopen"));
  }

  offer([gate], {
    name: "status",
    detail: "move to a status by name",
    args: [
      {
        name: "status",
        value: { kind: "named", source: "status" },
        rest: true,
      },
    ],
    summarize: (args) =>
      `move to ${statusByName(only(args))?.name ?? only(args)}`,
    compile: (args) => {
      const status = statusByName(only(args));
      return status === undefined
        ? null
        : { type: "status", status_id: status.id };
    },
  });

  // `free` rather than `named`: a label is found by its canonical spelling,
  // which folds runs of spaces the provider's names would not.
  const labelByName = (name: string): Label | undefined => {
    const wanted = canonicalizeLabelName(name).toLowerCase();
    return labels.find((l) => l.name.toLowerCase() === wanted);
  };
  const labelNames = labels.map((l) => l.name);
  for (const [name, type] of [
    ["label", "label_add"],
    ["unlabel", "label_remove"],
  ] as const) {
    offer([gate], {
      name,
      detail: name === "label" ? "add a label" : "remove a label",
      args: [
        { name: "label", value: { kind: "free", source: "label" }, rest: true },
      ],
      // Only `/label` offers whole lines (T-1000): every other command is
      // still typed by name first and its value picked after.
      foundByValue: name === "label",
      summarize: (args) =>
        `${name} ${labelByName(only(args))?.name ?? only(args)}`,
      compile: (args) => {
        const label = labelByName(only(args));
        return label === undefined ? null : { type, label_id: label.id };
      },
      invalidReason: (args) => nothingNamed(name, only(args), labelNames),
    });
  }

  // `me` is the CLI's spelling too, so muscle memory carries over. It is
  // accepted but not offered, not even as a value of the argument's spec,
  // which `slotValues` would list as a row of its own: the panel already has
  // the reader under their login, and a second row for the same person reads
  // as two people (T-865). `free` rather than `named`, so `@alice` and `@me`
  // work as they always have.
  const memberByLogin = (login: string): { id: number } | undefined => {
    const wanted = login.trim().toLowerCase();
    if (wanted === "me" || wanted === "@me") return me;
    const bare = wanted.startsWith("@") ? wanted.slice(1) : wanted;
    return members.find((m) => m.user.login.toLowerCase() === bare)?.user;
  };
  const logins = members.map((m) => m.user.login);
  for (const [name, type] of [
    ["assign", "assign"],
    ["unassign", "unassign"],
  ] as const) {
    offer([gate], {
      name,
      detail: name === "assign" ? "assign someone" : "remove an assignee",
      args: [
        {
          name: "member",
          value: { kind: "free", source: "member" },
          rest: true,
        },
      ],
      summarize: (args) => `${name} ${only(args)}`,
      compile: (args) => {
        const user = memberByLogin(only(args));
        return user === undefined ? null : { type, user_id: user.id };
      },
      invalidReason: (args) =>
        nothingNamed(name, only(args), logins, only(args).replace(/^@/, "")),
    });
  }

  // Only on a card: a page whose issue does not exist yet has no comments,
  // so offering these there would be offering nothing (T-307).
  if (surface === "comment") {
    offer([gate, "comment.hide"], {
      name: "hide-all",
      detail: "hide every comment before this one",
      args: [
        {
          name: "force",
          value: { kind: "enum", values: ["force"] },
          optional: true,
          rest: true,
        },
      ],
      summarize: (args) =>
        args.length === 0 ? "hide every comment" : "hide every comment, force",
      compile: (args) =>
        args.length === 0 || only(args).toLowerCase() === "force"
          ? { type: "hide_all", hidden: true, force: args.length > 0 }
          : null,
    });
    offer([gate, "comment.hide"], {
      name: "unhide-all",
      detail: "put every hidden comment back",
      args: [],
      summarize: () => "unhide every comment",
      compile: () => ({ type: "hide_all", hidden: false, force: false }),
    });
    offer([], {
      name: "me",
      detail: "say what you are doing, after your name",
      // Verbatim, so text that opens with a quote keeps it: `/me "LGTM"`.
      args: [
        { name: "text", value: { kind: "free" }, rest: true, verbatim: true },
      ],
      summarize: () => "post as an action",
      compile: (args) =>
        actionTextProblem(only(args)) === null
          ? { type: "action", text: only(args) }
          : null,
      invalidReason: (args) => {
        const problem = actionTextProblem(only(args));
        return problem === null ? "" : `/me: ${problem}`;
      },
    });
    offer([gate, "spec.review"], specReviewCommand("approve", spec));
    offer([gate, "spec.review"], specReviewCommand("request-changes", spec));
  }

  // `createCommandRegistry` throws on a name given twice, so a status whose
  // name slugs to one already taken is skipped here, as it always was.
  for (const status of statuses) {
    const name = slugifyCommandName(status.name);
    if (name === "" || RESERVED.has(name)) continue;
    if (commands.some((c) => c.name === name)) continue;
    offer([gate], statusCommand(name, status, `move to ${status.name}`));
  }

  // The reader first, since assigning oneself is the common case. A reader
  // who is not a member is not listed: the server takes members only.
  const memberOptions: MemberOption[] = [
    ...members.filter((m) => m.user.id === me?.id),
    ...members.filter((m) => m.user.id !== me?.id),
  ].map((m) => ({
    value: m.user.login,
    hint: displayNameOf(m.user),
    user: m.user,
  }));
  return {
    registry: createCommandRegistry(commands),
    providers: {
      status: {
        options: statuses.map(
          (status): StatusOption => ({ value: status.name, status }),
        ),
      },
      label: {
        options: labels.map(
          (label): LabelOption => ({ value: label.name, label }),
        ),
      },
      member: { options: memberOptions },
    },
    targets,
    spec,
    refused,
  };
}

/**
 * Why a verdict on `spec` would be refused, in the order the server checks,
 * or null when it would not. Staged annotations come last and are the
 * client's own rule: the server never sees them, and a verdict sent from
 * here would leave them behind, unsent.
 */
function specReviewProblem(
  name: "approve" | "request-changes",
  spec: SpecCommandState | null,
): string | null {
  const command = `/${name}`;
  if (spec === null) return `${command}: this card has no spec`;
  const version = `v${spec.version}`;
  if (spec.pushedByMe) return `${command}: ${version} was pushed by you`;
  if (spec.withdrawn) return `${command}: ${version} is withdrawn`;
  if (name === "approve" && spec.approvedThisRound) {
    return `${command}: you already approved ${version}`;
  }
  if (spec.staged > 0) {
    return `${command}: ${
      spec.staged === 1
        ? "1 spec comment is still a draft"
        : `${spec.staged} spec comments are still drafts`
    }`;
  }
  return null;
}

/**
 * `/approve [text]` and `/request-changes [text]` (T-1002). The text is the
 * review's summary; the rest of the message stays an ordinary comment.
 * Verbatim, as `/me`'s is, so a summary that opens with a quote keeps it.
 */
function specReviewCommand(
  name: "approve" | "request-changes",
  spec: SpecCommandState | null,
): CommandDef<SlashCommand> {
  const verb = name === "approve" ? "approve spec" : "request changes on spec";
  const words = spec === null ? "" : `${verb} v${spec.version}`;
  return {
    name,
    // Only ever shown with a spec: the panel leaves both rows out without one.
    detail: words,
    args: [
      {
        name: "text",
        value: { kind: "free" },
        rest: true,
        verbatim: true,
        optional: true,
      },
    ],
    summarize: () => words,
    compile: (args) => {
      if (spec === null || specReviewProblem(name, spec) !== null) return null;
      const body = only(args);
      return {
        type: "spec_review",
        verdict: name === "approve" ? "approve" : "request_changes",
        version: spec.version,
        ...(body === "" ? {} : { body }),
      };
    },
    invalidReason: () => specReviewProblem(name, spec) ?? "",
  };
}

export type ParsedDraft = OrzParsedDraft<DraftCommand> & {
  /** The `/me` text when the draft is an action (T-575), else null. */
  action: string | null;
};

/**
 * What a draft means: its commands, the body left once their lines are out,
 * and whether it is a `/me` action. A line that reads as a command but will
 * not be done is in `invalid`, with the reason the author is shown.
 */
export function parseDraft(text: string, set: CommandSet): ParsedDraft {
  const lines = text.split("\n");
  const found = commandLinesOf(text, set.registry, set.providers);
  const commands: DraftCommand[] = [];
  const invalid: { line: string; reason: string }[] = [];
  const summaries: string[] = [];
  const kept: string[] = [];
  let action: string | null = null;
  let reviewed = false;

  for (const [i, line] of lines.entries()) {
    const recognized = found.get(i);
    if (recognized === undefined) {
      kept.push(line);
      continue;
    }
    if (recognized.compiled === null) {
      invalid.push({ line: line.trim(), reason: recognized.reason ?? "" });
      continue;
    }
    if (recognized.compiled.type === "action") {
      if (action !== null) {
        invalid.push({ line: line.trim(), reason: "/me: one per message" });
      } else {
        action = recognized.compiled.text;
      }
      continue;
    }
    if (recognized.compiled.type === "spec_review") {
      // The server takes one verdict per submission.
      if (reviewed) {
        invalid.push({
          line: line.trim(),
          reason: `/${recognized.command.name}: one spec review per message`,
        });
        continue;
      }
      reviewed = true;
    }
    commands.push(recognized.compiled);
    summaries.push(recognized.command.summarize(recognized.args));
  }

  const body = kept.join("\n").trim();
  // The action is the whole message: prose beside it would have to be either
  // dropped or glued onto a status line, and neither is what was typed.
  if (action !== null && body !== "") {
    invalid.push({
      line: `/me ${action}`,
      reason: "/me is the whole message — post the rest as a comment",
    });
  }
  return { body, commands, action, invalid, summaries };
}

/** How `@orz/query` tells a line that may be a command: a slash, then a name. */
const COMMAND_HEAD = /^\/([a-z0-9-]+)(?:[ \t]|$)/;

/** One command, `/x`, that reads any line spelling it. */
const ANY_LINE = createCommandRegistry<never>([
  {
    name: "x",
    detail: "",
    args: [],
    summarize: () => "",
    compile: () => null,
  },
]);

/**
 * The lines of `text` written as a command that none of `set` reads (T-1002).
 * Typed into the box such a line is prose, as `/clsoe` is, and the reader
 * sees it go out as written. A macro is sent without being looked at, and its
 * lines were written as commands — `/next` in a project with no Next — so
 * there they are refused instead.
 */
export function unknownCommandLines(
  text: string,
  set: CommandSet,
): { line: string; reason: string }[] {
  const lines = text.split("\n");
  const found = commandLinesOf(text, set.registry, set.providers);
  // Where a command could stand at all — not in a code block — asked of
  // `@orz/query` itself, with every such line spelled as a command it knows.
  const head = (line: string) => COMMAND_HEAD.exec(line.trimEnd())?.[1];
  const outsideCode = commandLinesOf(
    lines.map((line) => (head(line) === undefined ? line : "/x")).join("\n"),
    ANY_LINE,
  );
  const unknown: { line: string; reason: string }[] = [];
  for (const [i, line] of lines.entries()) {
    if (found.has(i) || !outsideCode.has(i)) continue;
    const name = head(line);
    if (name === undefined) continue;
    unknown.push({
      line: line.trim(),
      reason: set.registry.byName.has(name)
        ? `/${name}: wrong arguments`
        : `/${name}: no such command here`,
    });
  }
  return unknown;
}

/**
 * Why a macro of `body` is refused whatever the box holds, or null (T-1188):
 * the first line that sending it would stop at, in the words it is told with.
 */
export function macroProblem(body: string, set: CommandSet): string | null {
  const [problem] = [
    ...parseDraft(body, set).invalid,
    ...unknownCommandLines(body, set),
  ];
  return problem?.reason ?? null;
}

/** Whether `text` has a line that is a command the reader may not run. */
export function carriesRefused(text: string, set: CommandSet): boolean {
  const lines = commandLinesOf(text, set.registry, set.providers);
  return [...lines.values()].some((line) => set.refused.has(line.command.name));
}

/** The three fields the new-issue sidebar holds, as commands see them. */
export type IssueDraftFields = {
  statusId: string;
  labelIds: number[];
  assigneeIds: number[];
};

/**
 * Fold the parsed commands into the new-issue draft (T-307). `POST issues`
 * already takes the three fields, so nothing new goes to the server — the
 * commands are a second way of filling the same form.
 *
 * The switch is exhaustive on purpose: a new `CommandInput` variant has to
 * fail the build here rather than be silently ignored on this page.
 */
export function applyDraftCommands(
  state: IssueDraftFields,
  commands: DraftCommand[],
): IssueDraftFields {
  let { statusId } = state;
  const labelIds = new Set(state.labelIds);
  const assigneeIds = new Set(state.assigneeIds);
  for (const command of commands) {
    switch (command.type) {
      case "status":
        statusId = String(command.status_id);
        break;
      case "label_add":
        labelIds.add(command.label_id);
        break;
      case "label_remove":
        labelIds.delete(command.label_id);
        break;
      case "assign":
        assigneeIds.add(command.user_id);
        break;
      case "unassign":
        assigneeIds.delete(command.user_id);
        break;
      case "hide_all":
      case "comments_hide":
      case "spec_review":
        // Unreachable: `buildCommandRegistry` offers neither `/hide-all` nor
        // `/approve` on this surface, so no draft here can parse into one.
        break;
      default:
        command satisfies never;
    }
  }
  return {
    statusId,
    labelIds: [...labelIds],
    assigneeIds: [...assigneeIds],
  };
}

/** One value the new-issue sidebar holds, as a command line can set it. */
export type SidebarValue =
  | { field: "status" }
  | { field: "label"; id: number }
  | { field: "assignee"; id: number };

function sets(command: DraftCommand, value: SidebarValue): boolean {
  if (value.field === "status") return command.type === "status";
  if (value.field === "label") {
    return (
      (command.type === "label_add" || command.type === "label_remove") &&
      command.label_id === value.id
    );
  }
  return (
    (command.type === "assign" || command.type === "unassign") &&
    command.user_id === value.id
  );
}

/**
 * The lines of `text` (0-based) whose command sets `value`, ascending. A
 * line that does not compile is prose to the submit, so it sets nothing.
 */
export function commandLinesSetting(
  text: string,
  set: CommandSet,
  value: SidebarValue,
): number[] {
  const found: number[] = [];
  for (const [line, recognized] of commandLinesOf(
    text,
    set.registry,
    set.providers,
  )) {
    const command = recognized.compiled;
    if (command === null || command.type === "action") continue;
    if (sets(command, value)) found.push(line);
  }
  return found.sort((a, b) => a - b);
}

/**
 * Where to cut to take `lines` (0-based) out of `text` with their line
 * breaks, as ascending ranges in `text`'s own offsets, so one CodeMirror
 * transaction can take them all. A run of adjacent lines is one range; a
 * run that ends the text takes the break before it instead of after.
 */
export function lineDeletions(
  text: string,
  lines: readonly number[],
): Array<{ from: number; to: number }> {
  const starts = [0];
  for (
    let at = text.indexOf("\n");
    at !== -1;
    at = text.indexOf("\n", at + 1)
  ) {
    starts.push(at + 1);
  }
  const last = starts.length - 1;
  const wanted = [...new Set(lines)]
    .filter((line) => line >= 0 && line <= last)
    .sort((a, b) => a - b);
  const ranges: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < wanted.length; ) {
    const first = wanted[i] as number;
    let end = first;
    while (wanted[i + 1] === end + 1) {
      end++;
      i++;
    }
    i++;
    const from = starts[first] as number;
    if (end < last) {
      ranges.push({ from, to: starts[end + 1] as number });
    } else {
      ranges.push({ from: first === 0 ? 0 : from - 1, to: text.length });
    }
  }
  return ranges;
}

/** `text` with `ranges` (as `lineDeletions` gives them) cut out. */
export function withoutRanges(
  text: string,
  ranges: ReadonlyArray<{ from: number; to: number }>,
): string {
  let kept = "";
  let at = 0;
  for (const range of ranges) {
    kept += text.slice(at, range.from);
    at = range.to;
  }
  return kept + text.slice(at);
}

/**
 * The new-issue page's submit label. A sibling of `submitLabel` rather than a
 * parameter of it: this button always creates an issue, so it has no "Run"
 * case. It names none of the body's commands either — the sidebar already
 * shows what they set (T-865), and a label that grew with them widened the
 * page on a phone (T-880).
 */
export function newIssueSubmitLabel(state: {
  submitting: boolean;
  broken: number;
}): string {
  if (state.submitting) return "Creating…";
  if (state.broken > 0) {
    return `Fix ${state.broken === 1 ? "the command" : `${state.broken} commands`}`;
  }
  return "Create issue";
}

export type HideAllDraft = Extract<DraftCommand, { type: "hide_all" }>;

/**
 * Which comments one `/hide-all` line covers, over a drained timeline.
 *
 * `force` runs the by-id path so the exemptions do not hold anything back;
 * what it walks over comes back in `crossed`, which is what the preview
 * turns into "declines 1 unanswered question". Plain `/hide-all` keeps no
 * tail — "every comment" does not, whatever the CLI's `--keep-last 3`
 * default says.
 */
export function hideSelectionFor(
  items: TimelineItem[],
  draft: HideAllDraft,
): HideSelection {
  const opts = { hidden: draft.hidden };
  if (!draft.force)
    return selectHidable(items, { by: "all", keep_last: 0 }, opts);
  const ids = items
    .filter((item) => item.type === "comment")
    .map((item) => item.id);
  return selectHidable(items, { by: "ids", ids }, opts);
}

/**
 * Why a `/hide-all` or `/unhide-all` line does nothing: every comment it
 * would touch already has its way. Said in the error block when typed and in
 * the failure toast when a macro carries it, so the two cannot drift apart.
 */
export function nothingToHide(hidden: boolean): {
  line: string;
  reason: string;
} {
  return hidden
    ? {
        line: "/hide-all",
        reason:
          "/hide-all: nothing to hide — every comment here is already hidden or held back",
      }
    : {
        line: "/unhide-all",
        reason:
          "/unhide-all: nothing to unhide — no comment on this card is hidden",
      };
}

export type HidePreview = {
  /** One line: what the press will do, counted. */
  headline: string;
  /** What it holds back, and why; empty under `force`. */
  kept: Array<{ id: number; reason: string }>;
};

const CROSSED_SUMMARY: Record<CrossedReason, (n: number) => string> = {
  open_question: (n) =>
    `declines ${n} unanswered question${n === 1 ? "" : "s"}`,
  unresolved_anchor: (n) => `resolves ${n} annotation${n === 1 ? "" : "s"}`,
};

/**
 * The block above the editor. It names the irreversible half before the
 * press, which is the whole reason it exists: `unhide` restores a body, and
 * neither a declined answer nor a resolved annotation.
 *
 * Only the two exemptions are listed under `keeps`. `already` means somebody
 * got there first and is nothing to act on, and `kept_tail` cannot occur at
 * `keep_last: 0`.
 */
export function hidePreview(
  selection: HideSelection,
  draft: HideAllDraft,
): HidePreview {
  const n = selection.pick.length;
  if (!draft.hidden) {
    return { headline: `restores ${n} comment${n === 1 ? "" : "s"}`, kept: [] };
  }
  const kept = selection.skip.filter(
    (entry) =>
      entry.reason === "open_question" || entry.reason === "unresolved_anchor",
  );
  const counts = new Map<CrossedReason, number>();
  for (const entry of selection.crossed) {
    counts.set(entry.reason, (counts.get(entry.reason) ?? 0) + 1);
  }
  const parts = [`hides ${n} comment${n === 1 ? "" : "s"}`];
  if (kept.length > 0) parts.push(`keeps ${kept.length}`);
  for (const [reason, count] of counts) {
    parts.push(CROSSED_SUMMARY[reason](count));
  }
  return {
    headline: parts.join(" · "),
    kept: kept.map((entry) => ({
      id: entry.id,
      reason: `${SKIP_REASON_LABEL[entry.reason]} — /hide-all force hides it too`,
    })),
  };
}
