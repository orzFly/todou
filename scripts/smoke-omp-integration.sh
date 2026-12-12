#!/usr/bin/env bash
# End-to-end smoke for the omp integration (T-308), against a real omp.
#
# The unit tests cover both halves of the contract from this side: they write a
# state file and assert the reader believes or rejects it. What they cannot
# cover is whether omp *writes* one — whether the extension loads at all, which
# events actually fire, and whether a push reaches the agent. Every one of
# those fails silently: todou falls back to the session scan and reports an id
# that is merely usually right.
#
# So this drives the real thing. It needs a model, because the only way todou
# runs inside omp is for omp to decide to run it:
#
#   TODOU_SMOKE_OMP_MODEL=<provider/model> scripts/smoke-omp-integration.sh
#
# Pick one you are willing to spend on — each check is one short turn. Nothing
# here talks to a tracker: the detector is called directly and the push is sent
# with the CLI's own `openPeerPush`, so no server and no token are involved.
#
# Check 8 reads the extension's tool inside the session the way the omp on PATH
# mounts it: `xd://todou_watch` before 19.1, which needs an omp new enough to
# mount extension tools as devices (v18.1.21 was measured), and
# `todou_watch --help` in the bash tool from 19.1 on (v19.1.1 was measured).
#
# Check 9 is the exception: `/todou` never reaches a model, so it spends no
# tokens and never skips for want of one. It is not free of time, though —
# about half a minute on its own (29 to 36 seconds measured), of which 28 are
# the fixed sleeps its pty driver needs and the rest is omp starting and
# stopping, which moves with the machine's load; 66 seconds for a whole run
# with no model set. Like checks 3 and 7 it does skip without script(1).
#
# Run this after touching the extension, and after touching the fallback
# layering in projects/cli/src/harness/omp.ts: checks 9 and 7 are the two that
# can contradict what we believe about omp's own shape rather than restate it,
# and the two defects check 9 pins shipped past 31 green unit cases that could
# not.
#
# Everything lands under a scratch HOME and a scratch XDG_RUNTIME_DIR, so a run
# cannot touch the extension you actually have installed.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"

ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --only) ONLY="${2-}"; shift $(($# > 1 ? 2 : 1)) ;;
    --only=*) ONLY="${1#*=}"; shift ;;
    -h | --help)
      # To the first line that is not a comment, then back one: a line number
      # here was rewritten three times as the header grew and stopped short of
      # its end every time, the last of them silently.
      sed -n '2,/^[^#]/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "usage: smoke-omp-integration.sh [--only <check>]" >&2; exit 2 ;;
  esac
done

command -v omp >/dev/null || { echo "omp is not on PATH" >&2; exit 2; }

WORK="$ROOT/.tmp/smoke-omp-$$"
HOME_DIR="$WORK/home"
PROJECT="$WORK/project"
# Not under $WORK: an agent sandbox refuses to bind a unix socket inside the
# repository, and the sender opens its receipt listener beside the target it
# dials — so a runtime directory here fails with EACCES while imitating the
# real degradation, a sandbox that blocks unix sockets outright.
RUNTIME="${XDG_RUNTIME_DIR:-/tmp}/todou-smoke-$$"
# A runtime directory that stays empty, so the probe can ask what todou would
# answer with no record to find at all. It has to be a real empty directory
# rather than a missing one: both resolve to "nothing published", and the one
# a machine without the extension actually has is the missing kind, so the
# stricter of the two is what a check should stand on.
EMPTY_RUNTIME="$WORK/empty-runtime"
# And an agent directory that stays empty, for the same reason one step further
# in: it moves `sessions/` and `terminal-sessions/` together, so the probe can
# ask what todou answers with no source of its own left to read. Real and empty
# rather than missing, exactly as above.
EMPTY_AGENT="$WORK/empty-agent"
# The extension makes this itself; made here too because check 5 dials a
# socket that is *absent from a directory that exists*, which is the shape a
# session that has exited leaves behind. Without the directory the sender
# fails to bind its own listener instead, which is a different failure.
mkdir -p "$HOME_DIR" "$PROJECT" "$RUNTIME/todou-omp" "$EMPTY_RUNTIME" "$EMPTY_AGENT"
# An empty .zshrc, because a HOME without one sends zsh into
# `zsh-newuser-install` — a full-screen wizard that waits for a keypress. It
# takes over the pty the moment anything runs a shell, and blocks it.
: > "$HOME_DIR/.zshrc"
trap 'rm -rf "$WORK" "$RUNTIME"' EXIT

FAILURES=0
SKIPS=0
ok() { printf '  \033[32mok\033[0m   %s\n' "$1"; }
bad() { printf '  \033[31mFAIL\033[0m %s\n' "$1"; FAILURES=$((FAILURES + 1)); }
skip() { printf '  \033[33mskip\033[0m %s\n' "$1"; SKIPS=$((SKIPS + 1)); }
step() { printf '\n==> %s\n' "$1"; }
wanted() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }

# The detector, called the way a tool inside omp would reach it, plus the raw
# record so a mismatch says which side is wrong rather than only that they
# disagree. Three more answers stand beside the plain one, each withholding a
# source the one before it still had: `published`, `scanned`, `unsourced`. A
# check that means to pin one layer reads the pair that brackets it — what that
# layer answers, and what is left to answer once it is gone too.
cat > "$WORK/detect.mts" <<'PROBE'
import { readFileSync } from "node:fs";
import { detectAgentContext } from "../../projects/cli/src/harness/index.ts";
import { omp } from "../../projects/cli/src/harness/omp.ts";
import {
  hostIndex,
  openSessionLogs,
  readAncestors,
} from "../../projects/cli/src/harness/process-tree.ts";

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

console.log(
  JSON.stringify({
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
  }),
);
PROBE

# The sender, which is the CLI's own — a hand-written frame would prove only
# that the extension parses hand-written frames. Opened for an omp receiver,
# as a watch running inside omp opens it: left unnamed, the receiver is
# Claude Code, and every body goes out wrapped in an envelope no omp is sent.
cat > "$WORK/push.mts" <<'PUSH'
import { readFileSync } from "node:fs";
import { openPeerPush } from "../../projects/cli/src/peer-push.ts";

const [target, body] = process.argv.slice(2);

/**
 * The token the session published, out of the record beside the socket, which
 * is where a real watch reads it. omp refuses a `user` frame that opens with
 * no auth line, so a probe that sends none measures the refusal and never the
 * delivery. A socket with no record leaves it unset — the unreachable case.
 */
function token(socket: string): string | undefined {
  try {
    const record: unknown = JSON.parse(
      readFileSync(socket.replace(/\.sock$/, ".json"), "utf8"),
    );
    const value = (record as { token?: unknown }).token;
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

const push = await openPeerPush<string>({
  target: target as string,
  token: token(target as string),
  receiver: "omp",
  render: (items) => items.join("\n"),
});
await push.send([body as string], "c0", "c1");
// One receipt window is what the sender itself waits before calling silence a
// delivery; a refusal arrives well inside it.
await new Promise((resolve) => setTimeout(resolve, 1500));
console.log(JSON.stringify({ rejected: push.rejected }));
await push.close();
PUSH

# omp resolves `~` from HOME, and the extension puts its files under
# XDG_RUNTIME_DIR — both redirected so a run cannot reach the real ones.
#
# A scratch HOME is a first run, and on a terminal omp may open its setup
# wizard before the session: v18.22.0 here opened a provider sign-in screen
# that took every keystroke the pty checks type, `/exit` included, and waited
# forever (T-955). v19.1.1 did not open it on the same machine, so whether it
# opens depends on more than the version. `OMP_SKIP_SETUP` is omp's own switch
# for it; every omp from v18.1.15 to v19.1.1 carries it, and on v18.22.0 it was
# measured to keep the screen away.
omp_env() {
  env HOME="$HOME_DIR" XDG_RUNTIME_DIR="$RUNTIME" OMP_SKIP_SETUP=1 \
    TODOU_SMOKE_EMPTY_RUNTIME="$EMPTY_RUNTIME" \
    TODOU_SMOKE_EMPTY_AGENT="$EMPTY_AGENT" "$@"
}

# The pty checks type into omp on fixed sleeps and end it with `/exit`, so
# anything that takes those keystrokes instead — a screen like the one above,
# or a `!` command still running when `/exit` arrives, which omp drops — leaves
# omp waiting for input that never comes, and the run waiting on omp. Hence a
# deadline on each pty session, longer than the longest driver here (check 3
# sleeps 62 seconds), after which `script` is stopped and takes omp with it.
PTY_DEADLINE=120
omp_pty() { # <log> <omp command line>, typed into from stdin
  omp_env timeout -k 5 "$PTY_DEADLINE" script -qc "$2" /dev/null > "$1" 2>&1
}
# Handed omp_pty's status out of PIPESTATUS rather than judging it inside the
# pipeline, where `bad` would count its failure in a subshell and lose it.
pty_ended() { # <omp_pty's status> <its log>
  case "$1" in
    124 | 137) bad "omp was still running after ${PTY_DEADLINE}s and was stopped; see $2" ;;
  esac
}

# One print-mode turn whose whole job is to run one command. `--auto-approve`
# because there is nobody to approve it, `--no-title` because a title costs a
# second model call for nothing.
omp_run() { # <label> <command to run inside omp> [extra omp flags…]
  local label="$1" command="$2"
  shift 2
  omp_env omp -p --auto-approve --no-title --cwd "$PROJECT" \
    --model "$TODOU_SMOKE_OMP_MODEL" "$@" \
    "Run exactly this shell command, then stop and say nothing else: $command" \
    > "$WORK/$label.omp.log" 2>&1
}

json() { # <file> <jq-ish path via node>
  node -e '
    const fs = require("node:fs");
    const doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const value = process.argv[2].split(".").reduce((o, k) => o?.[k], doc);
    process.stdout.write(value === undefined || value === null ? "" : String(value));
  ' "$1" "$2"
}

need_model() {
  if [ -z "${TODOU_SMOKE_OMP_MODEL:-}" ]; then
    skip "needs TODOU_SMOKE_OMP_MODEL (a model this run may spend on)"
    return 1
  fi
}

step "installing the extension into a scratch home"
INSTALLED="$HOME_DIR/.omp/agent/extensions/todou-omp-session.ts"
# Through the real command, and with the scratch home in its environment: an
# install performed by copying the asset here would not be testing the thing
# a user runs, and one performed against the developer's own home would edit
# the extension they are actually using.
omp_env node projects/cli/src/index.ts integration install omp \
  > "$WORK/install.log" 2>&1 < /dev/null
if [ -f "$INSTALLED" ]; then
  ok "installed at ${INSTALLED#"$WORK/"}"
else
  bad "install wrote nothing at $INSTALLED"
  cat "$WORK/install.log" >&2
fi

# 1 — the id todou reports, the record omp published, and the session log omp
#     actually opened all name the same session.
if wanted 1; then
  step "1. identification"
  if need_model; then
    omp_run one "node $WORK/detect.mts > $WORK/one.json"
    if [ -s "$WORK/one.json" ]; then
      DETECTED=$(json "$WORK/one.json" detected.session_id)
      RECORDED=$(json "$WORK/one.json" record.session_id)
      LOGGED=$(json "$WORK/one.json" record.session_file)
      AGENT=$(json "$WORK/one.json" detected.agent)
      [ "$AGENT" = omp ] || bad "reported agent $AGENT, not omp"
      if [ -n "$DETECTED" ] && [ "$DETECTED" = "$RECORDED" ]; then
        ok "todou and omp agree on $DETECTED"
      else
        bad "todou says '$DETECTED', the record says '$RECORDED'"
      fi
      case "$LOGGED" in
        *"$RECORDED".jsonl) ok "the record names omp's own session log" ;;
        *) bad "record names $LOGGED, which is not session $RECORDED" ;;
      esac
    else
      bad "the probe produced nothing; see $WORK/one.omp.log"
    fi
  fi
fi

# 2 — the card's own case: two instances on one project, which the scan cannot
#     resolve even in principle because the newest write is all it has.
if wanted 2; then
  step "2. two instances on one project"
  if need_model; then
    omp_run two_a "node $WORK/detect.mts > $WORK/two-a.json" &
    A=$!
    omp_run two_b "node $WORK/detect.mts > $WORK/two-b.json" &
    B=$!
    wait $A; wait $B
    if [ -s "$WORK/two-a.json" ] && [ -s "$WORK/two-b.json" ]; then
      IDA=$(json "$WORK/two-a.json" detected.session_id)
      IDB=$(json "$WORK/two-b.json" detected.session_id)
      RECA=$(json "$WORK/two-a.json" record.session_id)
      RECB=$(json "$WORK/two-b.json" record.session_id)
      if [ -n "$IDA" ] && [ "$IDA" = "$RECA" ] && [ "$IDB" = "$RECB" ]; then
        ok "each instance reports its own published session"
      else
        bad "a: '$IDA' vs '$RECA'; b: '$IDB' vs '$RECB'"
      fi
      if [ -n "$IDA" ] && [ "$IDA" != "$IDB" ]; then
        ok "the two are told apart ($IDA / $IDB)"
      else
        bad "both instances reported '$IDA'"
      fi
      # This was a print until T-310, and deliberately so: recency is right
      # about one of two instances by construction and may be right about both
      # if the writes interleave kindly, so agreeing proved nothing. The scan
      # asks omp's descriptor table now, which no amount of timing changes —
      # hence an assertion, with the descriptor itself checked below so that a
      # pass cannot be read as another lucky interleaving.
      SCANA=$(json "$WORK/two-a.json" scanned.session_id)
      SCANB=$(json "$WORK/two-b.json" scanned.session_id)
      if [ "$SCANA" = "$IDA" ] && [ "$SCANB" = "$IDB" ]; then
        ok "the scan alone tells them apart, with no state file to read"
      else
        bad "the scan said ${SCANA:-nothing} / ${SCANB:-nothing}, not $IDA / $IDB"
      fi
      HELDA=$(json "$WORK/two-a.json" host.open_log)
      COUNTA=$(json "$WORK/two-a.json" host.open_logs)
      FILEA=$(json "$WORK/two-a.json" record.session_file)
      if [ "$COUNTA" = 1 ] && [ -n "$HELDA" ] && [ "$HELDA" = "$FILEA" ]; then
        ok "and it is the descriptor doing it: one log held open, omp's own"
      else
        bad "expected one held log matching the record, got ${COUNTA:-unreadable}: '${HELDA:-none}' vs '${FILEA:-none}'"
      fi
    else
      bad "one of the two probes produced nothing"
    fi
  fi
fi

# 3 — /new and /resume swap the session inside a running process, so the record
#     has to follow. Only a TUI emits session_switch, hence the pty.
if wanted 3; then
  step "3. /new and /resume inside a running session"
  if ! command -v script >/dev/null; then
    skip "needs script(1) to give omp a pty"
  elif need_model; then
    RECORDS="$WORK/switch.log"
    : > "$RECORDS"
    # Sampled from outside rather than asserted at the end: the record is
    # deleted on shutdown, so what it held while the session ran is only
    # observable while the session runs.
    (
      for _ in $(seq 1 90); do
        for file in "$RUNTIME"/todou-omp/*.json; do
          [ -f "$file" ] && cat "$file" >> "$RECORDS" && echo >> "$RECORDS"
        done
        sleep 1
      done
    ) &
    SAMPLER=$!
    ids() { grep -o '"session_id":"[^"]*"' "$RECORDS" | cut -d'"' -f4; }
    # A carriage return, not a newline: a pty's Enter is CR, and a newline
    # goes into omp's composer as a second line instead of submitting.
    {
      sleep 12
      # One real turn first: omp does not keep a session that was never
      # spoken to, so a `/new` out of an empty one discards it and the
      # `/resume` below would have nothing to find.
      printf 'Reply with the single word: ready\r'
      sleep 25
      # `/resume` opens a picker with no argument; the id the session started
      # with is already in the record, which is what makes this drivable.
      FIRST=$(ids | head -1)
      printf '/new\r'
      sleep 10
      printf '/resume %s\r' "$FIRST"
      sleep 12
      printf '/exit\r'
      sleep 3
    } | omp_pty "$WORK/switch.omp.log" \
      "omp --cwd '$PROJECT' --model '$TODOU_SMOKE_OMP_MODEL' --no-title"
    pty_ended "${PIPESTATUS[1]}" "$WORK/switch.omp.log"
    kill "$SAMPLER" 2>/dev/null
    wait "$SAMPLER" 2>/dev/null
    # The ids in the order the record held them, runs collapsed: A B A is a
    # `/new` away and a `/resume` back, which is the whole assertion. The
    # environment cannot express this — a variable is fixed for the life of
    # the process, so after a `/resume` it would name a session omp has left
    # while looking exactly as authoritative as before.
    SEQUENCE=$(ids | awk '$0 != prev { print } { prev = $0 }')
    COUNT=$(printf '%s\n' "$SEQUENCE" | grep -c .)
    FIRST=$(printf '%s\n' "$SEQUENCE" | sed -n 1p)
    SECOND=$(printf '%s\n' "$SEQUENCE" | sed -n 2p)
    THIRD=$(printf '%s\n' "$SEQUENCE" | sed -n 3p)
    if [ "$COUNT" -ge 2 ] && [ -n "$SECOND" ] && [ "$FIRST" != "$SECOND" ]; then
      ok "the record followed /new ($FIRST → $SECOND)"
    else
      bad "the record did not follow /new; saw ${SEQUENCE:-nothing}"
    fi
    if [ "$THIRD" = "$FIRST" ] && [ -n "$THIRD" ]; then
      ok "and followed /resume back to $THIRD"
    else
      bad "the record did not follow /resume back; third was '${THIRD:-none}'"
    fi
  fi
fi

# 4 — a push from the CLI's own sender reaches the agent, which is the half
#     that has no reader on this side at all.
if wanted 4; then
  step "4. a push reaches the session"
  if need_model; then
    MARK="todou-smoke-$$-delivered"
    # A turn long enough to push into: the extension's socket is up for as
    # long as the session is, and a print-mode session ends with its turn.
    omp_run push "sleep 25" &
    TURN=$!
    SOCKET=""
    for _ in $(seq 1 40); do
      SOCKET=$(ls "$RUNTIME"/todou-omp/*.sock 2>/dev/null | head -1)
      [ -n "$SOCKET" ] && break
      sleep 1
    done
    if [ -z "$SOCKET" ]; then
      bad "the extension never opened a socket"
      wait $TURN
    else
      sleep 3
      node "$WORK/push.mts" "$SOCKET" "$MARK" > "$WORK/push.json" 2>&1
      REJECTED=$(json "$WORK/push.json" rejected)
      [ -z "$REJECTED" ] && ok "the sender saw no refusal" \
        || bad "the sender was refused: $REJECTED"
      wait $TURN
      if grep -rqF "$MARK" "$HOME_DIR/.omp/agent/sessions" 2>/dev/null; then
        ok "the pushed text is in omp's session log"
        # Judged only once the text is known to have arrived, because a log
        # nothing reached holds no envelope either. The two assertions around
        # this one hold for an enveloped frame too, so without it a probe that
        # sends one passes this check (T-957).
        if grep -rqF "<cross-session-message" "$HOME_DIR/.omp/agent/sessions" 2>/dev/null; then
          bad "the push arrived in Claude Code's envelope, which a watch never sends to omp"
        else
          ok "and it arrived bare, as a watch sends it to omp"
        fi
      else
        bad "nothing carrying $MARK reached the session log"
      fi
      # The tier, which the check above cannot see: `nextTurn` and `steer` both
      # land the text in the log, and only `steer` cuts into the `sleep 25`
      # this pushed into, which is what makes omp print this. The string is
      # omp's own, so a failure here is a reason to measure omp's tiers again
      # rather than to drop the assertion.
      EARLY="Backgrounded early to handle an incoming message"
      if grep -rqF "$EARLY" "$HOME_DIR/.omp/agent/sessions" 2>/dev/null; then
        ok "the push cut into the running turn"
      else
        bad "no sign the push interrupted the turn; the tier reads as nextTurn"
      fi
    fi
  fi
fi

# 5 — and the failure is reported rather than passing as a delivery, which is
#     the mode this whole channel is built to avoid.
if wanted 5; then
  step "5. an unreachable session is reported, not assumed delivered"
  node "$WORK/push.mts" "$RUNTIME/todou-omp/nobody.sock" "unreachable" \
    > "$WORK/push-fail.json" 2>&1
  STATUS=$(json "$WORK/push-fail.json" rejected.status)
  if [ "$STATUS" = unreachable ]; then
    ok "reported unreachable"
  else
    bad "reported '${STATUS:-nothing}'; silence here reads as a delivery"
  fi
fi

# 6 — and with no extension the behaviour from before this card is untouched,
#     which is the state every omp that has not run the install is in.
if wanted 6; then
  step "6. an omp without the extension still resolves a session"
  if need_model; then
    omp_run bare "node $WORK/detect.mts > $WORK/bare.json" --no-extensions
    if [ -s "$WORK/bare.json" ]; then
      AGENT=$(json "$WORK/bare.json" detected.agent)
      ID=$(json "$WORK/bare.json" detected.session_id)
      STATE=$(json "$WORK/bare.json" state_path)
      [ -z "$STATE" ] || bad "the extension published a record with --no-extensions"
      if [ "$AGENT" = omp ] && [ -n "$ID" ]; then
        ok "the scan still answers ($ID)"
      else
        bad "reported agent '$AGENT', session '${ID:-none}'"
      fi
      # With no record to check the answer against, the descriptor is the only
      # thing separating an exact answer from the newest file in the project —
      # and this is the configuration where that is all todou has (T-310).
      COUNT=$(json "$WORK/bare.json" host.open_logs)
      HELD=$(json "$WORK/bare.json" host.open_log)
      # omp names the file after the session, so the path is enough to say the
      # id came out of the log omp is writing rather than off the top of a
      # recency sort that happened to agree.
      case "${ID:+$HELD}" in
        *"$ID"*) NAMED=yes ;;
        *) NAMED=no ;;
      esac
      if [ "$COUNT" = 1 ] && [ "$NAMED" = yes ]; then
        ok "and it came from the held descriptor, not from recency"
      else
        bad "expected one held log naming ${ID:-the session}, got ${COUNT:-unreadable}: '${HELD:-none}'"
      fi
    else
      bad "the probe produced nothing; see $WORK/bare.omp.log"
    fi
  fi
fi

# 7 — the window this card is about. A session that has not taken a turn has no
#     log on disk and therefore no descriptor to hold: what can answer here is
#     the record, and behind it the terminal breadcrumb (T-318) — while the
#     variable naming the record does not reach here either.
#     Driven through `!`, omp's direct shell invoke: the one path into a session
#     that runs without a turn, which is also why this check needs no model.
if wanted 7; then
  step "7. a session answers before its first turn"
  if ! command -v script >/dev/null; then
    skip "needs script(1) to give omp a pty"
  else
    SESSIONS="$HOME_DIR/.omp/agent/sessions"
    # Everything is captured from inside the one `!` invocation, at the moment
    # the probe runs: a sampler from outside could only say the window existed
    # at some point, and the record is deleted on shutdown so afterwards is too
    # late to read it. Both `TODOU_SMOKE_EMPTY_*` are passed explicitly because
    # omp curates the environment it hands a `!` shell, and whether a test-only
    # variable survives that is not something this check should depend on.
    # XDG_RUNTIME_DIR deliberately is *not* passed: whether it arrives is part
    # of what is under test.
    cat > "$WORK/blind.sh" <<BLIND
#!/bin/sh
# Wait for the record rather than sleeping a guessed amount: it appears a few
# seconds into startup, and the assertion that follows it — that no log exists
# — is only meaningful once the session it belongs to has begun.
i=0
while [ "\$i" -lt 60 ]; do
  set -- "$RUNTIME"/todou-omp/*.json
  [ -f "\$1" ] && break
  i=\$((i + 1))
  sleep 0.5
done
# The newest record, not the first the glob offers: earlier checks in a full
# run leave the directory behind them, and pid order is not run order.
ls -t "$RUNTIME"/todou-omp/*.json 2>/dev/null | head -1 |
  xargs -r cat > "$WORK/blind.record" 2>/dev/null
# Whether *this session's* log exists — not whether any log does. Earlier
# checks share this home and have already written seven of their own, so a
# count would say the window had closed when it had not.
SESSION_LOG=\$(grep -o '"session_file":"[^"]*"' "$WORK/blind.record" |
  head -1 | cut -d'"' -f4)
if [ -n "\$SESSION_LOG" ] && [ -e "\$SESSION_LOG" ]; then
  echo present > "$WORK/blind.logstate"
else
  echo absent > "$WORK/blind.logstate"
fi
TODOU_SMOKE_EMPTY_RUNTIME="$EMPTY_RUNTIME" TODOU_SMOKE_EMPTY_AGENT="$EMPTY_AGENT" \
  node "$WORK/detect.mts" > "$WORK/blind.json" 2>"$WORK/blind.err"
BLIND
    MODEL_FLAG=""
    [ -n "${TODOU_SMOKE_OMP_MODEL:-}" ] &&
      MODEL_FLAG="--model '$TODOU_SMOKE_OMP_MODEL'"
    {
      sleep 12
      printf '!sh %s\r' "$WORK/blind.sh"
      sleep 20
      printf '/exit\r'
      sleep 3
    } | omp_pty "$WORK/blind.omp.log" "omp --cwd '$PROJECT' --no-title $MODEL_FLAG"
    pty_ended "${PIPESTATUS[1]}" "$WORK/blind.omp.log"

    LOGSTATE=$(cat "$WORK/blind.logstate" 2>/dev/null)
    RECORD_ID=$(grep -o '"session_id":"[^"]*"' "$WORK/blind.record" 2>/dev/null |
      head -1 | cut -d'"' -f4)
    RECORD_PID=$(grep -o '"pid":[0-9]*' "$WORK/blind.record" 2>/dev/null |
      head -1 | cut -d: -f2)

    # The precondition first. Without it a future omp that creates its log
    # eagerly would turn every assertion below into a test of the descriptor
    # path, passing while proving nothing about this card.
    #
    # `blind.sh` writes the log state whatever it finds, so its absence means
    # the `!` line was typed and never ran — the keystrokes went somewhere
    # else, and the record omp may well have published is beside the point.
    if [ -z "$LOGSTATE" ]; then
      bad "omp never ran the \`!\` invoke; see $WORK/blind.omp.log"
    elif [ -z "$RECORD_ID" ]; then
      bad "no record was published; see $WORK/blind.omp.log"
    elif [ "$LOGSTATE" = "absent" ]; then
      ok "the window is real: a record and no log for it yet ($RECORD_ID)"
    else
      bad "omp had already written this session's log: the window has moved, and the checks below no longer test it"
    fi

    if [ -s "$WORK/blind.json" ]; then
      DETECTED=$(json "$WORK/blind.json" detected.session_id)
      SCANNED=$(json "$WORK/blind.json" scanned.session_id)
      UNSOURCED=$(json "$WORK/blind.json" unsourced.session_id)
      UNSOURCED_AGENT=$(json "$WORK/blind.json" unsourced.agent)
      HOSTPID=$(json "$WORK/blind.json" host.pid)
      OPENLOGS=$(json "$WORK/blind.json" host.open_logs)
      if [ -n "$RECORD_ID" ] && [ "$DETECTED" = "$RECORD_ID" ]; then
        ok "todou reports it from a direct-shell invoke ($DETECTED)"
      else
        bad "expected $RECORD_ID from a direct-shell invoke, got ${DETECTED:-nothing}"
      fi
      # omp's half of the breadcrumb, which nothing else here can reach: the
      # cases in `test/harness/omp.test.ts` write the breadcrumbs they read, so
      # they pin how one is parsed and can never say whether omp still drops
      # one at this moment, in this shape, naming a log that does not exist
      # yet. Against `RECORD_ID`, which `blind.sh` read off disk, and not
      # against `DETECTED` — two answers out of one probe agreeing says
      # nothing. The emptiness guard is not spare: two blanks compare equal.
      if [ -n "$RECORD_ID" ] && [ "$SCANNED" = "$RECORD_ID" ]; then
        ok "and the breadcrumb answers with the same session, record out of reach ($SCANNED)"
      else
        bad "expected $RECORD_ID from the breadcrumb, got ${SCANNED:-nothing}"
      fi
      # And that the answer above came from the layer this names. Moving the
      # agent directory takes `sessions/` and `terminal-sessions/` with it, so
      # with the record already withheld nothing todou reads is left standing.
      # A layer that answers from somewhere else — a cwd guess, a mtime guess —
      # fails here, which is the whole of what the assertion above would
      # otherwise let through.
      #
      # The agent is the half that can fail on a broken probe: an answer that
      # never reached the detector has no session in it either. The probe
      # stringified unawaited promises once, and this line stayed green beside
      # the four assertions they failed (T-955).
      if [ "$UNSOURCED_AGENT" != omp ]; then
        bad "with every source withheld the detector answered agent '${UNSOURCED_AGENT:-none}', not omp"
      elif [ -z "$UNSOURCED" ]; then
        ok "and with the agent directory out of reach too, nothing answers at all"
      else
        bad "something still answered $UNSOURCED with every source withheld"
      fi
      if [ "$OPENLOGS" = "0" ]; then
        ok "the descriptor path was blind, as the window requires"
      else
        bad "expected no held log, got ${OPENLOGS:-unreadable}"
      fi
      if [ -n "$RECORD_PID" ] && [ "$HOSTPID" = "$RECORD_PID" ]; then
        ok "and the host is the omp that published it (pid $HOSTPID)"
      else
        bad "expected host pid $RECORD_PID, got ${HOSTPID:-none}"
      fi
    else
      bad "the probe produced nothing; see $WORK/blind.err and $WORK/blind.omp.log"
    fi
  fi
fi

# 8 — the watch tool the extension registers (T-357). The unit tests drive a
#     fake `pi`; whether omp really mounts a `discoverable` extension tool the
#     way the extension's record says is omp's half, and this is the only
#     check that exercises it. Before omp 19.1 the mount is a device under
#     `xd://`, and the model has to read the device itself — telling it to run
#     a shell command would reach the shell's `read` builtin instead, which is
#     exactly what the first version of this check did. From 19.1 the mount is
#     a command in the bash tool, so there the shell is the way in (T-943).
if wanted 8; then
  OMP_VERSION=$(omp --version 2>/dev/null)
  if [[ "$OMP_VERSION" =~ ([0-9]+)\.([0-9]+) ]] &&
    { [ "${BASH_REMATCH[1]}" -gt 19 ] ||
      { [ "${BASH_REMATCH[1]}" -eq 19 ] && [ "${BASH_REMATCH[2]}" -ge 1 ]; }; }; then
    step "8. the todou_watch tool is a command in the bash tool ($OMP_VERSION)"
    if need_model; then
      omp_env omp -p --auto-approve --no-title --cwd "$PROJECT" \
        --model "$TODOU_SMOKE_OMP_MODEL" \
        "Run exactly this in your bash tool: todou_watch --help — then paste everything it printed." \
        > "$WORK/tool.omp.log" 2>&1
      if grep -q "todou_watch" "$WORK/tool.omp.log" &&
        grep -q "Usage:" "$WORK/tool.omp.log"; then
        ok "todou_watch --help answers with the tool's documentation"
      else
        bad "the command did not answer; see $WORK/tool.omp.log"
      fi
    fi
  else
    step "8. the todou_watch tool is mounted under xd:// ($OMP_VERSION)"
    if need_model; then
      omp_env omp -p --auto-approve --no-title --cwd "$PROJECT" \
        --model "$TODOU_SMOKE_OMP_MODEL" \
        "Do not run a shell command. Use your own read tool on the internal URL xd://todou_watch and paste everything it returns." \
        > "$WORK/tool.omp.log" 2>&1
      if grep -q "todou_watch" "$WORK/tool.omp.log" &&
        grep -q "type Args" "$WORK/tool.omp.log"; then
        ok "xd://todou_watch answers with the tool's documentation"
      else
        bad "the device did not answer; see $WORK/tool.omp.log"
      fi
    fi
  fi
fi

# 9 — `/todou` itself, which no model is involved in: omp matches a slash
#     command inside `prompt()` and returns before a turn begins. Both defects
#     T-396 fixed were invisible to the 31 unit cases, because the fake `pi`
#     they drive was written from the same guess the extension was — only omp
#     can contradict that guess, and here it costs no tokens and about half a
#     minute, nearly all of it the sleeps below rather than omp.
#
#     Two independent failures, so two assertions, plus a third for the one
#     way a completion item can be the right shape and still be wrong. The
#     command is dispatched as `handler(args, ctx)`; a callback under any
#     other name leaves omp printing one error line and doing nothing.
#     Separately, omp reads `item.value` off the selected completion on every
#     keystroke, unguarded and outside every try/catch; an item without it
#     takes the whole session down. And `value` replaces the argument text
#     wholesale, so what it ends with decides where the next argument begins.
if wanted 9; then
  step "9. /todou runs, and its completion does not kill the session"
  if ! command -v script >/dev/null; then
    skip "needs script(1) to give omp a pty"
  else
    MODEL_FLAG=""
    [ -n "${TODOU_SMOKE_OMP_MODEL:-}" ] &&
      MODEL_FLAG="--model '$TODOU_SMOKE_OMP_MODEL'"
    {
      sleep 12
      printf '/todou\r'
      sleep 4
      # No carriage return after this one, on purpose: the completion popup
      # has to be open with our item selected, and it is the *next* keystroke
      # that carries that item into omp's input handler. Submitting here
      # closes the popup, and the second assertion could never fail again.
      printf '/todou '
      sleep 3
      printf 's'
      sleep 3
      printf '\r'
      sleep 3
      printf '/exit\r'
      sleep 3
    } | omp_pty "$WORK/command.omp.log" \
      "omp --cwd '$PROJECT' --no-title --no-session $MODEL_FLAG"
    pty_ended "${PIPESTATUS[1]}" "$WORK/command.omp.log"

    # Both assertions carry a positive half, and it is the half that matters:
    # an extension that failed to load registers no `/todou` at all, and then
    # every negative half below passes on a session where nothing was tested.
    # In the TUI the error reads `Extension "command:todou" error: …` (print
    # mode spells it `Extension error (command:todou): …`), and the message
    # wraps right after it, so the prefix is the whole grep target.
    if grep -q "todou is not following anything in this session" \
      "$WORK/command.omp.log"; then
      if grep -q 'Extension "command:todou" error' "$WORK/command.omp.log"; then
        bad "/todou answered but omp still reported the command as failed"
      else
        ok "/todou ran and answered from its handler"
      fi
    else
      bad "/todou printed nothing; see $WORK/command.omp.log"
    fi

    if grep -q "stop every watch, or one by id" "$WORK/command.omp.log"; then
      if grep -q "Uncaught Exception" "$WORK/command.omp.log"; then
        bad "the completion popup opened and the keystroke after it killed omp"
      else
        ok "the completion item survived a keystroke on top of it"
      fi
    else
      bad "the completion popup never offered our item; see $WORK/command.omp.log"
    fi

    # A `value` of the right shape can still be the wrong string, and the two
    # assertions above pass on either. The evidence for the trailing space is
    # already in this log: the `\r` above accepts the completion rather than
    # submitting it, so the composer holds `/todou stop ` and the `/exit`
    # typed next arrives as a second argument — which is what the line below
    # is answering. Without the space the composer holds `/todou stop/exit`,
    # one argument that is not `stop`, and the list branch answers instead.
    # Unit cases pin that space too, but only omp can say it still applies
    # `value` the way we think it does.
    if grep -q 'no watch called "/exit"' "$WORK/command.omp.log"; then
      ok "the accepted completion left a space before the next argument"
    else
      bad "the completion's value ran into the argument after it; see $WORK/command.omp.log"
    fi
  fi
fi

printf '\n'
if [ "$FAILURES" -gt 0 ]; then
  echo "$FAILURES check(s) failed; scratch tree kept at $WORK"
  # The logs and probe output are worth keeping; the sockets under the runtime
  # directory are not, and leaving them behind would grow one stale directory
  # per failed run in a place nothing cleans.
  trap 'rm -rf "$RUNTIME"' EXIT
  exit 1
fi
[ "$SKIPS" -gt 0 ] && echo "$SKIPS check(s) skipped"
echo "omp integration smoke passed"
