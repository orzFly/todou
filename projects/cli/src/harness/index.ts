import { homedir } from "node:os";
import type { AgentContext, HarnessId } from "@todou/shared";
import type { Env } from "../config.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { dsh } from "./dsh.ts";
import { hermesAgent } from "./hermes-agent.ts";
import { behindOmpBroker, isOmpWorker, omp, ompHostAncestor } from "./omp.ts";
import { publishedState } from "./omp-state.ts";
import { pi, piHostAncestor } from "./pi.ts";
import {
  type Ancestor,
  ancestorPids,
  hostIndex,
  openSessionLogs,
  type ProcessTreeIo,
  readAncestors,
  readFd,
} from "./process-tree.ts";
import type {
  Harness,
  HarnessContext,
  HostProcess,
  LiveSession,
} from "./types.ts";

/**
 * Every harness marks its whole process tree — claude code, codex and pi all
 * leak their markers into whatever they launch, and hermes stamps its own on
 * every child — so an environment carrying two of them says nothing about
 * which one is the direct host.
 *
 * The process tree answers that (T-128), and this order is only what decides
 * a case the tree cannot: no tree available, or two hosts at equal depth.
 * claude code leads because it is what drives this tracker.
 *
 * omp is the one exception, and it goes first: it sets `CLAUDECODE=1`
 * alongside its own marker, on purpose, so that tools keyed on Claude Code
 * behave inside it. Claude Code never sets `OMPCODE`, so one process holding
 * both markers is omp and nothing else — which is exactly the equal-depth tie
 * this order decides. Nested either way, the tree still arbitrates: an omp
 * started from Claude Code sits nearer than the claude that spawned it, and a
 * Claude Code started from omp sits nearer than the omp that spawned it
 * (T-109).
 */
export const HARNESSES = [
  omp,
  claudeCode,
  codex,
  dsh,
  pi,
  hermesAgent,
] as const satisfies readonly Harness[];

/**
 * How each harness is spelled in prose written for a reader, as opposed to
 * the id a matcher uses. A Record over the whole union, so a harness added to
 * HARNESS_IDS fails to compile until it has a label here — the same guard
 * HARNESS_META gives the web.
 */
export const HARNESS_LABELS: Record<HarnessId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  dsh: "DSH",
  "hermes-agent": "Hermes",
  omp: "omp",
  pi: "pi",
};

/**
 * The selected harness, and the pid to treat as its host when selection
 * already knows which ancestor that is. Absent means the marker boundary
 * decides it, as it always has.
 */
type Selection = { harness: Harness; hostPid?: number; recordPath?: string };

/**
 * How `select` reached its answer, for `todou agent doctor` to print. Filled
 * in by `select` itself rather than recomputed beside it, so the report cannot
 * describe a decision the detector did not make.
 */
export type SelectionTrace = {
  /** Harnesses whose markers this environment carries, in registry order. */
  candidates: HarnessId[];
  route:
    | "none"
    | "only-candidate"
    | "nearest-host"
    | "registry-order"
    | "published-record";
  /**
   * Each candidate's host depth in the process tree, null where none could be
   * attributed. Walked for a lone candidate too, which `select` alone skips:
   * that walk is the I/O its ordinary path exists to avoid.
   */
  depths: Partial<Record<HarnessId, number | null>>;
  /** The record that named the harness, on the published-record route. */
  published?: { pid: number; path: string };
};

function hostDepth(
  harness: Harness,
  chain: readonly Ancestor[],
): number | undefined {
  const nativeHost =
    harness.id === "pi"
      ? piHostAncestor(chain)
      : harness.id === "omp"
        ? ompHostAncestor(chain)
        : undefined;
  return nativeHost
    ? chain.indexOf(nativeHost)
    : hostIndex((e) => harness.matches(e), chain, isOmpWorker);
}

/**
 * The harness whose host process sits nearest to us, among those the
 * environment already matched — or, when it matched none, whichever one an
 * ancestor published a record naming.
 *
 * Both thunks stay unevaluated in the ordinary single-harness case, so the
 * common path still performs no I/O. The two that do cost something are a
 * genuine tie, which walks the tree, and no match at all, which lists one
 * directory and walks the tree only if that directory held anything — the
 * price of finding a harness whose runtimes carry none of its markers (T-313).
 */
async function select(
  env: Env,
  ancestors: () => Promise<readonly Ancestor[]>,
  pids: () => Promise<readonly number[]>,
  trace?: SelectionTrace,
): Promise<Selection | null> {
  const candidates = HARNESSES.filter((h) => h.matches(env));
  if (trace) {
    trace.candidates = candidates.map((h) => h.id);
    for (const harness of candidates) {
      trace.depths[harness.id] = hostDepth(harness, await ancestors()) ?? null;
    }
  }
  if (candidates.length === 0) {
    const found = await published(env, pids);
    if (trace) {
      trace.route = found ? "published-record" : "none";
      if (found?.hostPid !== undefined && found.recordPath !== undefined) {
        trace.published = { pid: found.hostPid, path: found.recordPath };
      }
    }
    return found;
  }
  if (candidates.length === 1) {
    if (trace) trace.route = "only-candidate";
    return { harness: candidates[0] as Harness };
  }

  const chain = await ancestors();
  let best: { harness: Harness; depth: number } | undefined;
  for (const harness of candidates) {
    const depth = hostDepth(harness, chain);
    // Strictly nearer, so an equal depth leaves the registry order in charge.
    if (depth !== undefined && (best === undefined || depth < best.depth)) {
      best = { harness, depth };
    }
  }
  if (trace) trace.route = best ? "nearest-host" : "registry-order";
  // Nothing attributable — markers introduced outside the visible chain.
  return { harness: best?.harness ?? (candidates[0] as Harness) };
}

/**
 * The second stage: a harness found not by a marker in our environment but by
 * a record an ancestor published naming itself.
 *
 * Reached only when the first stage put up no candidate at all, so it cannot
 * change what a matching environment selects. It exists because omp spawns its
 * eval runtimes without its own markers while they are still inside the same
 * session, and the state file is the only thing that says so (T-313) —
 * Python's runtime has no todou variable in its environment either, so the
 * process tree is the whole of the evidence there.
 *
 * `host` is pinned to the publisher rather than left to `hostIndex`: with no
 * marker anywhere in the chain that would stop at our immediate parent, which
 * on this path is the eval runtime and not the omp holding the session.
 */
async function published(
  env: Env,
  pids: () => Promise<readonly number[]>,
): Promise<Selection | null> {
  const state = await publishedState(env, pids);
  // A record with no `agent` names no harness to select; believing it would
  // mean guessing which one wrote a layout more than one may come to use.
  if (state?.agent === undefined) return null;
  const harness = HARNESSES.find((h) => h.id === state.agent);
  return harness
    ? { harness, hostPid: state.pid, recordPath: state.path }
    : null;
}

/**
 * `host()` and `brokered()` as both callers need them: resolved once, from
 * the pid selection pinned or the nearest ancestor that does not carry the
 * harness's markers. Shared because two copies of this drifted into two
 * answers for the same question once already.
 */
function hostResolver(
  selection: Selection,
  ancestors: () => Promise<readonly Ancestor[]>,
  io?: Partial<ProcessTreeIo>,
): Pick<HarnessContext, "host" | "brokered"> {
  let resolved: Promise<ResolvedHost> | undefined;
  const resolve = () => (resolved ??= resolveHost(selection, ancestors, io));
  let host: Promise<HostProcess | undefined> | undefined;
  let brokered: Promise<boolean> | undefined;
  return {
    host: () => (host ??= resolve().then((r) => r.host)),
    brokered: () => (brokered ??= resolve().then((r) => r.brokered)),
  };
}

type ResolvedHost = { host?: HostProcess; brokered: boolean };

async function resolveHost(
  selection: Selection,
  ancestors: () => Promise<readonly Ancestor[]>,
  io?: Partial<ProcessTreeIo>,
): Promise<ResolvedHost> {
  const chain = await ancestors();
  const found =
    (selection.harness.id === "pi"
      ? piHostAncestor(chain)
      : selection.harness.id === "omp"
        ? ompHostAncestor(chain)
        : undefined) ??
    (selection.hostPid === undefined
      ? nearestUnmarked(selection.harness, chain)
      : chain.find((a) => a.pid === selection.hostPid));
  // Asked with no host as well: see `HarnessContext.brokered`.
  const brokered =
    selection.harness.id === "omp" && behindOmpBroker(chain, found);
  if (!found) return { brokered };
  const procRoot = io?.procRoot ?? "/proc";
  return {
    host: {
      pid: found.pid,
      argv: found.argv,
      cwd: found.cwd,
      openLogs: await openSessionLogs(procRoot, found.pid),
      stdin: await readFd(procRoot, found.pid, 0),
    },
    brokered,
  };
}

function nearestUnmarked(
  harness: Harness,
  chain: readonly Ancestor[],
): Ancestor | undefined {
  if (harness.id === "pi") {
    const found = piHostAncestor(chain);
    if (found) return found;
  }
  const depth = hostIndex((e) => harness.matches(e), chain, isOmpWorker);
  return depth === undefined ? undefined : chain[depth];
}

/**
 * Provenance of the invoking agent harness. Detection must never break a
 * command: every probe failure degrades to "less metadata", not to an error.
 */
export async function detectAgentContext(
  env: Env,
  home: string = homedir(),
  cwd: string = process.cwd(),
  io?: Partial<ProcessTreeIo>,
): Promise<AgentContext | null> {
  try {
    let chain: Promise<readonly Ancestor[]> | undefined;
    const ancestors = () => (chain ??= readAncestors(io));
    let pidChain: Promise<readonly number[]> | undefined;
    const pids = () => (pidChain ??= ancestorPids(io));
    const selection = await select(env, ancestors, pids);
    if (selection === null) return null;
    const { host, brokered } = hostResolver(selection, ancestors, io);
    if (selection.harness.id === "pi" && env.PI_SESSION_ID) {
      const pid = (await host())?.pid;
      const inherited = (await ancestors()).find(
        (ancestor) => ancestor.pid === pid,
      )?.env;
      // Native pi refreshes these for each bash invocation. If the host was
      // itself launched with this id, an enclosing session supplied it; old
      // pi and inherited `!` shells must not promote it to their own identity.
      if (inherited?.PI_SESSION_ID === env.PI_SESSION_ID) {
        env = {
          ...env,
          PI_SESSION_ID: undefined,
          PI_SESSION_FILE: undefined,
          PI_PROVIDER: undefined,
          PI_MODEL: undefined,
        };
      }
    }

    return await selection.harness.context({
      env,
      home,
      cwd,
      host,
      brokered,
      ancestorPids: pids,
    });
  } catch {
    return null;
  }
}

/**
 * A reader for the session id the harness holds *now*, rather than the
 * answer itself: the question is asked once per drain by anything resident
 * long enough for the answer to change, while which harness is answering it
 * cannot change at all (T-289).
 *
 * Selection and the process-tree walk therefore happen once, here; each
 * later call is one read of a small file, or — for a harness that publishes
 * no such thing — nothing at all.
 */
export async function liveSessionIdReader(opts: {
  env: Env;
  home?: string;
  cwd?: string;
  io?: Partial<ProcessTreeIo>;
}): Promise<() => Promise<LiveSession>> {
  const nothing = async () => ({});
  try {
    let chain: Promise<readonly Ancestor[]> | undefined;
    const ancestors = () => (chain ??= readAncestors(opts.io));
    let pidChain: Promise<readonly number[]> | undefined;
    const pids = () => (pidChain ??= ancestorPids(opts.io));
    const selection = await select(opts.env, ancestors, pids);
    const probe = selection?.harness.liveSessionId;
    if (selection === null || probe === undefined) return nothing;
    const harness = selection.harness;

    const ctx: HarnessContext = {
      env: opts.env,
      home: opts.home ?? homedir(),
      cwd: opts.cwd ?? process.cwd(),
      ...hostResolver(selection, ancestors, opts.io),
      ancestorPids: pids,
    };
    return async () => {
      try {
        return await probe.call(harness, ctx);
      } catch {
        // Same contract as every other probe: less metadata, never an error.
        return {};
      }
    };
  } catch {
    return nothing;
  }
}

/**
 * The matching harness id alone. Zero I/O unless two harnesses signal at
 * once — which is what keeps it usable on the token-selection path, where it
 * runs for every command.
 */
export async function detectHarnessId(
  env: Env,
  io?: Partial<ProcessTreeIo>,
): Promise<HarnessId | null> {
  let chain: Promise<readonly Ancestor[]> | undefined;
  let pidChain: Promise<readonly number[]> | undefined;
  return (
    (
      await select(
        env,
        () => (chain ??= readAncestors(io)),
        () => (pidChain ??= ancestorPids(io)),
      )
    )?.harness.id ?? null
  );
}

/**
 * The detected harness with the reasoning behind it and the host it settled
 * on — everything `todou agent doctor` reports about detection. Never throws,
 * like every other probe here.
 */
export async function explainHarness(
  env: Env,
  io?: Partial<ProcessTreeIo>,
): Promise<{ id: HarnessId | null; trace: SelectionTrace; hostPid?: number }> {
  const trace: SelectionTrace = { candidates: [], route: "none", depths: {} };
  try {
    let chain: Promise<readonly Ancestor[]> | undefined;
    const ancestors = () => (chain ??= readAncestors(io));
    let pidChain: Promise<readonly number[]> | undefined;
    const pids = () => (pidChain ??= ancestorPids(io));
    const selection = await select(env, ancestors, pids, trace);
    if (selection === null) return { id: null, trace };
    const hostPid = (await hostResolver(selection, ancestors, io).host())?.pid;
    return {
      id: selection.harness.id,
      trace,
      ...(hostPid === undefined ? {} : { hostPid }),
    };
  } catch {
    return { id: null, trace };
  }
}
