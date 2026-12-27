import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Env } from "../config.ts";
import { alive } from "../pid.ts";

/** What the extension publishes, once every field has been believed. */
export type OmpState = {
  /** The session omp holds right now. */
  sessionId: string;
  /** Its log, when the record named a usable one; the model is read there. */
  sessionFile?: string;
  /** Where this was read from, for a diagnostic that names the file. */
  path: string;
  /** The process that published it, already checked against `path` and /proc. */
  pid: number;
  /**
   * Which harness wrote this, when the record said. Detection reads it rather
   * than assuming omp: the record layout is the extension's, and a second
   * harness adopting it must not be silently reported as the first.
   */
  agent?: string;
  /**
   * The tool names the extension registers, when the record carries a list
   * this side is willing to pass on.
   *
   * All or nothing, like the channel pair: one bad entry would be a tool an
   * agent is told exists and cannot call, so the field is dropped whole.
   */
  tools?: readonly string[];
  /**
   * How omp mounts those tools for the model, when the extension could tell:
   * an `xd://` device, or a command in the bash tool (T-943).
   */
  toolMount?: ToolMount;
  /**
   * Where the extension's push socket listens, and what it authenticates with.
   *
   * Both or neither, always: a socket without its token is a channel nothing
   * can open, and a caller offered one of them alone would report a push
   * transport that refuses every connection.
   */
  socket?: string;
  token?: string;
};

/** The two mounts `toolMount` names; see the extension's `ompToolMount`. */
export type ToolMount = "device" | "command";

/** The only record layout this reads; anything else is treated as absent. */
const VERSION = 1;

/**
 * Generous next to the 48 hex characters the extension generates. The bound is
 * only here so that an unbounded string out of a file cannot be carried into a
 * frame; it is not meant to pin down a format the writer may still change.
 */
const MAX_TOKEN_CHARS = 512;

/** A tool name this side is willing to pass on, with its own length bound. */
const TOOL_NAME = /^[a-z0-9_]{1,64}$/;

/** It ends up in a URL — the same guard the claude-code detector applies. */
const SESSION_ID = /^[0-9a-zA-Z-]+$/;

/**
 * Whether a string may be reported as a session id.
 *
 * Exported because the record is no longer the only place omp's session id is
 * read from: `omp.ts` recovers one out of a file name, and an id that path
 * accepted while this one refused would be a second, looser definition of the
 * same thing.
 */
export function isSessionId(value: string): boolean {
  return value.length <= 200 && SESSION_ID.test(value);
}

/**
 * Whether only this user can put anything at `path`: it is theirs, and neither
 * its group nor anyone else may write to it. Without `XDG_RUNTIME_DIR` the
 * records are kept in a temporary directory that every user of the machine may
 * share, and a record says which profile a command uses and where a watch
 * pushes what it reads (T-1063).
 *
 * The extension refuses the same directories before it writes, by its own copy
 * of this. A link has to be this user's as well as what it leads to: whoever
 * owns the link chooses where it leads next.
 *
 * Windows has no such owner to ask about, and a temporary directory per user.
 */
async function onlyOurs(path: string): Promise<boolean> {
  if (process.platform === "win32") return true;
  try {
    const uid = process.getuid?.();
    const [named, target] = await Promise.all([lstat(path), stat(path)]);
    return (
      named.uid === uid && target.uid === uid && (target.mode & 0o022) === 0
    );
  } catch {
    return false;
  }
}

/**
 * The session id omp itself published, from the state file the todou omp
 * extension writes (`todou integration install omp`).
 *
 * omp exports no session variable of its own, so without the extension the
 * detector has to pick the project's most recently written session log and
 * hope — which two omp instances on one project, or a write interleaved with
 * a tool call, defeat by construction (T-109). This is omp saying who it is.
 *
 * Parsed by hand, field by field, like `claude-code.ts` reading
 * `~/.claude/sessions/<pid>.json`: the record is written by a process outside
 * this one's control, so every field is checked before it is believed and any
 * doubt returns undefined. The caller falls back to the scan, which is what
 * every environment without the extension does anyway.
 */
export async function readOmpState(env: Env): Promise<OmpState | undefined> {
  const path = env.TODOU_OMP_STATE;
  if (!path) return undefined;
  return readOmpStateAt(path);
}

/**
 * The same record, read from a path the caller located some other way than by
 * being handed it in the environment.
 *
 * Split out because the variable is the weaker of the two ways to find this
 * file: omp builds a curated environment for its non-tool contexts and the
 * variable is not in it, so anything that is not omp's own bash tool sees
 * nothing — which was T-312, an omp session reporting no session at all for as
 * long as it took the first turn to create the log.
 */
export async function readOmpStateAt(
  path: string,
): Promise<OmpState | undefined> {
  let record: {
    v?: unknown;
    pid?: unknown;
    agent?: unknown;
    session_id?: unknown;
    session_file?: unknown;
    tools?: unknown;
    tool_mount?: unknown;
    socket?: unknown;
    token?: unknown;
  };
  // The directory first: once nobody else can write to it, nobody can swap the
  // file between these checks and the read.
  if (!(await onlyOurs(dirname(path))) || !(await onlyOurs(path))) {
    return undefined;
  }
  try {
    record = JSON.parse(await readFile(path, "utf8"));
  } catch {
    // Absent, half-written, or unreadable: the scan still stands on its own.
    return undefined;
  }
  if (record === null || typeof record !== "object") return undefined;
  if (record.v !== VERSION) return undefined;
  // Records outlive the processes they name and pids get reused, so the pid
  // is checked twice over: against the one the path names, which is what ties
  // this record to the file we were pointed at rather than to a copy of it,
  // and against the process table, which is what a crash between the last
  // write and `session_shutdown` leaves behind. Neither is free-standing —
  // together they say "the omp that wrote this is the omp above us".
  if (typeof record.pid !== "number" || record.pid !== pidFromPath(path)) {
    return undefined;
  }
  if (!alive(record.pid)) return undefined;
  const sessionId = record.session_id;
  if (typeof sessionId !== "string" || !isSessionId(sessionId)) {
    return undefined;
  }
  const sessionFile = record.session_file;
  const tools = toolNames(record);
  return {
    sessionId,
    // Absent is a session with no model rather than a reason to reject the
    // id: the id is what this exists to publish, and a scan run for the model
    // alone could only offer another session's.
    ...(typeof sessionFile === "string" && isAbsolute(sessionFile)
      ? { sessionFile }
      : {}),
    path,
    pid: record.pid,
    ...(typeof record.agent === "string" && record.agent !== ""
      ? { agent: record.agent }
      : {}),
    // Absent, like `session_file`, is an older extension rather than a reason
    // to reject the id — it is what every omp running the version before this
    // one publishes, and its session is still worth knowing.
    ...channel(record),
    // Same again: an extension that registers no tools — including every
    // one before this field existed — keeps its channel and its id, and
    // callers read "no tools" the way they already read "no channel".
    ...(tools === undefined ? {} : { tools }),
    // Only the two values the extension writes. Anything else reads as an
    // extension that could not tell, which advice already has words for.
    ...(record.tool_mount === "device" || record.tool_mount === "command"
      ? { toolMount: record.tool_mount }
      : {}),
  };
}

/**
 * The push endpoint a record carries, or nothing.
 *
 * Checked as a pair and discarded as a pair: the extension generates both in
 * one step, so half of one is a record that was never written that way, and a
 * caller handed a socket with no token would dial an endpoint that hangs up on
 * it. Falling back to "this omp has no push channel" is a state the callers
 * already handle — it is what an omp without the extension looks like.
 */
function channel(record: {
  socket?: unknown;
  token?: unknown;
}): { socket: string; token: string } | undefined {
  const { socket, token } = record;
  if (
    typeof socket !== "string" ||
    !isAbsolute(socket) ||
    !socket.endsWith(".sock")
  ) {
    return undefined;
  }
  if (
    typeof token !== "string" ||
    token === "" ||
    token.length > MAX_TOKEN_CHARS
  ) {
    return undefined;
  }
  return { socket, token };
}

/**
 * The tool names a record carries, or nothing.
 *
 * The same trade as `channel()`: rather than carry a string of unknown
 * provenance into advice an agent acts on, a field that fails any bound — a
 * name that is not one, or a list longer than any real extension registers —
 * reads as absent, which is the state every older extension is in anyway.
 */
function toolNames(record: { tools?: unknown }): readonly string[] | undefined {
  const tools = record.tools;
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > 16) {
    return undefined;
  }
  if (tools.some((name) => typeof name !== "string" || !TOOL_NAME.test(name))) {
    return undefined;
  }
  return tools;
}

/**
 * Where a record may be. The first is where the extension publishes, resolved
 * the way the extension resolves it.
 *
 * Without `XDG_RUNTIME_DIR` the temporary directory is one that every user of
 * a Linux machine shares, so the name carries the uid: under a single name,
 * whoever started an agent first owned the directory and kept every other user
 * out of it (T-1105). macOS and Windows give each user a temporary directory,
 * and keep the plain name.
 *
 * The second is where an extension older than omp v10 and Pi v5 publishes. An
 * upgraded CLI does not replace an installed extension, so it has to be found
 * there until its user installs it again.
 *
 * `||`, not `??`: a bound-but-empty value means "unset" to the extension too,
 * and the two have to agree on the directory or the reader looks somewhere the
 * writer never wrote. Read from our own environment rather than omp's — the
 * variable was measured identical in every context this reaches, and a
 * disagreement costs a lookup that finds nothing and falls through to the
 * descriptor, never a wrong answer.
 */
export function ompStateDirs(env: Env): readonly string[] {
  if (env.XDG_RUNTIME_DIR) return [join(env.XDG_RUNTIME_DIR, "todou-omp")];
  const shared = join(tmpdir(), "todou-omp");
  return ["darwin", "win32"].includes(process.platform)
    ? [shared]
    : [`${shared}-${process.getuid?.()}`, shared];
}

/** Whether `dir` is there and passed over, because it is not only ours. */
export async function ompStateDirRefused(dir: string): Promise<boolean> {
  const exists = await lstat(dir).then(
    () => true,
    () => false,
  );
  return exists && !(await onlyOurs(dir));
}

/**
 * The pids that have published a record in `dir`, from one listing of it.
 *
 * This exists to be the cheap half of the lookup: a machine that never
 * installed the extension answers with a failed lookup per directory and no
 * process tree walked at all.
 */
export async function publishedStatePids(
  dir: string,
): Promise<readonly number[]> {
  if (!(await onlyOurs(dir))) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return []; // No extension has ever published here.
  }
  const pids: number[] = [];
  for (const name of names) {
    // The sockets of the push channel live in the same directory.
    if (!name.endsWith(".json")) continue;
    const pid = Number(basename(name, ".json"));
    if (Number.isInteger(pid) && pid > 0) pids.push(pid);
  }
  return pids;
}

/**
 * The record each pid published. A pid with one in both directories published
 * the first: the other is what an older extension left when the process that
 * had this pid before crashed.
 */
async function publishedRecords(
  env: Env,
): Promise<ReadonlyMap<number, string>> {
  const records = new Map<number, string>();
  for (const dir of ompStateDirs(env)) {
    for (const pid of await publishedStatePids(dir)) {
      if (!records.has(pid)) records.set(pid, join(dir, `${pid}.json`));
    }
  }
  return records;
}

/**
 * The session omp published, found by asking which of our ancestors published
 * it rather than by trusting a variable to have reached us.
 *
 * Nearest ancestor first, which is what makes an omp running inside another
 * omp's bash tool resolve to itself: an inherited `TODOU_OMP_STATE` names the
 * outer one, and the extension carries its own guard against exactly that.
 * Here the pid in the path *is* the question, so the nearer publisher wins by
 * construction.
 *
 * `ancestors` is a thunk so the cheap directory listing above can rule the
 * whole thing out before a process tree is walked — on macOS that walk costs a
 * `ps` spawn.
 */
export async function publishedState(
  env: Env,
  ancestors: () => Promise<readonly number[]>,
): Promise<OmpState | undefined> {
  return (await publishedStateAttempt(env, ancestors)).state;
}

/**
 * The same lookup, keeping the difference between "no ancestor published" and
 * "one did and its record would not read". Only the re-readable probe needs
 * that difference: falling back quietly there restores the startup snapshot it
 * exists to replace (T-289), so the failure has to be reportable.
 */
export async function publishedStateAttempt(
  env: Env,
  ancestors: () => Promise<readonly number[]>,
): Promise<{ state?: OmpState; unreadable?: string }> {
  const published = await publishedRecords(env);
  if (published.size === 0) return {};
  let unreadable: string | undefined;
  for (const pid of await ancestors()) {
    const path = published.get(pid);
    if (path === undefined) continue;
    const state = await readOmpStateAt(path);
    if (state) return { state };
    // Named but not believed. Kept rather than returned, because a nearer
    // ancestor's unusable record must not hide a further one's good record —
    // the nesting case this walk exists to get right.
    unreadable ??= path;
  }
  return unreadable === undefined ? {} : { unreadable };
}

/** `…/<pid>.json`, or undefined when the name is not a pid. */
function pidFromPath(path: string): number | undefined {
  const name = basename(path, ".json");
  if (!/^[0-9]+$/.test(name)) return undefined;
  return Number(name);
}
