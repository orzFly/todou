/**
 * A place among the runs of the whole machine, and the promise that nothing a
 * run started outlives it.
 *
 * Both are one child process, the keeper: a shell that holds one of the lock
 * files and is told the process groups the run starts. It reads its stdin
 * until that closes, which happens however this process ends, SIGKILL
 * included, then ends every group, removes the run's directory and lets the
 * lock go, in that order.
 */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Runs at once on the machine, whichever worktree each was started from. */
const PLACES = 2;
const LEAST_GB = 8;
/** What the keeper of a lock ends with when another run has it. */
const TAKEN = 75;

const KEEPER = `
exec 9>"$1"
flock -n 9 || exit ${TAKEN}
echo ready
groups=""
while read -r line; do groups="$groups $line"; done
[ -z "$groups" ] || for signal in TERM KILL; do
  for g in $groups; do kill -$signal -- -$g 2>/dev/null; done
  for i in 1 2 3 4 5 6 7 8 9 10; do
    left=""
    for g in $groups; do kill -0 -- -$g 2>/dev/null && left="$left $g"; done
    [ -z "$left" ] && break
    sleep 0.3
  done
  [ -z "$left" ] && break
done
rm -rf -- "$2"
`;

/** A keeper on the lock, or null where another run has it. */
function keep(lock, dir) {
  const child = spawn("sh", ["-c", KEEPER, "look-compare", lock, dir], {
    // A session of its own: a Ctrl-C in the terminal is not meant for it.
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  return new Promise((done, fail) => {
    child.once("error", fail);
    child.stdout.once("data", () => done(child));
    child.once("exit", (code) =>
      code === TAKEN
        ? done(null)
        : fail(new Error(`the keeper of ${lock} ended with ${code}`)),
    );
  });
}

/**
 * Waits for a place, for `minutes` at most, and throws NoRoom if none came.
 * `adopt` hands the keeper a detached child; `end` ends them all and resolves
 * once they are gone and `dir` with them.
 */
export async function takeTurn({ root, dir, minutes, say }) {
  const common = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  const until = Date.now() + minutes * 60_000;
  let child = null;
  for (let tries = 0; child === null; tries++) {
    for (let i = 1; i <= PLACES && child === null; i++) {
      child = await keep(join(common, `todou-look-compare-${i}.lock`), dir);
    }
    if (child !== null) break;
    if (Date.now() > until) throw new NoRoom("no turn came");
    if (tries % 60 === 0) say(`waiting: ${PLACES} other runs are going`);
    await sleep(5_000);
  }
  let ending = null;
  return {
    adopt: (started) => child.stdin.write(`${started.pid}\n`),
    end: () => {
      ending ??= new Promise((done) => {
        child.once("exit", done);
        child.stdin.end();
      });
      return ending;
    },
  };
}

const availableGb = () =>
  Number(
    /^MemAvailable:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))[1],
  ) / 1_048_576;

/** Nothing to do with the builds: the machine had no room for the run. */
export class NoRoom extends Error {}

const MEMORY_WITHIN_MS = 40 * 60_000;

/** Waits until the machine has memory to spare; throws NoRoom if it never has. */
export async function waitForMemory(say) {
  const until = Date.now() + MEMORY_WITHIN_MS;
  for (let tries = 0; availableGb() < LEAST_GB; tries++) {
    if (Date.now() > until) throw new NoRoom("no memory came");
    if (tries % 60 === 0) {
      say(`waiting: ${availableGb().toFixed(1)} GB free of ${LEAST_GB}`);
    }
    await sleep(5_000);
  }
}
