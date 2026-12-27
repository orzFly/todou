import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { binaryArtifact, detectInstall } from "../src/upgrade/install-form.ts";
import { reserve, type SwapIo, swap, sweep } from "../src/upgrade/replace.ts";

describe("detectInstall", () => {
  const deno = (os: string, arch: string, standalone: boolean) => ({
    execPath: () => "/opt/todou/todou",
    build: { os, arch, standalone },
  });
  const id = async (p: string) => p;

  it("a compiled binary replaces its own executable, with the matching artifact", async () => {
    expect(
      await detectInstall({
        deno: deno("linux", "aarch64", true),
        buildVersion: "v0.7.0",
        script: "/opt/todou/todou",
        execPath: "/opt/todou/todou",
        platform: "linux",
        realpath: id,
      }),
    ).toEqual({
      kind: "binary",
      path: "/opt/todou/todou",
      artifact: "todou-linux-arm64",
      platform: "linux",
    });
  });

  it("todou.cjs replaces the script, run again by the runtime running it", async () => {
    const node = await detectInstall({
      deno: undefined,
      buildVersion: "v0.7.0",
      script: "/home/todou/bin/todou.cjs",
      execPath: "/usr/bin/node",
      platform: "linux",
      realpath: id,
    });
    expect(node).toMatchObject({
      kind: "script",
      path: "/home/todou/bin/todou.cjs",
      runner: ["/usr/bin/node"],
    });
    const underDeno = await detectInstall({
      deno: deno("linux", "x86_64", false),
      buildVersion: "v0.7.0",
      script: "/home/todou/bin/todou.cjs",
      execPath: "/usr/bin/deno",
      platform: "linux",
      realpath: id,
    });
    expect(underDeno).toMatchObject({
      kind: "script",
      runner: ["/usr/bin/deno", "run", "--allow-all"],
    });
  });

  it("nix (deno running a store path) and a source checkout are refused", async () => {
    expect(
      await detectInstall({
        deno: deno("linux", "x86_64", false),
        buildVersion: "0.6.5-g2cc59bb",
        script: "/nix/store/abc-todou-cli-cjs/lib/todou/todou.cjs",
        execPath: "/nix/store/def-deno/bin/deno",
        platform: "linux",
        realpath: id,
      }),
    ).toMatchObject({ kind: "refused", hint: "upgrade it through nix" });
    expect(
      await detectInstall({
        deno: undefined,
        buildVersion: null,
        script: "/src/todou/projects/cli/src/index.ts",
        execPath: "/usr/bin/node",
        platform: "linux",
        realpath: id,
      }),
    ).toMatchObject({
      kind: "refused",
      reason: "this todou runs from a source checkout",
    });
  });

  it("a symlinked install replaces the file the link points at", async () => {
    // Resolved up front: `detectInstall` reports the real path, and on macOS
    // the default TMPDIR sits behind the `/var` -> `/private/var` link.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "todou-install-")));
    try {
      mkdirSync(join(dir, "opt"));
      writeFileSync(join(dir, "opt", "todou.cjs"), "x");
      mkdirSync(join(dir, "bin"));
      symlinkSync(join(dir, "opt", "todou.cjs"), join(dir, "bin", "todou"));
      const form = await detectInstall({
        deno: undefined,
        buildVersion: "v0.7.0",
        script: join(dir, "bin", "todou"),
        execPath: "/usr/bin/node",
        platform: "linux",
      });
      expect(form).toMatchObject({ path: join(dir, "opt", "todou.cjs") });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a neko executable replaces its own file, named by platform and arch", async () => {
    const neko = (platform: NodeJS.Platform, arch: string) =>
      detectInstall({
        deno: undefined,
        neko: { exePath: "/opt/todou/todou" },
        buildVersion: "v0.7.0",
        script: "/opt/todou/todou",
        execPath: "/opt/todou/todou",
        platform,
        arch,
        realpath: id,
      });
    expect(await neko("linux", "x64")).toEqual({
      kind: "binary",
      path: "/opt/todou/todou",
      artifact: "todou-linux-amd64",
      platform: "linux",
    });
    expect(await neko("darwin", "arm64")).toMatchObject({
      kind: "binary",
      artifact: "todou-macos-arm64",
    });
    expect(await neko("win32", "x64")).toMatchObject({
      kind: "binary",
      artifact: "todou-windows-amd64.exe",
    });
    expect(await neko("freebsd", "x64")).toMatchObject({
      kind: "binary",
      artifact: null,
    });
  });

  it("names the artifacts build-cli-neko.sh builds, and nothing it does not", () => {
    expect(binaryArtifact("linux", "x86_64")).toBe("todou-linux-amd64");
    expect(binaryArtifact("linux", "arm64")).toBe("todou-linux-arm64");
    expect(binaryArtifact("darwin", "aarch64")).toBe("todou-macos-arm64");
    expect(binaryArtifact("darwin", "x86_64")).toBe("todou-macos-amd64");
    expect(binaryArtifact("darwin", "x64")).toBe("todou-macos-amd64");
    expect(binaryArtifact("windows", "x86_64")).toBe("todou-windows-amd64.exe");
    expect(binaryArtifact("win32", "arm64")).toBe("todou-windows-arm64.exe");
    expect(binaryArtifact("linux", "ia32")).toBeNull();
    expect(binaryArtifact("linux", "constructor")).toBeNull();
  });
});

describe("swap", () => {
  let dir: string;
  let target: string;
  let tmp: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "todou-swap-"));
    target = join(dir, "todou.exe");
    tmp = join(dir, ".todou.exe.upgrade-1.exe");
    writeFileSync(target, "old");
    writeFileSync(tmp, "new");
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /**
   * Real files, with Windows' one rule layered on: a running executable can
   * be renamed but not replaced or deleted.
   */
  async function windowsIo(over: Partial<SwapIo> = {}) {
    const fsp = await import("node:fs/promises");
    const log: string[] = [];
    const running = new Set([target]);
    const io: SwapIo = {
      stat: fsp.stat,
      chmod: fsp.chmod,
      rename: async (from, to) => {
        log.push(
          `rename ${String(from).slice(dir.length + 1)} -> ${String(to).slice(dir.length + 1)}`,
        );
        if (running.has(String(to))) {
          throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        }
        await fsp.rename(from, to);
        if (running.delete(String(from))) running.add(String(to));
      },
      unlink: async (path) => {
        log.push(`unlink ${String(path).slice(dir.length + 1)}`);
        if (running.has(String(path))) {
          throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        }
        await fsp.unlink(path);
      },
      ...over,
    } as SwapIo;
    return { io, log };
  }

  it("Windows: the running file steps aside, the new one takes its name, the aside waits", async () => {
    const { io, log } = await windowsIo();
    await swap(tmp, target, "win32", io);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(log[0]).toMatch(
      /^rename todou\.exe -> \.todou\.exe\.old-[0-9a-f]+$/,
    );
    expect(log[1]).toBe("rename .todou.exe.upgrade-1.exe -> todou.exe");
    const aside = readdirSync(dir).filter((n) =>
      n.startsWith(".todou.exe.old-"),
    );
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0] as string), "utf8")).toBe("old");
  });

  it("Windows: a failed second rename puts the old file back", async () => {
    const fsp = await import("node:fs/promises");
    let n = 0;
    const { io } = await windowsIo({
      rename: async (from, to) => {
        n += 1;
        if (n === 2)
          throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        await fsp.rename(from, to);
      },
    });
    await expect(swap(tmp, target, "win32", io)).rejects.toThrow(
      /is not supported/,
    );
    expect(readFileSync(target, "utf8")).toBe("old");
  });

  it("POSIX: one rename over the target", async () => {
    await swap(tmp, target, "linux");
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(dir)).toEqual(["todou.exe"]);
  });
});

describe("sweep", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const HEX = "0123456789ab";
  /** Above every pid there can be. */
  const GONE = 2 ** 30;

  /** What of these is left once an upgrade of `name` has swept. */
  async function left(name: string, files: Record<string, number>) {
    const dir = mkdtempSync(join(tmpdir(), "todou-sweep-"));
    try {
      for (const [file, age] of Object.entries(files)) {
        writeFileSync(join(dir, file), "");
        const at = new Date(Date.now() - age);
        utimesSync(join(dir, file), at, at);
      }
      await sweep(join(dir, name));
      return readdirSync(dir).sort();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("takes the file of an upgrade that is gone, at once", async () => {
    expect(
      await left("todou", { [`.todou.upgrade-${GONE}-${HEX}`]: 0 }),
    ).toEqual([]);
    expect(
      await left("todou.cjs", { [`.todou.cjs.upgrade-${GONE}-${HEX}.cjs`]: 0 }),
    ).toEqual([]);
  });

  it("keeps the file of one that is running", async () => {
    const running = `.todou.upgrade-${process.ppid}-${HEX}`;
    expect(await left("todou", { [running]: DAY / 2 })).toEqual([running]);
  });

  it("keeps a file that does not say whose it is, until it is a day old", async () => {
    const young = `.todou.upgrade-${HEX}`;
    const old = ".todou.upgrade-ba9876543210";
    expect(await left("todou", { [young]: DAY / 2, [old]: DAY * 2 })).toEqual([
      young,
    ]);
  });

  it("takes a file whose pid now belongs to something else, after a day", async () => {
    expect(
      await left("todou", {
        [`.todou.upgrade-${process.ppid}-${HEX}`]: DAY * 2,
      }),
    ).toEqual([]);
  });

  it("takes an executable that stepped aside", async () => {
    expect(await left("todou.exe", { [`.todou.exe.old-${HEX}`]: 0 })).toEqual(
      [],
    );
  });

  it("leaves every other name alone", async () => {
    const others = [
      "todou",
      ".todou.upgrade-notes",
      ".todou.upgrade-",
      `.todou.upgrade-${HEX}0`,
      `.todou.upgrade-${HEX}.bak`,
      `.todou.upgrade-x${GONE}-${HEX}`,
      `.todou.upgrade-${GONE}-${HEX}.cjs`,
      `.todou.cjs.upgrade-${GONE}-${HEX}.cjs`,
      `.todou2.upgrade-${GONE}-${HEX}`,
      `todou.upgrade-${GONE}-${HEX}`,
      ".todou.old-config",
      `.todou.old-${HEX}.bak`,
    ].sort();
    expect(
      await left("todou", Object.fromEntries(others.map((f) => [f, DAY * 9]))),
    ).toEqual(others);
  });

  it("leaves a directory and a link of that name alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "todou-sweep-"));
    try {
      mkdirSync(join(dir, `.todou.upgrade-${GONE}-${HEX}`));
      symlinkSync("todou", join(dir, `.todou.old-${HEX}`));
      const before = readdirSync(dir);
      await sweep(join(dir, "todou"));
      expect(readdirSync(dir)).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a signal", () => {
  let dir: string;
  let target: string;
  let raised: unknown[];
  let listeners: Map<string, (signal: string) => void>;

  // Never `process.emit("SIGTERM")`: that would run vitest's own listeners.
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "todou-signal-"));
    target = join(dir, "todou");
    writeFileSync(target, "old");
    raised = [];
    listeners = new Map();
    vi.spyOn(process, "on").mockImplementation(((
      event: string,
      listener: (signal: string) => void,
    ) => {
      listeners.set(event, listener);
      return process;
    }) as typeof process.on);
    vi.spyOn(process, "off").mockImplementation(((event: string) => {
      listeners.delete(event);
      return process;
    }) as typeof process.off);
    vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      raised.push([signal, readdirSync(dir), listeners.size]);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("takes the new file along before it ends the process", async () => {
    await reserve(target);
    expect(readdirSync(dir)).toHaveLength(2);
    listeners.get("SIGTERM")?.("SIGTERM");
    await expect.poll(() => raised).toEqual([["SIGTERM", ["todou"], 0]]);
  });

  it("keeps the file from being installed once it is ending", async () => {
    const reserved = await reserve(target);
    listeners.get("SIGINT")?.("SIGINT");
    const installed = vi.fn();
    void reserved.install("win32").then(installed, installed);
    await expect.poll(() => raised).toEqual([["SIGINT", ["todou"], 0]]);
    expect(installed).not.toHaveBeenCalled();
    expect(readFileSync(target, "utf8")).toBe("old");
  });

  it("waits for a swap that has begun: there is always a program to start", async () => {
    const fsp = await import("node:fs/promises");
    const reserved = await reserve(target);
    await reserved.handle.write("new");
    let between: () => void = () => {};
    const paused = new Promise<void>((resolve) => {
      between = resolve;
    });
    let renames = 0;
    const swapping = reserved.install("win32", {
      stat: fsp.stat,
      chmod: fsp.chmod,
      unlink: fsp.unlink,
      rename: async (from, to) => {
        renames += 1;
        if (renames === 2) {
          listeners.get("SIGHUP")?.("SIGHUP");
          await paused;
        }
        await fsp.rename(from, to);
      },
    });
    await expect.poll(() => renames).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(raised).toEqual([]);
    between();
    await swapping;
    await expect.poll(() => raised).toEqual([["SIGHUP", ["todou"], 0]]);
    expect(readFileSync(target, "utf8")).toBe("new");
  });

  it("is nobody's business again once the file is released", async () => {
    await (await reserve(target)).release();
    expect(listeners.size).toBe(0);
    expect(readdirSync(dir)).toEqual(["todou"]);
  });
});
