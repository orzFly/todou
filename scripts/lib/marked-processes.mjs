/** Reaping the processes a smoke started, by a variable only its run carries. */
import { readdirSync, readFileSync } from "node:fs";

/**
 * SIGKILLs every process whose environment holds `entry` (`NAME=value`).
 *
 * omp >=19 starts its worker daemon in a session of its own and leaves it
 * running after every omp that used it has exited, so no process-group kill
 * reaches it; the environment it inherited is all that still ties it to the
 * run. `entry` has to be unique to one run, a random id, since anything else
 * carrying it is killed too.
 */
export function killMarked(entry) {
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    let environ;
    try {
      environ = readFileSync(`/proc/${pid}/environ`, "utf8");
    } catch {
      continue; // Gone since the listing, or another user's.
    }
    if (!environ.split("\0").includes(entry)) continue;
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
}
