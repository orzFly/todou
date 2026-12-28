import { type Completion, CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  commandLinesOf,
  recognizeCommandLine,
  slugifyCommandName,
  summarizeCommands,
} from "@orz/query";
import {
  type CapabilityId,
  can,
  type Label,
  MEMBER_ROLES,
  type Member,
  type MemberRole,
  type Status,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  faceOptionClass,
  statusTargetOf,
} from "../src/lib/editor/face-completion.tsx";
import { commandCompletion } from "../src/lib/editor/slash-commands.ts";
import { userOf } from "../src/lib/editor/user-completion.tsx";
import {
  buildCommandRegistry,
  type CommandSet,
  type CommandSurface,
  carriesRefused,
  commandLinesSetting,
  lineDeletions,
  type MemberOption,
  macroProblem,
  newIssueSubmitLabel,
  parseDraft,
  type SpecCommandState,
  unknownCommandLines,
  withoutRanges,
} from "../src/lib/slash-commands.ts";

const status = (
  id: number,
  name: string,
  category: "open" | "closed",
  position: number,
  is_default = false,
): Status => ({
  id,
  name,
  category,
  color: "#000000",
  position,
  is_default,
  remind_once: false,
});

const STATUSES: Status[] = [
  status(1, "Todo", "open", 0, true),
  status(2, "In Progress", "open", 1),
  status(3, "Done", "closed", 2),
  status(4, "Won't Fix", "closed", 3),
];

const LABELS: Label[] = [
  { id: 10, name: "bug", color: "#ff0000" },
  { id: 11, name: "area: web", color: "#00ff00" },
];

const member = (id: number, login: string): Member => ({
  user: {
    id,
    login,
    display_name: login === "alice" ? "Alice A." : login,
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  role: "writer",
  created_at: "2026-01-01T00:00:00.000Z",
});

const MEMBERS: Member[] = [member(100, "alice"), member(101, "Bob")];
const ME = { id: 100, login: "alice" };

const set = buildCommandRegistry({
  statuses: STATUSES,
  labels: LABELS,
  members: MEMBERS,
  me: ME,
  surface: "comment",
  role: "writer",
});

const recognize = (line: string, commands: CommandSet = set) =>
  recognizeCommandLine(line, commands.registry, commands.providers);
const parse = (text: string, commands: CommandSet = set) =>
  parseDraft(text, commands);

describe("slugifyCommandName", () => {
  // @orz/query's, which todou's own was copied into: the same names as before.
  it("lowercases and folds whitespace into hyphens", () => {
    expect(slugifyCommandName("In Progress")).toBe("in-progress");
    expect(slugifyCommandName("  Needs   Review ")).toBe("needs-review");
  });

  it("drops what a command word cannot carry", () => {
    expect(slugifyCommandName("Won't Fix")).toBe("wont-fix");
    expect(slugifyCommandName("Blocked?!")).toBe("blocked");
    expect(slugifyCommandName("需要评审")).toBe("");
  });
});

describe("buildCommandRegistry", () => {
  it("derives one command per status, plus the fixed ones", () => {
    expect(set.registry.commands.map((c) => c.name)).toEqual([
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
      "todo",
      "in-progress",
      "done",
      "wont-fix",
    ]);
  });

  it("offers no hide commands or /me on the new-issue surface", () => {
    const page = buildCommandRegistry({
      statuses: STATUSES,
      labels: LABELS,
      members: MEMBERS,
      me: ME,
      surface: "new-issue",
      role: "writer",
    });
    expect(page.registry.byName.has("hide-all")).toBe(false);
    expect(page.registry.byName.has("unhide-all")).toBe(false);
    expect(page.registry.byName.has("me")).toBe(false);
    // …and the line stays prose rather than becoming a broken command.
    expect(recognize("/hide-all", page)).toBeNull();
    expect(page.registry.byName.has("label")).toBe(true);
  });

  it("takes /hide-all bare or with force, and nothing else", () => {
    expect(recognize("/hide-all")?.compiled).toEqual({
      type: "hide_all",
      hidden: true,
      force: false,
    });
    expect(recognize("/hide-all force")?.compiled).toEqual({
      type: "hide_all",
      hidden: true,
      force: true,
    });
    expect(recognize("/unhide-all")?.compiled).toEqual({
      type: "hide_all",
      hidden: false,
      force: false,
    });

    const wrong = parse("/hide-all quietly");
    expect(wrong.commands).toEqual([]);
    expect(wrong.invalid).toEqual([
      {
        line: "/hide-all quietly",
        reason: '/hide-all: "quietly" is not one of force',
      },
    ]);
  });

  it("closes to the first closed status and reopens to the default open one", () => {
    expect(recognize("/close")?.compiled).toEqual({
      type: "status",
      status_id: 3,
    });
    expect(recognize("/reopen")?.compiled).toEqual({
      type: "status",
      status_id: 1,
    });
  });

  it("keeps a reserved word for itself when a status name collides", () => {
    const colliding = buildCommandRegistry({
      statuses: [status(7, "Close", "closed", 0), status(8, "Open", "open", 1)],
      labels: [],
      members: [],
      me: ME,
      surface: "comment",
      role: "writer",
    });
    // /close is still the closed-category shorthand — which here happens to
    // be the same status — and the colliding name is reachable explicitly.
    expect(
      colliding.registry.commands.filter((c) => c.name === "close"),
    ).toHaveLength(1);
    expect(recognize("/status Close", colliding)?.compiled).toEqual({
      type: "status",
      status_id: 7,
    });
    expect(colliding.registry.commands.map((c) => c.name)).toContain("open");
  });

  it("skips a status whose command name another status took", () => {
    // `createCommandRegistry` throws on a name given twice.
    const twins = buildCommandRegistry({
      statuses: [
        status(1, "In Review", "open", 0),
        status(2, "In  Review", "open", 1),
      ],
      labels: [],
      members: [],
      me: ME,
      surface: "comment",
      role: "writer",
    });
    expect(
      twins.registry.commands.filter((c) => c.name === "in-review"),
    ).toHaveLength(1);
    expect(recognize("/in-review", twins)?.compiled).toEqual({
      type: "status",
      status_id: 1,
    });
  });

  it("offers no /close when the project has no closed status", () => {
    const openOnly = buildCommandRegistry({
      statuses: [status(1, "Todo", "open", 0)],
      labels: [],
      members: [],
      me: ME,
      surface: "comment",
      role: "writer",
    });
    expect(openOnly.registry.byName.has("close")).toBe(false);
  });
});

describe("the names a command's argument is checked against", () => {
  const options = (commands: CommandSet, source: string) => {
    const provider = commands.providers[source];
    return provider !== undefined && "options" in provider
      ? (provider.options ?? [])
      : [];
  };

  it("lists the statuses and labels, each carrying what it names", () => {
    expect(options(set, "status")).toEqual(
      STATUSES.map((s) => ({ value: s.name, status: s })),
    );
    expect(options(set, "label")).toEqual(
      LABELS.map((l) => ({ value: l.name, label: l })),
    );
  });

  it("lists the reader once, under their login, and no `me` (T-865)", () => {
    expect(
      (options(set, "member") as MemberOption[]).map((o) => [
        o.value,
        o.hint,
        o.user.id,
      ]),
    ).toEqual([
      ["alice", "Alice A.", 100],
      ["Bob", "Bob", 101],
    ]);
    expect(set.registry.byName.get("assign")?.args[0]?.value).toEqual({
      kind: "free",
      source: "member",
    });
  });

  it("puts the reader first wherever the member list has them", () => {
    const bob = buildCommandRegistry({
      statuses: STATUSES,
      labels: LABELS,
      members: MEMBERS,
      me: { id: 101, login: "Bob" },
      surface: "comment",
      role: "writer",
    });
    expect(options(bob, "member").map((o) => o.value)).toEqual([
      "Bob",
      "alice",
    ]);
    expect(bob.registry.byName.get("unassign")?.args[0]?.value).toEqual({
      kind: "free",
      source: "member",
    });
  });

  it("offers no `me` without a reader, nor to a reader who is not a member", () => {
    const anonymous = buildCommandRegistry({
      statuses: STATUSES,
      labels: LABELS,
      members: MEMBERS,
      me: undefined,
      surface: "comment",
      role: "writer",
    });
    expect(options(anonymous, "member").map((o) => o.value)).toEqual([
      "alice",
      "Bob",
    ]);
    expect(anonymous.registry.byName.get("assign")?.args[0]?.value).toEqual({
      kind: "free",
      source: "member",
    });

    const outsider = buildCommandRegistry({
      statuses: STATUSES,
      labels: LABELS,
      members: MEMBERS,
      me: { id: 999, login: "visitor" },
      surface: "comment",
      role: "writer",
    });
    expect(options(outsider, "member").map((o) => o.value)).toEqual([
      "alice",
      "Bob",
    ]);
    expect(outsider.registry.byName.get("assign")?.args[0]?.value).toEqual({
      kind: "free",
      source: "member",
    });
    expect(recognize("/assign me", outsider)?.compiled).toEqual({
      type: "assign",
      user_id: 999,
    });
  });
});

describe("a command line", () => {
  it("takes the rest of the line as the argument", () => {
    const parsed = recognize("/label area: web");
    expect(parsed?.args).toEqual(["area: web"]);
    expect(parsed?.compiled).toEqual({ type: "label_add", label_id: 11 });
  });

  it("takes a quoted argument as one word", () => {
    const wontFix = buildCommandRegistry({
      statuses: STATUSES,
      labels: [{ id: 12, name: "Won't fix", color: "#000000" }],
      members: [],
      me: ME,
      surface: "comment",
      role: "writer",
    });
    expect(recognize(`/label "Won't fix"`, wontFix)?.compiled).toEqual({
      type: "label_add",
      label_id: 12,
    });
    expect(recognize("/label Won't fix", wontFix)?.compiled).toEqual({
      type: "label_add",
      label_id: 12,
    });
  });

  it("matches label and status names case-insensitively", () => {
    expect(recognize("/unlabel BUG")?.compiled).toEqual({
      type: "label_remove",
      label_id: 10,
    });
    expect(recognize("/status done")?.compiled).toEqual({
      type: "status",
      status_id: 3,
    });
  });

  it("resolves me and @-prefixed logins for assignment", () => {
    expect(recognize("/assign me")?.compiled).toEqual({
      type: "assign",
      user_id: 100,
    });
    expect(recognize("/assign @me")?.compiled).toEqual({
      type: "assign",
      user_id: 100,
    });
    expect(recognize("/unassign @bob")?.compiled).toEqual({
      type: "unassign",
      user_id: 101,
    });
  });

  it("reads two logins as one that names nobody, not as two", () => {
    const parsed = parse("/assign alice bob");
    expect(parsed.commands).toEqual([]);
    expect(parsed.body).toBe("");
    expect(parsed.invalid).toEqual([
      {
        line: "/assign alice bob",
        reason: '/assign: nothing named "alice bob"',
      },
    ]);
  });

  it("ignores unknown commands and misspellings", () => {
    expect(recognize("/clsoe")).toBeNull();
    expect(recognize("/")).toBeNull();
  });

  it("wants the slash at the start of the line", () => {
    expect(recognize("please /close")).toBeNull();
    expect(recognize(" /close")).toBeNull();
  });

  it("is prose when a command that takes nothing has words after it", () => {
    expect(recognize("/close this now")).toBeNull();
    expect(recognize("/close   ")?.args).toEqual([]);
  });

  it("is prose when a command that takes an argument has none", () => {
    expect(recognize("/label")).toBeNull();
    expect(recognize("/assign")).toBeNull();
  });
});

describe("parseDraft", () => {
  it("strips the command lines out of the body", () => {
    const parsed = parse("Shipping this.\n/close\n/label bug");
    expect(parsed.body).toBe("Shipping this.");
    expect(parsed.commands).toEqual([
      { type: "status", status_id: 3 },
      { type: "label_add", label_id: 10 },
    ]);
    expect(parsed.invalid).toEqual([]);
  });

  it("keeps the surrounding prose intact, blank lines and all", () => {
    const parsed = parse("first line\n\n/in-progress\n\nsecond line");
    expect(parsed.body).toBe("first line\n\n\nsecond line");
  });

  it("yields an empty body for a commands-only draft", () => {
    const parsed = parse("/close");
    expect(parsed.body).toBe("");
    expect(parsed.commands).toHaveLength(1);
  });

  it("leaves unknown slash lines in the body", () => {
    const parsed = parse("/clsoe\n/close");
    expect(parsed.body).toBe("/clsoe");
    expect(parsed.commands).toEqual([{ type: "status", status_id: 3 }]);
  });

  it("never reads commands inside a fenced code block", () => {
    const parsed = parse("```sh\n/close\n```\n/label bug");
    expect(parsed.body).toBe("```sh\n/close\n```");
    expect(parsed.commands).toEqual([{ type: "label_add", label_id: 10 }]);
  });

  it("honours tilde fences and longer closing fences", () => {
    expect(parse("~~~\n/close\n~~~").commands).toEqual([]);
    expect(parse("````\n```\n/close\n````\n/close").commands).toHaveLength(1);
  });

  it("treats an unclosed fence as code to its end", () => {
    expect(parse("```\n/close").commands).toEqual([]);
  });

  it("leaves an inline-code command as prose", () => {
    const parsed = parse("type `/close` to finish");
    expect(parsed.body).toBe("type `/close` to finish");
    expect(parsed.commands).toEqual([]);
  });

  it("reports an argument naming nothing, with the nearest name when one is near", () => {
    const parsed = parse(
      [
        "/label nope",
        "/label bgu",
        "/unassign nobody",
        "/assign @alcie",
        "/status Dnoe",
        "/status Shipped",
      ].join("\n"),
    );
    expect(parsed.commands).toEqual([]);
    expect(parsed.invalid).toEqual([
      { line: "/label nope", reason: '/label: nothing named "nope"' },
      {
        line: "/label bgu",
        reason: '/label: nothing named "bgu" (did you mean "bug"?)',
      },
      { line: "/unassign nobody", reason: '/unassign: nothing named "nobody"' },
      {
        line: "/assign @alcie",
        reason: '/assign: nothing named "@alcie" (did you mean "alice"?)',
      },
      {
        line: "/status Dnoe",
        reason: '/status: nothing named "Dnoe" (did you mean "Done"?)',
      },
      { line: "/status Shipped", reason: '/status: nothing named "Shipped"' },
    ]);
  });

  it("applies repeated commands in the order they appear", () => {
    const parsed = parse("/in-progress\n/close");
    expect(parsed.commands).toEqual([
      { type: "status", status_id: 2 },
      { type: "status", status_id: 3 },
    ]);
  });

  it("summarizes what the submit button is about to do", () => {
    const parsed = parse("/close\n/label bug\n/assign me");
    expect(parsed.summaries).toEqual(["close", "label bug", "assign me"]);
    expect(summarizeCommands(parsed.summaries)).toBe(
      "close, label bug and assign me",
    );
  });

  it("names the status a dynamic command moves to", () => {
    expect(parse("/in-progress").summaries).toEqual(["move to In Progress"]);
    expect(parse("/status Done").summaries).toEqual(["move to Done"]);
  });
});

describe("the / panel", () => {
  const source = commandCompletion(() => set);
  const at = (doc: string, pos = doc.length) =>
    source(new CompletionContext(EditorState.create({ doc }), pos, false));
  // A real view for exercising `apply`: hand-rolled dispatch would not catch
  // an apply written against the wrong coordinates.
  const bareView = (doc: string) =>
    new EditorView({ state: EditorState.create({ doc }) });
  /**
   * `Completion.apply` is either a function or a snippet string, and these
   * rows use the function form; this runs one and fails loudly otherwise.
   */
  const applyAt = (
    view: EditorView,
    label: string,
    doc: string,
    from: number,
    to: number,
  ) => {
    const result = at(doc);
    if (result instanceof Promise) throw new Error("a synchronous panel");
    const option = result?.options.find((o) => o.label === label);
    expect(option).toBeDefined();
    if (typeof option?.apply !== "function") {
      throw new Error(`${label} has no function apply`);
    }
    option.apply(view, option, from, to);
    return view.state.doc.toString();
  };
  const optionsAt = (doc: string) => {
    const result = at(doc);
    if (result instanceof Promise) throw new Error("a synchronous panel");
    return result?.options ?? [];
  };

  it("opens the whole command list on a line-leading slash", () => {
    expect(optionsAt("/").map((o) => o.label)).toEqual([
      "/close",
      "/reopen",
      "/status",
      "/label",
      "/unlabel",
      "/assign",
      "/unassign",
      "/hide-all",
      "/unhide-all",
      "/me",
      "/todo",
      "/in-progress",
      "/done",
      "/wont-fix",
    ]);
  });

  it("shows each command's target so the panel says where it lands", () => {
    const options = optionsAt("/");
    const row = (label: string) => options.find((o) => o.label === label);
    // Drawn as a status (T-926) rather than as the detail's text, which
    // would print the name a second time beside the pill.
    expect(
      ["/close", "/reopen", "/in-progress", "/wont-fix"].map((label) => [
        row(label)?.detail,
        statusTargetOf(row(label) as Completion)?.name,
      ]),
    ).toEqual([
      [undefined, "Done"],
      [undefined, "Todo"],
      [undefined, "In Progress"],
      [undefined, "Won't Fix"],
    ]);
    // The registry still says it in words, for anything that reads text.
    expect(set.registry.byName.get("close")?.detail).toBe("→ Done");
    // A command that does not move the card keeps its words.
    expect(row("/status")?.detail).toBe("move to a status by name");
    expect(statusTargetOf(row("/status") as Completion)).toBeUndefined();
    expect(statusTargetOf(row("/label") as Completion)).toBeUndefined();
  });

  it("draws a target only on the panel that lists commands (T-926)", () => {
    // A label spelled like a command is a label: its row is the chip's.
    const sly = buildCommandRegistry({
      statuses: STATUSES,
      labels: [{ id: 12, name: "/done", color: "#0000ff" }],
      members: MEMBERS,
      me: ME,
      surface: "comment",
      role: "writer",
    });
    const result = commandCompletion(() => sly)(
      new CompletionContext(
        EditorState.create({ doc: "/label /d" }),
        "/label /d".length,
        false,
      ),
    );
    if (result instanceof Promise) throw new Error("a synchronous panel");
    const done = result?.options.find((o) => o.label === "/done");
    expect(done).toBeDefined();
    expect(statusTargetOf(done as Completion)).toBeUndefined();
    expect(faceOptionClass(done as Completion)).toBe("cm-completion-face");
    // Narrowed to one command, the row still draws its status.
    const narrowed = optionsAt("/do").find((o) => o.label === "/done");
    expect(statusTargetOf(narrowed as Completion)?.name).toBe("Done");
  });

  it("offers arguments once the command is typed", () => {
    expect(optionsAt("/label ").map((o) => o.label)).toEqual([
      "bug",
      "area: web",
    ]);
    expect(optionsAt("/assign ").map((o) => o.label)).toEqual(["alice", "Bob"]);
    expect(optionsAt("/status ").map((o) => o.label)).toEqual([
      "Todo",
      "In Progress",
      "Done",
      "Won't Fix",
    ]);
  });

  it("draws status and label arguments as the pickers do (T-739)", () => {
    const statuses = optionsAt("/status ");
    expect(statuses.map(faceOptionClass)).toEqual(
      statuses.map(() => "cm-completion-face"),
    );
    // Equal scores sort by label: without a descending boost CodeMirror
    // shows Done before Todo, unlike every status menu.
    const boosts = statuses.map((o) => o.boost ?? 0);
    expect(boosts).toEqual([...boosts].sort((a, b) => b - a));
    expect(new Set(boosts).size).toBe(boosts.length);
    const labels = optionsAt("/label ");
    expect(labels.map(faceOptionClass)).toEqual(
      labels.map(() => "cm-completion-face"),
    );
    // A person's row is the person's, and not a face.
    const people = optionsAt("/assign ");
    expect(people.map(faceOptionClass)).toEqual(["", ""]);
    expect(people.map((o) => userOf(o)?.id)).toEqual([100, 101]);
    expect(people.map((o) => o.detail)).toEqual(["Alice A.", "Bob"]);
  });

  it("leads an optional-argument panel with a row that ends the command", () => {
    const options = optionsAt("/hide-all ");
    expect(options.map((o) => o.label)).toEqual(["↵", "force"]);
    const end = options[0];
    expect(end?.detail).toBe("end of command");
    // Equal scores are ordered by label, so without the boost `force` wins
    // and Enter reaches the escalation.
    expect(end?.boost).toBeGreaterThan(0);
  });

  it("drops that row as soon as the argument has a character", () => {
    expect(optionsAt("/hide-all f").map((o) => o.label)).toEqual(["force"]);
  });

  it("keeps it away from commands whose argument is required", () => {
    expect(optionsAt("/label ")[0]?.label).toBe("bug");
    expect(optionsAt("/status ")[0]?.label).toBe("Todo");
  });

  it("applies the end row as a newline", () => {
    const view = bareView("/hide-all ");
    expect(applyAt(view, "↵", "/hide-all ", 10, 10)).toBe("/hide-all \n");
    expect(view.state.selection.main.anchor).toBe(11);
  });

  it("completes an argument-less command together with its newline", () => {
    const view = bareView("/clo");
    expect(applyAt(view, "/close", "/clo", 0, 4)).toBe("/close\n");
    expect(view.state.selection.main.anchor).toBe(7);
  });

  it("still stops at the trailing space for a command that takes one", () => {
    const view = bareView("/lab");
    // The argument is still to come, so the line stays open.
    expect(applyAt(view, "/label", "/lab", 0, 4)).toBe("/label ");
    expect(view.state.selection.main.anchor).toBe(7);
  });

  it("replaces only the argument already typed", () => {
    const result = at("/label ar");
    if (result instanceof Promise) throw new Error("a synchronous panel");
    expect(result?.from).toBe("/label ".length);
  });

  it("stays shut where a command cannot live", () => {
    expect(at("please /close")).toBeNull();
    // A no-argument command has no second stage.
    expect(at("/close ")).toBeNull();
    expect(at("/clsoe ")).toBeNull();
  });

  it("yields nothing without a registry", () => {
    const bare = commandCompletion(() => null);
    expect(
      bare(new CompletionContext(EditorState.create({ doc: "/" }), 1, false)),
    ).toBeNull();
  });
});

describe("whole lines in the / panel (T-1000)", () => {
  const LINE_LABELS: Label[] = [
    "blocked",
    "urgent",
    "p0",
    "area:cli",
    "area:web",
    "kind:bug",
    "紧急修复",
  ].map((name, i) => ({ id: 20 + i, name, color: "#123456" }));
  const registryOn = (surface: "comment" | "new-issue") =>
    buildCommandRegistry({
      statuses: [
        status(1, "Todo", "open", 0, true),
        status(2, "Blocked", "open", 1),
        status(3, "Done", "closed", 2),
      ],
      labels: LINE_LABELS,
      members: [member(100, "alice")],
      me: ME,
      surface,
      role: "writer",
    });
  const lines = registryOn("comment");
  const optionsAt = (doc: string, commands: CommandSet = lines) => {
    const result = commandCompletion(() => commands)(
      new CompletionContext(EditorState.create({ doc }), doc.length, false),
    );
    if (result instanceof Promise) throw new Error("a synchronous panel");
    return result?.options ?? [];
  };
  const labelsAt = (doc: string, commands?: CommandSet) =>
    optionsAt(doc, commands).map((o) => o.label);
  const startingWith = (doc: string, prefix: string) =>
    labelsAt(doc).filter((label) => label.startsWith(prefix));

  it("offers the /label line a word finds, drawn as the label's chip", () => {
    const row = optionsAt("/urg").find((o) => o.label === "/label urgent");
    expect(row).toBeDefined();
    expect(faceOptionClass(row as Completion)).toBe("cm-completion-face");
  });

  it("offers it for /label alone, never for /unlabel", () => {
    expect(labelsAt("/bug")).toContain("/label kind:bug");
    expect(startingWith("/bug", "/unlabel ")).toEqual([]);
  });

  it("leaves people and statuses to be typed by command name", () => {
    expect(startingWith("/ali", "/assign ")).toEqual([]);
    expect(startingWith("/blo", "/status ")).toEqual([]);
    expect(labelsAt("/blo")).toContain("/label blocked");
  });

  it("offers the lines alone for a word no command name could start", () => {
    expect(labelsAt("/URG")).toEqual(["/label urgent"]);
    expect(labelsAt("/紧急")).toEqual(["/label 紧急修复"]);
  });

  it("needs three letters' weight, or the whole of a label's name", () => {
    expect(startingWith("/ur", "/label ")).toEqual([]);
    expect(labelsAt("/p0")).toContain("/label p0");
  });

  it("offers them on the new-issue page too", () => {
    expect(labelsAt("/urg", registryOn("new-issue"))).toContain(
      "/label urgent",
    );
  });

  it("keeps the argument's own panel to the label values", () => {
    // Unfiltered: CodeMirror narrows the values to `urg` itself.
    expect(labelsAt("/label urg")).toEqual(LINE_LABELS.map((l) => l.name));
    expect(startingWith("/label urg", "/label ")).toEqual([]);
  });

  it("writes the line and its newline over the word", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "/urg" }) });
    const row = optionsAt("/urg").find((o) => o.label === "/label urgent");
    if (typeof row?.apply !== "function") {
      throw new Error("/label urgent has no function apply");
    }
    row.apply(view, row, 0, 4);
    expect(view.state.doc.toString()).toBe("/label urgent\n");
    expect(view.state.selection.main.anchor).toBe(view.state.doc.length);
  });
});

describe("commandLinesOf (what the editor marks)", () => {
  it("reports the line numbers carrying a command", () => {
    const found = commandLinesOf(
      "prose\n/close\n```\n/close\n```",
      set.registry,
      set.providers,
    );
    expect([...found.keys()]).toEqual([1]);
  });

  it("marks a recognized line even when its argument names nothing", () => {
    const found = commandLinesOf("/label nope", set.registry, set.providers);
    expect(found.get(0)?.compiled).toBeNull();
    expect([...found.keys()]).toEqual([0]);
  });
});

describe("/me (T-575)", () => {
  const panel = commandCompletion(() => set);
  const at = (doc: string) =>
    panel(
      new CompletionContext(EditorState.create({ doc }), doc.length, false),
    );

  it("turns the whole draft into an action and sends no command", () => {
    expect(parse("/me is reviewing.")).toMatchObject({
      action: "is reviewing.",
      body: "",
      commands: [],
      invalid: [],
      summaries: [],
    });
  });

  it("keeps text that opens with a quote as it was typed", () => {
    expect(parse('/me "LGTM" from me')).toMatchObject({
      action: '"LGTM" from me',
      body: "",
      invalid: [],
    });
  });

  it("goes along with other command lines", () => {
    const parsed = parse("/me is reviewing.\n/in-progress");
    expect(parsed.action).toBe("is reviewing.");
    expect(parsed.commands).toEqual([{ type: "status", status_id: 2 }]);
    expect(parsed.summaries).toEqual(["move to In Progress"]);
    expect(parsed.invalid).toEqual([]);
  });

  it("refuses prose beside it rather than dropping or gluing it", () => {
    const parsed = parse("/me is reviewing.\nand more");
    expect(parsed.invalid).toEqual([
      {
        line: "/me is reviewing.",
        reason: "/me is the whole message — post the rest as a comment",
      },
    ]);
  });

  it("takes one /me per message", () => {
    const parsed = parse("/me waves\n/me bows");
    expect(parsed.action).toBe("waves");
    expect(parsed.invalid).toEqual([
      { line: "/me bows", reason: "/me: one per message" },
    ]);
  });

  it("says why an over-long line is refused", () => {
    const parsed = parse(`/me ${"x".repeat(501)}`);
    expect(parsed.action).toBeNull();
    expect(parsed.invalid[0]?.reason).toBe(
      "/me: an action is at most 500 characters (this one is 501)",
    );
  });

  it("is prose without text, mid-sentence, or inside a fence", () => {
    for (const draft of ["/me", "I said /me waves", "```\n/me waves\n```"]) {
      expect(parse(draft).action).toBeNull();
    }
  });

  it("is in the panel and offers nothing for its free text", () => {
    const result = at("/");
    if (result instanceof Promise) throw new Error("a synchronous panel");
    expect(result?.options.map((o) => o.label)).toContain("/me");
    expect(at("/me ")).toBeNull();
  });
});

describe("the lines a new-issue sidebar pick replaces (T-865)", () => {
  const page = buildCommandRegistry({
    statuses: STATUSES,
    labels: LABELS,
    members: MEMBERS,
    me: ME,
    surface: "new-issue",
    role: "writer",
  });
  const DRAFT = [
    "/status Done", // 0
    "/close", // 1
    "/in-progress", // 2
    "/label bug", // 3
    "/unlabel bug", // 4
    "/label area: web", // 5
    "/assign me", // 6
    "/unassign Bob", // 7
    "/label nothing-here", // 8: names no label, so it is prose
    "/status Nowhere", // 9: the same
    "prose /label bug", // 10
  ].join("\n");

  it("finds every line that moves the status, whichever command it is", () => {
    expect(commandLinesSetting(DRAFT, page, { field: "status" })).toEqual([
      0, 1, 2,
    ]);
  });

  it("finds a label's /label and /unlabel lines and no other label's", () => {
    expect(
      commandLinesSetting(DRAFT, page, { field: "label", id: 10 }),
    ).toEqual([3, 4]);
    expect(
      commandLinesSetting(DRAFT, page, { field: "label", id: 11 }),
    ).toEqual([5]);
  });

  it("counts /assign me as the reader", () => {
    expect(
      commandLinesSetting(DRAFT, page, { field: "assignee", id: 100 }),
    ).toEqual([6]);
    expect(
      commandLinesSetting(DRAFT, page, { field: "assignee", id: 101 }),
    ).toEqual([7]);
  });

  const cut = (text: string, lines: number[]) =>
    withoutRanges(text, lineDeletions(text, lines));

  it("takes a middle line out with the break after it", () => {
    expect(lineDeletions("a\n/x\nb", [1])).toEqual([{ from: 2, to: 5 }]);
    expect(cut("a\n/x\nb", [1])).toBe("a\nb");
  });

  it("takes adjacent lines out as one range", () => {
    expect(lineDeletions("a\n/x\n/y\nb", [2, 1])).toEqual([{ from: 2, to: 8 }]);
    expect(cut("a\n/x\n/y\nb", [1, 2])).toBe("a\nb");
  });

  it("takes the break before a run that ends the text", () => {
    expect(lineDeletions("a\n/x", [1])).toEqual([{ from: 1, to: 4 }]);
    expect(cut("a\n/x", [1])).toBe("a");
    expect(cut("a\n/x\n", [1])).toBe("a\n");
  });

  it("empties a text that was only the lines taken", () => {
    expect(lineDeletions("/x", [0])).toEqual([{ from: 0, to: 2 }]);
    expect(cut("/x\n/y", [0, 1])).toBe("");
  });

  it("gives separate lines separate ranges that do not overlap", () => {
    const ranges = lineDeletions("/x\na\n/y", [0, 2]);
    expect(ranges).toEqual([
      { from: 0, to: 3 },
      { from: 4, to: 7 },
    ]);
    expect(cut("/x\na\n/y", [0, 2])).toBe("a");
    // Valid as one CodeMirror transaction, which refuses overlapping ranges.
    const state = EditorState.create({ doc: "/x\na\n/y" });
    expect(state.update({ changes: ranges }).state.doc.toString()).toBe("a");
  });
});

describe("newIssueSubmitLabel (T-880)", () => {
  it("says it is creating while the submission is in flight, even over a broken command", () => {
    expect(newIssueSubmitLabel({ submitting: true, broken: 1 })).toBe(
      "Creating…",
    );
  });

  it("asks for the broken commands to be fixed", () => {
    expect(newIssueSubmitLabel({ submitting: false, broken: 1 })).toBe(
      "Fix the command",
    );
    expect(newIssueSubmitLabel({ submitting: false, broken: 2 })).toBe(
      "Fix 2 commands",
    );
  });

  it("says Create issue otherwise", () => {
    expect(newIssueSubmitLabel({ submitting: false, broken: 0 })).toBe(
      "Create issue",
    );
  });
});

const SPEC: SpecCommandState = {
  version: 3,
  withdrawn: false,
  pushedByMe: false,
  approvedThisRound: false,
  staged: 0,
};
const onSpec = (over: Partial<SpecCommandState> | null = {}) =>
  buildCommandRegistry({
    statuses: STATUSES,
    labels: LABELS,
    members: MEMBERS,
    me: ME,
    surface: "comment",
    role: "writer",
    spec: over === null ? null : { ...SPEC, ...over },
  });

describe("/approve and /request-changes (T-1002)", () => {
  const panel = (commands: CommandSet) => {
    const result = commandCompletion(() => commands)(
      new CompletionContext(EditorState.create({ doc: "/" }), 1, false),
    );
    if (result instanceof Promise) throw new Error("a synchronous panel");
    return result?.options ?? [];
  };

  it("names the version in the panel and in the line above the button", () => {
    const rows = panel(onSpec());
    const row = (label: string) => rows.find((o) => o.label === label);
    expect(row("/approve")?.detail).toBe("approve spec v3");
    expect(row("/request-changes")?.detail).toBe("request changes on spec v3");
    expect(parse("/approve", onSpec()).summaries).toEqual(["approve spec v3"]);
    expect(parse("/request-changes", onSpec()).summaries).toEqual([
      "request changes on spec v3",
    ]);
  });

  it("leaves both out of the panel on a card with no spec, and still reads them", () => {
    const labels = panel(onSpec(null)).map((o) => o.label);
    expect(labels).not.toContain("/approve");
    expect(labels).not.toContain("/request-changes");
    expect(parse("/approve", onSpec(null)).invalid).toEqual([
      { line: "/approve", reason: "/approve: this card has no spec" },
    ]);
  });

  it("compiles to a verdict on the current version, the text as its summary", () => {
    expect(parse("/approve", onSpec()).commands).toEqual([
      { type: "spec_review", verdict: "approve", version: 3 },
    ]);
    const parsed = parse(
      "Looks fine.\n/request-changes   split the plan in two  ",
      onSpec(),
    );
    expect(parsed.commands).toEqual([
      {
        type: "spec_review",
        verdict: "request_changes",
        version: 3,
        body: "split the plan in two",
      },
    ]);
    // The rest of the message is a comment of its own, not the summary.
    expect(parsed.body).toBe("Looks fine.");
  });

  it("keeps the text as typed, quotes and all", () => {
    expect(parse('/request-changes "split" it', onSpec()).commands).toEqual([
      {
        type: "spec_review",
        verdict: "request_changes",
        version: 3,
        body: '"split" it',
      },
    ]);
  });

  it("says why a verdict would be refused, in the order the server asks", () => {
    const reason = (over: Partial<SpecCommandState>, line = "/approve") =>
      parse(line, onSpec(over)).invalid[0]?.reason;
    expect(reason({ pushedByMe: true, withdrawn: true })).toBe(
      "/approve: v3 was pushed by you",
    );
    expect(reason({ withdrawn: true, approvedThisRound: true })).toBe(
      "/approve: v3 is withdrawn",
    );
    expect(reason({ approvedThisRound: true, staged: 1 })).toBe(
      "/approve: you already approved v3",
    );
    // Asking for changes after approving is a new round, not a repeat.
    expect(reason({ approvedThisRound: true }, "/request-changes")).toBe(
      undefined,
    );
    expect(reason({ staged: 1 })).toBe(
      "/approve: 1 spec comment is staged but not submitted",
    );
    expect(reason({ staged: 2 }, "/request-changes x")).toBe(
      "/request-changes: 2 spec comments are staged but not submitted",
    );
    expect(parse("/approve", onSpec({ staged: 2 })).commands).toEqual([]);
  });

  it("takes one review per message", () => {
    const parsed = parse("/approve\n/request-changes no", onSpec());
    expect(parsed.commands).toHaveLength(1);
    expect(parsed.invalid).toEqual([
      {
        line: "/request-changes no",
        reason: "/request-changes: one spec review per message",
      },
    ]);
  });

  it("keeps the names when a status is called Approve", () => {
    const commands = buildCommandRegistry({
      statuses: [...STATUSES, status(5, "Approve", "open", 4)],
      labels: LABELS,
      members: MEMBERS,
      me: ME,
      surface: "comment",
      role: "writer",
      spec: SPEC,
    });
    expect(parse("/approve", commands).commands).toEqual([
      { type: "spec_review", verdict: "approve", version: 3 },
    ]);
    expect(parse("/status Approve", commands).commands).toEqual([
      { type: "status", status_id: 5 },
    ]);
  });

  it("is prose on the new-issue page", () => {
    const page = buildCommandRegistry({
      statuses: STATUSES,
      labels: LABELS,
      members: MEMBERS,
      me: ME,
      surface: "new-issue",
      role: "writer",
      spec: SPEC,
    });
    expect(page.registry.byName.has("approve")).toBe(false);
    expect(page.registry.byName.has("request-changes")).toBe(false);
    expect(parse("/approve", page).body).toBe("/approve");
  });
});

describe("unknownCommandLines (T-1002)", () => {
  it("names a line written as a command that nothing here reads", () => {
    expect(
      unknownCommandLines("Fine.\n/next\n/close\n/etc/hosts\n/todo now", set),
    ).toEqual([
      { line: "/next", reason: "/next: no such command here" },
      { line: "/todo now", reason: "/todo: wrong arguments" },
    ]);
  });

  it("leaves code blocks and recognized lines alone", () => {
    expect(
      unknownCommandLines("```\n/next\n```\n/label nothing\n/close", set),
    ).toEqual([]);
    expect(unknownCommandLines("~~~\n/next\n~~~\n/next", set)).toEqual([
      { line: "/next", reason: "/next: no such command here" },
    ]);
  });
});

describe("what a broken line says (T-1013)", () => {
  it("opens with the command, and names it only there", () => {
    const parsed: [string, CommandSet?][] = [
      ["/label \"Won't"],
      ["/status Dnoe"],
      ["/hide-all quietly"],
      ["/label bgu"],
      ["/assign @alcie"],
      ["/me waves\n/me bows"],
      ["/me is reviewing.\nand more"],
      [`/me ${"x".repeat(501)}`],
      ["/approve", onSpec(null)],
      ["/request-changes", onSpec(null)],
      ["/approve", onSpec({ pushedByMe: true })],
      ["/approve", onSpec({ withdrawn: true })],
      ["/approve", onSpec({ approvedThisRound: true })],
      ["/approve", onSpec({ staged: 1 })],
      ["/request-changes x", onSpec({ staged: 2 })],
      ["/approve\n/request-changes no", onSpec()],
    ];
    const broken = [
      ...parsed.map(([draft, commands]) => {
        const { invalid } = parse(draft, commands);
        // Exactly one refusal each: a case that stopped being refused would
        // otherwise pass below with nothing left to check.
        expect(invalid, draft).toHaveLength(1);
        return invalid[0];
      }),
      ...unknownCommandLines("/next\n/close please", set),
    ];
    expect(broken).toHaveLength(parsed.length + 2);

    const misread = broken.filter((entry) => {
      const name = /^\/[a-z0-9-]+/.exec(entry?.line ?? "")?.[0];
      if (entry === undefined || name === undefined) return true;
      const named = entry.reason.match(new RegExp(`${name}(?![a-z0-9-])`, "g"));
      return (
        !new RegExp(`^${name}[: ]`).test(entry.reason) || named?.length !== 1
      );
    });
    expect(misread).toEqual([]);
  });
});

describe("commands the reader's role does not run (T-1092)", () => {
  const as = (role: MemberRole | null, surface: CommandSurface = "comment") =>
    buildCommandRegistry({
      statuses: STATUSES,
      labels: LABELS,
      members: MEMBERS,
      me: ME,
      surface,
      role,
      spec: SPEC,
    });
  const reporter = as("reporter");
  const writer = as("writer");
  const refusal = (line: string) => {
    const name = /^\/[a-z-]+/.exec(line)?.[0];
    return {
      line,
      reason: `${name}: you can't run this command in this project`,
    };
  };
  const panel = (doc: string, commands: CommandSet) => {
    const result = commandCompletion(() => commands)(
      new CompletionContext(EditorState.create({ doc }), doc.length, false),
    );
    if (result instanceof Promise) throw new Error("a synchronous panel");
    return (result?.options ?? []).map((o) => o.label);
  };

  /** What the server asks of a command, beside the page's own gate. */
  const ALSO: Record<string, CapabilityId> = {
    "hide-all": "comment.hide",
    "unhide-all": "comment.hide",
    approve: "spec.review",
    "request-changes": "spec.review",
  };
  const GATE = {
    comment: "comment.commands",
    "new-issue": "issue.triage",
  } as const satisfies Record<CommandSurface, CapabilityId>;

  it.each(
    (["comment", "new-issue"] as const).flatMap((surface) =>
      [...MEMBER_ROLES, null].map((role) => ({ surface, role })),
    ),
  )("refuses $role what the catalog does on $surface", ({ surface, role }) => {
    const commands = as(role, surface);
    const names = commands.registry.commands.map((c) => c.name);
    // The same commands for every role: a refused one is still read.
    expect(names).toEqual(
      as("admin", surface).registry.commands.map((c) => c.name),
    );
    expect([...commands.refused].sort()).toEqual(
      names
        .filter((name) => name !== "me")
        .filter((name) => {
          const also = ALSO[name];
          return !(
            can(role, GATE[surface]) &&
            (also === undefined || can(role, also))
          );
        })
        .sort(),
    );
  });

  it.each([
    "/close",
    "/reopen",
    "/in-progress",
    "/status Done",
    "/status nowhere",
    '/status "Done',
    "/label bug",
    '/label "an open quote',
    "/unlabel nothing like it",
    "/assign nobody",
    "/hide-all",
    "/hide-all everything",
    "/unhide-all",
    "/approve",
    "/request-changes the names",
  ])("says why %s is not run, and runs nothing", (line) => {
    const draft = parse(`words\n${line}`, reporter);
    expect(draft.invalid).toEqual([refusal(line)]);
    expect(draft.commands).toEqual([]);
    expect(draft.summaries).toEqual([]);
    expect(draft.body).toBe("words");
  });

  it.each([
    "/me is looking",
    "/clsoe",
    "Please /close this",
    "/close the door",
    "/label",
    "`/close`",
    "```\n/close\n```",
  ])("reads %j as it does for a writer", (text) => {
    expect(parse(text, reporter)).toEqual(parse(text, writer));
    expect(parse(text, reporter).invalid).toEqual([]);
  });

  it("offers only /me in the panel, and no label's whole line", () => {
    expect(panel("/", reporter)).toEqual(["/me"]);
    expect(panel("/bug", reporter)).toEqual(["/me"]);
    expect(panel("/bug", writer)).toContain("/label bug");
  });

  it("offers no values for the argument of one it refuses", () => {
    for (const line of ["/status ", "/label ", "/assign ", "/hide-all "]) {
      expect(panel(line, writer)).not.toEqual([]);
      expect(panel(line, reporter)).toEqual([]);
    }
  });

  it("knows a text that carries one", () => {
    expect(carriesRefused("Thanks!\n/close", reporter)).toBe(true);
    expect(carriesRefused("Thanks!\n/close", writer)).toBe(false);
    expect(carriesRefused("Thanks!\n/me waves", reporter)).toBe(false);
    expect(carriesRefused("```\n/close\n```", reporter)).toBe(false);
    // Not a command here for anyone, so nothing about the reader.
    expect(carriesRefused("/next", reporter)).toBe(false);
  });
});

describe("macroProblem (T-1188)", () => {
  it.each([
    ["words", "On it."],
    ["commands and words", "On it.\n\n/approve\n/in-progress"],
    ["an action", "/me is on it."],
  ])("lets %s through", (_, body) => {
    expect(macroProblem(body, onSpec())).toBeNull();
  });

  it.each([
    ["the card", "/approve", "/approve: this card has no spec"],
    ["the project", "Go on.\n/next", "/next: no such command here"],
  ])("says what %s refuses it for", (_, body, reason) => {
    expect(macroProblem(body, set)).toBe(reason);
  });
});
