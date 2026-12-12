// A probe for scripts/smoke-omp-integration.sh, which runs it inside omp.
//
// The detector, called the way a tool inside omp would reach it, plus the raw
// record so a mismatch says which side is wrong rather than only that they
// disagree. Three more answers stand beside the plain one, each withholding a
// source the one before it still had: `published`, `scanned`, `unsourced`. A
// check that means to pin one layer reads the pair that brackets it — what that
// layer answers, and what is left to answer once it is gone too.
import { readFileSync } from "node:fs";
import { detectAgentContext } from "../../src/harness/index.ts";
import { omp } from "../../src/harness/omp.ts";
import {
  hostIndex,
  openSessionLogs,
  readAncestors,
} from "../../src/harness/process-tree.ts";

const statePath = process.env.TODOU_OMP_STATE;
const { TODOU_OMP_STATE: _withheld, ...withoutState } = process.env;
// Withholding the variable no longer withholds the record: it is found by
// ancestor pid now, which is the whole of T-312. So the no-extension answer
// has to withhold the directory it is found in as well, or `scanned` below
// would go on reading the record and check 2 would assert nothing.
//
// What it then reaches is whichever layer is still standing, and that differs
// by window. Checks 2 and 6 ask after a turn has run, so the session log is on
// disk and the breadcrumb's own `existsSync` guard rules itself out: the scan
// is what answers there. Check 7 asks before the first turn, where that log
// not existing is the very condition the breadcrumb waits for, so the
// breadcrumb answers instead (T-318). `unsourced` withholds that layer too.
const withoutRecord = {
  ...withoutState,
  XDG_RUNTIME_DIR: process.env.TODOU_SMOKE_EMPTY_RUNTIME,
};
// One variable moves `sessions/` and `terminal-sessions/` together: an agent
// directory named outright counts as relocated, and a relocated one takes its
// data with it rather than leaving the XDG half behind. `HOME` cannot do the
// same — the detector takes home as a parameter defaulting to `homedir()`, so
// writing it into this object reaches nothing.
const unsourcedEnv = {
  ...withoutRecord,
  PI_CODING_AGENT_DIR: process.env.TODOU_SMOKE_EMPTY_AGENT,
};
let record: unknown = null;
try {
  record = JSON.parse(readFileSync(statePath ?? "", "utf8"));
} catch {
  record = null;
}

// What the scan now stands on when no state file is there to believe: the log
// omp is holding open (T-310). Resolved through the same two functions the
// detector uses, so this reports the real input rather than a re-derivation
// of it — and reports it separately, because "the scan agreed" cannot on its
// own tell an exact answer from a lucky one.
const ancestors = await readAncestors();
const depth = hostIndex((env) => omp.matches(env), ancestors);
const host = depth === undefined ? undefined : ancestors[depth];
const openLogs = host ? await openSessionLogs("/proc", host.pid) : undefined;

// Spelled out rather than inferred because `JSON.stringify` takes anything: a
// detector call left without its `await` serialises as `{}` and type-checks
// cleanly, which is how four of them went unnoticed from T-792 to T-955.
// Against this type it is a Promise where an answer belongs, and tsc says so.
type Answer = Awaited<ReturnType<typeof detectAgentContext>>;
type Report = {
  detected: Answer;
  scanned: Answer;
  published: Answer;
  unsourced: Answer;
  state_path: string | null;
  socket: string | null;
  record: unknown;
  host: {
    pid: number | null;
    open_logs: number | null;
    open_log: string | null;
  };
};

const report: Report = {
  detected: await detectAgentContext(process.env),
  scanned: await detectAgentContext(withoutRecord),
  // The variable withheld but the record still reachable by pid: what every
  // context except omp's own bash tool actually gets.
  published: await detectAgentContext(withoutState),
  // And with every root todou can read moved away: the answer that is left
  // when no layer named here is the one giving it.
  unsourced: await detectAgentContext(unsourcedEnv),
  state_path: statePath ?? null,
  socket: process.env.TODOU_MESSAGING_SOCKET ?? null,
  record,
  host: {
    pid: host?.pid ?? null,
    // null when the descriptor table could not be read at all, which is a
    // different answer from an empty one.
    open_logs: openLogs === undefined ? null : openLogs.length,
    open_log: openLogs?.length === 1 ? openLogs[0] : null,
  },
};
console.log(JSON.stringify(report));
