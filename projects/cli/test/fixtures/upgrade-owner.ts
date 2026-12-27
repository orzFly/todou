// `todou upgrade` as a process of its own, installed at the path it is given.
import { dispatch } from "../../src/cli.ts";

const [path = "", ...argv] = process.argv.slice(2);
void dispatch("v0.6.0", ["upgrade", ...argv], {
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  colorDepth: 1,
  env: process.env,
  cwd: process.cwd(),
  upgrade: {
    install: {
      kind: "binary",
      path,
      artifact: "todou-linux-amd64",
      platform: "linux",
    },
    currentVersion: "v0.6.0",
  },
}).then((code) => {
  process.exitCode = code;
});
