import { type ChildProcess, spawn } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const owner = fileURLToPath(
  new URL("./fixtures/upgrade-owner.ts", import.meta.url),
);

// Every case starts a CLI process, which a busy machine is slow to do.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let server: Server;
let origin: string;
const running = new Set<ChildProcess>();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "todou-upgrade-process-"));
  // A build whose download stops half way.
  server = createServer((req, res) => {
    if (req.url === "/api/cli") {
      const artifact = {
        name: "todou-linux-amd64",
        os: "linux",
        arch: "amd64",
        kind: "binary",
        size: 2000,
        sha256: "d".repeat(64),
        url: "/api/cli/todou-linux-amd64",
      };
      res.end(JSON.stringify({ version: "v0.7.0", artifacts: [artifact] }));
    } else {
      res.writeHead(200, { "content-length": 2000 });
      res.write(Buffer.alloc(1000));
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  for (const child of running) child.kill("SIGKILL");
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

function upgrade(dir: string) {
  const child = spawn(
    process.execPath,
    [owner, join(dir, "todou"), "--from", "server", "--yes"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: join(root, "home"),
        TODOU_SERVER: origin,
        // GitHub is asked as well, and has no part in this.
        HTTPS_PROXY: "http://127.0.0.1:1",
      },
      stdio: "ignore",
    },
  );
  running.add(child);
  return {
    child,
    ended: new Promise((resolve) => {
      child.on("close", (code, signal) => {
        running.delete(child);
        resolve(signal ?? code);
      });
    }),
  };
}

const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000 });

/** Half of the new build is on the disk. */
async function halfWay(dir: string): Promise<string> {
  const beside = () => readdirSync(dir).filter((name) => name !== "todou");
  await until(() => {
    const [file = ""] = beside();
    expect(beside()).toHaveLength(1);
    expect(statSync(join(dir, file)).size).toBe(1000);
  });
  return beside()[0] as string;
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  it.skipIf(process.platform === "win32").concurrent(
    `${signal} half way through a download leaves only the program`,
    async () => {
      const dir = mkdtempSync(join(root, "bin-"));
      writeFileSync(join(dir, "todou"), "old");
      const { child, ended } = upgrade(dir);
      await halfWay(dir);
      child.kill(signal);
      expect(await ended).toBe(signal);
      expect(readdirSync(dir)).toEqual(["todou"]);
      expect(readFileSync(join(dir, "todou"), "utf8")).toBe("old");
    },
  );
}

it.skipIf(process.platform === "win32").concurrent(
  "what SIGKILL leaves goes with the next upgrade, and a running one's stays",
  async () => {
    const dir = mkdtempSync(join(root, "bin-"));
    writeFileSync(join(dir, "todou"), "old");
    const killed = upgrade(dir);
    const left = await halfWay(dir);
    killed.child.kill("SIGKILL");
    await killed.ended;
    expect(readdirSync(dir)).toContain(left);

    const second = upgrade(dir);
    await until(() => expect(readdirSync(dir)).not.toContain(left));
    const its = await halfWay(dir);
    const third = upgrade(dir);
    await until(() => expect(readdirSync(dir)).toHaveLength(3));
    expect(readdirSync(dir)).toContain(its);
    third.child.kill("SIGTERM");
    await third.ended;
    expect(readdirSync(dir).sort()).toEqual([its, "todou"]);
    second.child.kill("SIGTERM");
    await second.ended;
    expect(readdirSync(dir)).toEqual(["todou"]);
  },
);
