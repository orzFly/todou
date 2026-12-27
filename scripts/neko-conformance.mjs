#!/usr/bin/env node
// Usage: neko-conformance.mjs <neko>
//
// Bundles projects/cli/neko/conformance/run.ts with the neko build's own
// configuration — the flags come from bundle-cli.sh, so the shims under test
// are the ones the executables carry — and runs it on the given neko. The
// same cases run against Node's modules in projects/cli/test/
// neko-conformance.test.ts. esbuild comes from PATH, as in bundle-cli.sh.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [neko] = process.argv.slice(2);
if (neko === undefined) {
  console.error("usage: neko-conformance.mjs <neko>");
  process.exit(2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const flags = execFileSync(
  "bash",
  [join(root, "scripts/bundle-cli.sh"), "--neko-flags", root],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((flag) => flag !== "");

mkdirSync(join(root, ".tmp"), { recursive: true });
const scratch = mkdtempSync(join(root, ".tmp", "neko-conformance-"));
try {
  const bundle = join(scratch, "run.mjs");
  execFileSync(
    "esbuild",
    [
      join(root, "projects/cli/neko/conformance/run.ts"),
      ...flags,
      "--log-level=warning",
      `--outfile=${bundle}`,
    ],
    { stdio: "inherit" },
  );
  // NEKO_HOME keeps `neko run` from creating ~/.neko in the caller's home.
  const result = spawnSync(resolve(neko), ["run", bundle], {
    stdio: "inherit",
    env: { ...process.env, NEKO_HOME: join(scratch, "neko-home") },
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
