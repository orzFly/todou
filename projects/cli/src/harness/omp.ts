import { access, readFile } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import type { AgentContext } from "@todou/shared";
import type { Env } from "../config.ts";
import { findInJsonlTail } from "./jsonl-tail.ts";
import {
  isSessionId,
  type OmpState,
  publishedStateAttempt,
  readOmpStateAt,
} from "./omp-state.ts";
import { type Ancestor, hostIndex } from "./process-tree.ts";
import { contains, currentSessionFile, flagValue } from "./session-log.ts";
import type {
  Harness,
  HarnessContext,
  HostProcess,
  LiveSession,
} from "./types.ts";

/**
 * omp, "Oh My Pi" (can1357/oh-my-pi), a fork of pi that kept pi's session
 * format and its `PI_*` variables while renaming everything user-facing.
 *
 * `OMPCODE=1` is the marker, set on the environment omp builds for its bash
 * tool. **omp sets `CLAUDECODE=1` there too**, deliberately, so that tools
 * keyed on Claude Code behave inside it — which means every omp shell also
 * satisfies the claude-code predicate, and the two are told apart by the
 * process tree and by this harness's place in the registry (see HARNESSES).
 * There is no `PI_CODING_AGENT` and no session or model variable: both are
 * recovered from the session log omp appends to as the turn runs — unless
 * the todou extension is installed, in which case omp publishes the session
 * itself and the scan becomes the fallback.
 *
 * Check 7 of `scripts/smoke-omp-integration.sh` asserts the layering below
 * against a real omp, and it is the only thing that does. The cases in
 * `test/harness/omp.test.ts` write the record and the breadcrumb themselves,
 * so they can say how each is read and never whether omp still publishes it,
 * in that shape and at that moment. Run the smoke when the order or the
 * guards here change — it is not in `pnpm test`, and adding the breadcrumb
 * layer below is what last falsified what check 7 asserted, unnoticed until
 * the script had been failing for a while (T-318, T-399).
 */
export const omp = {
  id: "omp",
  matches: (env) => env.OMPCODE === "1",
  async context(ctx) {
    const { env, home, cwd, host } = ctx;
    const context: AgentContext = { agent: "omp" };
    // omp's own answer beats every heuristic below it, and costs one small
    // read where the scan costs a directory listing and a header read per
    // candidate. Anything wrong with the record falls through to the scan,
    // which is what an omp without the extension does anyway.
    //
    // Asked by ancestor pid before the environment, because the variable only
    // reaches omp's own bash tool: everything else omp spawns — the `!` shell,
    // both eval runtimes — gets a curated environment without it. That gap was
    // invisible for as long as the descriptor below could cover it, and omp
    // creates the log lazily at the first turn, so early in a session neither
    // could answer and a live session reported none at all (T-312).
    const state = (await ompStateAttempt(ctx)).state;
    if (state) {
      context.session_id = state.sessionId;
      // The extension deliberately publishes no model: it changes every turn,
      // and the session log's tail already answers exactly — for the session
      // we now know for certain rather than the one recency guessed at.
      const live =
        state.sessionFile === undefined
          ? undefined
          : await findInJsonlTail(state.sessionFile, modelFromLine);
      if (live) context.model = live;
      return context;
    }
    const here = resolve(cwd);
    const hostProcess = await host();
    const hostCwd = hostProcess?.cwd ? resolve(hostProcess.cwd) : undefined;
    const file = await currentSessionFile({
      dirs: sessionDirs(env, home, here, hostProcess),
      cwd: here,
      hostCwd,
      explicit: resumedFile(hostProcess),
      // Measured on omp 18.1.15: it keeps the live log open for append, one
      // write descriptor for as long as the session lasts, on the process the
      // bash tool's shell hangs off — not on the worker beside it. That makes
      // the descriptor table an answer where recency could only guess, which
      // is what two omp instances in one project defeat (T-308's smoke test
      // caught the scan swapping them).
      openLogs: hostProcess?.openLogs,
    });
    if (file) {
      context.session_id = file.id;
      const model = await findInJsonlTail(file.path, modelFromLine);
      if (model) context.model = model;
      return context;
    }
    // Third, and only where the two above had nothing: the breadcrumb omp
    // drops against its terminal the moment a session is created, which is
    // the only record of that session until the log exists.
    const breadcrumb = await terminalBreadcrumb({
      dirs: terminalSessionRoots(env, home),
      stdin: hostProcess?.stdin,
      cwd: here,
      hostCwd,
    });
    // The id alone. The log it names does not exist — that is half of why the
    // breadcrumb was believed at all — so there is nothing to read a model out
    // of, which is the answer a freshly opened session already gets today.
    if (breadcrumb) context.session_id = breadcrumb;
    return context;
  },
  async liveSessionId(ctx): Promise<LiveSession> {
    const attempt = await ompStateAttempt(ctx);
    if (attempt.state) return { id: attempt.state.sessionId };
    return attempt.unreadable ? { unreadable: attempt.unreadable } : {};
  },
} satisfies Harness;

/**
 * One of omp's own helper processes rather than a session host: omp re-enters
 * its CLI with a hidden worker-mode argument for eval (v18.2.5) and for the
 * daemon broker its named bash services hang off (v18.12.6, renamed in v19,
 * see OMP_BROKERS). Their environments are curated and carry neither
 * `OMPCODE` nor `CLAUDECODE`, while the service beneath the broker gets both
 * back — so a broker read as an ordinary unmarked ancestor looks like the
 * process that introduced Claude Code's marker, nearer than omp itself
 * (T-564).
 */
export function isOmpWorker(ancestor: Ancestor): boolean {
  return workerMode(ancestor)?.startsWith("__omp_worker_") ?? false;
}

function workerMode(ancestor: Ancestor): string | undefined {
  return basename(ancestor.argv[0] ?? "") === "omp"
    ? ancestor.argv[1]
    : ancestor.argv[2];
}

/**
 * The broker's worker mode, one per omp generation: a build knows only its
 * own, and both are still installed. `__omp_worker_daemon_broker` through
 * v18.22.0 (measured on v18.8.9, v18.12.6 and v18.22.0); `__omp_worker_daemon`
 * from v19 on (measured on v19.0.1 and v19.1.1), where missing it put the
 * second session's service watch on the first session's channel (T-944).
 */
const OMP_BROKERS: ReadonlySet<string> = new Set([
  "__omp_worker_daemon_broker",
  "__omp_worker_daemon",
]);

/**
 * Whether the chain reaches omp's daemon broker before it reaches `host`, or
 * anywhere at all when there is no host: once the session that started the
 * broker exits, the chain ends at the broker (T-946).
 *
 * One broker serves the sessions open in one directory — on v19, in any
 * directory (T-947) — and it is the child of whichever session started it:
 * below it, the process tree names that session whoever asked for this
 * service (T-566). The other workers stay out of this — an eval runtime is
 * its own session's child, and its curated environment carries nothing to
 * attribute it by instead.
 */
export function behindOmpBroker(
  chain: readonly Ancestor[],
  host: Ancestor | undefined,
): boolean {
  const end = host === undefined ? -1 : chain.indexOf(host);
  return chain
    .slice(0, end < 0 ? chain.length : end)
    .some((ancestor) => OMP_BROKERS.has(workerMode(ancestor) ?? ""));
}

/**
 * An inner omp can inherit OMPCODE from its parent. Its executable still
 * identifies the nearest host, including when it loaded no extension.
 */
export function ompHostAncestor(
  chain: readonly Ancestor[],
): Ancestor | undefined {
  const boundary = hostIndex((env) => env.OMPCODE === "1", chain, isOmpWorker);
  for (const ancestor of chain) {
    if (isOmpWorker(ancestor)) continue;
    const executable = basename(ancestor.argv[0] ?? "");
    if (executable === "omp") return ancestor;
    if (executable !== "node" && executable !== "bun") continue;
    const script = ancestor.argv[1] ?? "";
    if (
      basename(script) === "omp" ||
      /(?:^|[/\\])(?:omp[/\\]cli\.[cm]?js|coding-agent[/\\](?:src[/\\]cli\.ts|dist[/\\](?:bundle[/\\])?cli\.[cm]?js))$/.test(
        script,
      )
    ) {
      return ancestor;
    }
  }
  if (!chain.some((ancestor) => ancestor.env.OMPCODE === "1")) {
    return undefined;
  }
  return boundary === undefined ? undefined : chain[boundary];
}

/** Shared namespace records belong to their publisher, not every descendant. */
export async function ompStateAttempt({
  env,
  host,
  ancestorPids,
  brokered,
}: Pick<
  HarnessContext,
  "env" | "host" | "ancestorPids" | "brokered"
>): Promise<{
  state?: OmpState;
  unreadable?: string;
  /** Believed on the environment's word; no ancestor published it. */
  brokered?: true;
}> {
  if (await brokered()) {
    const attempt = await brokeredStateAttempt(env);
    if (attempt) return attempt;
  }
  const hostProcess = await host();
  const pids = async () => {
    const chain = await ancestorPids();
    if (!hostProcess) return chain;
    const boundary = chain.indexOf(hostProcess.pid);
    // Nested omp may inherit the marker; its nearer publisher still wins.
    return boundary < 0 ? [hostProcess.pid] : chain.slice(0, boundary + 1);
  };
  const attempt = await publishedStateAttempt(env, pids);
  if (
    attempt.state &&
    (attempt.state.agent === undefined || attempt.state.agent === "omp")
  ) {
    return attempt;
  }
  if (attempt.state) return {};
  const path = env.TODOU_OMP_STATE;
  if (path) {
    const owners = await pids();
    if (
      owners.length === 0 ||
      owners.some((pid) => basename(path) === `${pid}.json`)
    ) {
      const state = await readOmpStateAt(path);
      if (!state) return { unreadable: path };
      // Records predating the agent field were all written by omp.
      if (state.agent === undefined || state.agent === "omp") return { state };
    }
  }
  return attempt.unreadable ? { unreadable: attempt.unreadable } : {};
}

/**
 * The record of the session that asked omp's broker for this service, read
 * from the environment the broker started it with — the asking session's
 * own, where the process tree can only name the broker's parent.
 *
 * The environment is believed here and nowhere else because here it is
 * fresh: the broker builds it per service from the asking session, while
 * anywhere else it may be a copy that a long-lived descendant carried away
 * from a session it no longer belongs to. Even so, an omp without the
 * extension passes on an outer omp's `TODOU_OMP_STATE` untouched, so the
 * record must also name the session `PI_SESSION_ID` does — which omp writes
 * into each bash command's environment as the command starts.
 *
 * Undefined defers to the process tree: an omp older than `PI_SESSION_ID`
 * (18.12.4) leaves nothing to check the variable against.
 */
async function brokeredStateAttempt(
  env: Env,
): Promise<
  { state?: OmpState; unreadable?: string; brokered?: true } | undefined
> {
  const sessionId = env.PI_SESSION_ID;
  if (!sessionId) return undefined;
  const path = env.TODOU_OMP_STATE;
  // The asking session published nothing. The broker's parent may have, and
  // its channel is not this session's.
  if (!path) return {};
  const state = await readOmpStateAt(path);
  if (!state) return { unreadable: path };
  if (state.agent !== undefined && state.agent !== "omp") return {};
  // Another session's record, or this one's after a `/new`: not who asked.
  if (state.sessionId !== sessionId) return {};
  return { state, brokered: true };
}

/**
 * The session file `--resume` was handed, when it was handed one at all: the
 * same flag also takes a bare session-id prefix and opens a picker, and only
 * a path can be read as a file. `--session` is an alias of it, kept from pi.
 */
function resumedFile(host: HostProcess | undefined): string | undefined {
  if (!host) return undefined;
  for (const flag of ["--resume", "-r", "--session"]) {
    const value = flagValue(host.argv, flag);
    if (value?.endsWith(".jsonl")) return value;
  }
  return undefined;
}

/**
 * Where omp could be keeping this project's sessions. The per-project
 * directory name encodes omp's own cwd, and a tool may well run us from a
 * subdirectory of it, so every ancestor is a candidate.
 */
function sessionDirs(
  env: Env,
  home: string,
  cwd: string,
  host: HostProcess | undefined,
): string[] {
  // The flag beats the variable: it is the more specific, per-invocation
  // choice, and being a command-line argument it is invisible from the
  // environment — which is what cost pi its session under this mode (T-108).
  //
  // `||`, not `??`: omp reads its own variables for truthiness, so a
  // bound-but-empty value means "unset" to omp and must mean the same here
  // (T-120). The same holds for every variable read below.
  const flat =
    (host && flagValue(host.argv, "--session-dir")) ||
    env.PI_CODING_AGENT_SESSION_DIR;
  // A flat session directory overrides the per-project layout entirely,
  // pointing every project at one directory rather than a subdirectory of it.
  if (flat) return [flat];

  const dirs: string[] = [];
  // omp's own cwd is what the directory name encodes, so the host answers
  // directly what walking our ancestors can only guess at. Both are kept:
  // /proc resolves symlinks while omp records the logical path it was given,
  // and the two can disagree.
  const roots: string[] = host?.cwd ? [resolve(host.cwd)] : [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    roots.push(dir);
    if (dirname(dir) === dir) break;
  }
  for (const sessions of sessionRoots(env, home)) {
    for (const root of roots) {
      const dir = join(sessions, sessionDirName(root, home, tmpDir(env)));
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  }
  return dirs;
}

/**
 * Where omp keeps this user's agent directory — the one holding `sessions/`
 * and `extensions/`, which is what `todou integration install omp` writes
 * into (T-308).
 *
 * Four things can move it, and getting any of them wrong is an integration
 * that installs successfully into a directory omp never reads. It is resolved
 * once, here, rather than in both the detector and the installer: two copies
 * would drift, and drift shows up as "installed, and nothing happened".
 */
export function ompAgentDir(
  env: Env,
  home: string,
): { dir: string; configRoot: string; profile?: string; relocated: boolean } {
  const configRoot = join(home, env.PI_CONFIG_DIR || ".omp");
  const profile = ompProfile(env);
  // A profile *discards* `PI_CODING_AGENT_DIR` rather than losing to it: omp
  // drops the override twice over, once where it reads the variable and again
  // inside the object that resolves the directory, so an override set beside a
  // profile reaches nothing. Measured on omp 18.1.15 — with both set, the
  // session lands under the profile's directory and the override's is never
  // created.
  //
  // Inside omp the two orders agree, because omp overwrites
  // `PI_CODING_AGENT_DIR` with whatever the profile resolved to before its
  // tools inherit the environment. They part company in the ordinary shell
  // where `todou integration install omp` runs, and getting it backwards there
  // is precisely the "installs into a directory omp never reads" this
  // function's contract warns about.
  const dir = profile
    ? join(configRoot, "profiles", profile, "agent")
    : env.PI_CODING_AGENT_DIR || join(configRoot, "agent");
  return {
    dir,
    configRoot,
    ...(profile ? { profile } : {}),
    // Only an override with no profile to overrule it moves the directory off
    // omp's own layout, which is the condition omp itself puts on the XDG
    // split below.
    relocated: !profile && !!env.PI_CODING_AGENT_DIR,
  };
}

/**
 * The active profile, or nothing.
 *
 * `??`, not the `||` every other variable in this file is read with: omp
 * chooses between these two with an explicit undefined check, so a
 * bound-but-empty `OMP_PROFILE` shadows `PI_PROFILE` instead of falling
 * through to it — and then fails omp's own profile-name validation, leaving no
 * profile at all. Measured: `OMP_PROFILE= PI_PROFILE=x` files the session under
 * the default agent directory, and omp deletes both variables from the
 * environment its tools inherit.
 */
function ompProfile(env: Env): string | undefined {
  const named = env.OMP_PROFILE ?? env.PI_PROFILE;
  return named ? named : undefined;
}

/**
 * The directories omp may be keeping one kind of per-user data in, in the order
 * it prefers them. Both are offered rather than resolved, because choosing
 * between them is an existence check on omp's side and a directory listing
 * that finds nothing on ours — the same answer for one syscall instead of two.
 *
 * Parameterised over the XDG variable and the directory name together, because
 * omp files its two kinds under different XDG categories and everything else
 * about resolving them is identical. Two copies of the profile and relocation
 * rules would eventually disagree, and a disagreement here reads as one of the
 * two kinds simply not being there.
 */
function agentDataRoots(
  env: Env,
  home: string,
  xdgHome: string | undefined,
  name: string,
): string[] {
  const { dir, profile, relocated } = ompAgentDir(env, home);
  const roots: string[] = [];
  // The XDG split applies only while the agent directory sits where omp put
  // it: an explicitly relocated one takes its data with it.
  if (!relocated && xdgHome) {
    const xdg = join(xdgHome, "omp");
    roots.push(join(profile ? join(xdg, "profiles", profile) : xdg, name));
  }
  roots.push(join(dir, name));
  return roots;
}

/** omp counts a session log as data. */
function sessionRoots(env: Env, home: string): string[] {
  return agentDataRoots(env, home, env.XDG_DATA_HOME, "sessions");
}

/** And the terminal breadcrumbs as state, which is a different variable. */
function terminalSessionRoots(env: Env, home: string): string[] {
  return agentDataRoots(env, home, env.XDG_STATE_HOME, "terminal-sessions");
}

/**
 * The session omp filed against the terminal it is attached to.
 *
 * omp writes three lines per terminal the moment a session exists — its cwd,
 * the session file's absolute path, and `fresh` while that file has yet to be
 * created — and uses them itself for `--continue`. It is the only thing that
 * knows the session between creation and the first line of log, which is the
 * whole state a just-opened omp is in and exactly where somebody types `todou`
 * in the `!` shell.
 *
 * It is asked last because it locates by *terminal* and a terminal is not a
 * process: with one omp running inside another's shell on one tty, the
 * breadcrumb names the inner session while the host resolved above is the
 * outer one. The descriptor probe cannot make that mistake, so it goes first;
 * by the time this is reached the three conditions below have narrowed what is
 * left to the window where nothing else has an answer at all.
 *
 * All three, or nothing — there is no guessing to degrade to, and the result
 * of not answering is what this file did yesterday:
 *
 *  - **`fresh`**, which omp rewrites once the log lands. Its absence beside a
 *    path that does not exist means a session deleted or moved away.
 *  - **The session file must not exist.** The previous omp on this pts left a
 *    breadcrumb naming a file that does — it ran turns — and pts numbers are
 *    reused hard by pane-splitting multiplexers. This is what rules it out.
 *  - **The cwd must contain ours or the host's**, the same test the scan makes
 *    and for the same reason: one flat session directory holds every project.
 */
async function terminalBreadcrumb(opts: {
  dirs: readonly string[];
  stdin: string | undefined;
  cwd: string;
  hostCwd?: string;
}): Promise<string | undefined> {
  const terminal = terminalId(opts.stdin);
  if (terminal === undefined) return undefined;
  for (const dir of opts.dirs) {
    let lines: string[];
    try {
      lines = (await readFile(join(dir, terminal), "utf8")).split("\n");
    } catch {
      continue; // No breadcrumb for this terminal under this root.
    }
    const cwd = lines[0]?.trim();
    const file = lines[1]?.trim();
    if (!cwd || !file) continue;
    if (lines[2]?.trim() !== "fresh") continue;
    if (await exists(file)) continue;
    if (
      !contains(cwd, opts.cwd) &&
      !(opts.hostCwd !== undefined && contains(cwd, opts.hostCwd))
    ) {
      continue;
    }
    const id = sessionIdFromLogName(file);
    if (id !== undefined) return id;
  }
  return undefined;
}

/** Whether anything is at `path`, following a symlink to its target. */
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * omp's name for the terminal it is on, from the host's own stdin: `/dev/`
 * dropped and the rest flattened, so `/dev/pts/9` files under `pts-9`.
 *
 * Only that form is accepted. Where omp's stdin is not a tty it names the
 * terminal from `ZELLIJ_PANE_ID`, `TMUX_PANE` and their like instead —
 * variables that need not have reached us and need not still hold the same
 * value if they did. And the directory is never listed to find out what is in
 * it: it holds every terminal this user has ever had, under names that pid
 * reuse and tty reuse both collide on.
 */
function terminalId(stdin: string | undefined): string | undefined {
  if (stdin === undefined || !stdin.startsWith("/dev/")) return undefined;
  const name = stdin.slice("/dev/".length).replaceAll("/", "-");
  return name === "" ? undefined : name;
}

/**
 * The session id out of `<timestamp>_<session id>.jsonl`, which is where it is
 * written down while the file itself does not exist. `--resume` is handed a
 * path and opens it as given, under any name at all, so a name this cannot
 * read is a breadcrumb to walk away from rather than something to improvise on.
 */
function sessionIdFromLogName(file: string): string | undefined {
  const name = basename(file, ".jsonl");
  if (name === basename(file)) return undefined;
  const cut = name.lastIndexOf("_");
  if (cut < 0) return undefined;
  const id = name.slice(cut + 1);
  return id !== "" && isSessionId(id) ? id : undefined;
}

/**
 * omp's own encoding of a cwd into one directory name: relative to the home
 * directory or to the temporary directory when it sits under either, and pi's
 * absolute form otherwise. The result is ambiguous by construction — `~/tmp`
 * and `/tmp` both encode to `-tmp` — which costs nothing here, because the
 * session's own header decides whether a candidate is ours.
 */
function sessionDirName(cwd: string, home: string, tmp: string): string {
  const fromHome = relative(home, cwd);
  if (under(fromHome)) return prefixed("-", fromHome);
  const fromTmp = relative(tmp, cwd);
  if (under(fromTmp)) return prefixed("-tmp", fromTmp);
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

function under(rel: string): boolean {
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function prefixed(prefix: string, rel: string): string {
  const tail = rel.replace(/[/\\:]/g, "-");
  if (!tail) return prefix;
  return prefix.endsWith("-") ? `${prefix}${tail}` : `${prefix}-${tail}`;
}

/**
 * The temporary directory as omp's runtime resolves it, read from the
 * environment we were handed rather than from `os.tmpdir()`, so that the
 * whole detector stays a function of its injected context.
 */
function tmpDir(env: Env): string {
  const named = env.TMPDIR || env.TMP || env.TEMP;
  if (!named) return "/tmp";
  return named.length > 1 ? named.replace(/[/\\]$/, "") : named;
}

/**
 * omp resolves the live model by replaying the session and keeping the last
 * `model_change` or assistant message, whichever came later — so the newest
 * of either in the file is the answer. Unlike pi's, omp's `model_change`
 * already spells the provider into one string, the way `--model provider/id`
 * does, because one id can be served by several providers.
 *
 * The entry's `role` is deliberately not filtered on: every call site sets
 * the active model in the same breath as recording the change, so a
 * role-tagged or `fallback` entry is still what answered next.
 *
 * Read backwards over the raw file rather than following parentId links: a
 * branched session can leave an abandoned entry newer than the current path's,
 * which costs at most a stale model on the turn right after a branch, and
 * buys a bounded read instead of parsing the session whole.
 */
function modelFromLine(line: string): string | undefined {
  if (!line.includes('"model')) return undefined;
  try {
    const entry = JSON.parse(line) as {
      type?: string;
      model?: unknown;
      message?: { role?: string; provider?: unknown; model?: unknown };
    };
    if (entry.type === "model_change") {
      return typeof entry.model === "string" && entry.model !== ""
        ? entry.model
        : undefined;
    }
    if (entry.type === "message" && entry.message?.role === "assistant") {
      return qualified(entry.message.provider, entry.message.model);
    }
  } catch {
    // Half-written last line, a chunk-boundary fragment, or a foreign format.
  }
  return undefined;
}

function qualified(provider: unknown, model: unknown): string | undefined {
  if (typeof model !== "string" || model === "") return undefined;
  return typeof provider === "string" && provider !== ""
    ? `${provider}/${model}`
    : model;
}
