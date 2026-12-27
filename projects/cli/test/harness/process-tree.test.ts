import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectAgentContext,
  detectHarnessId,
} from "../../src/harness/index.ts";
import type { ProcessTreeIo } from "../../src/harness/process-tree.ts";
import { noTree, type Proc, procTree, scratchDir } from "./proc-fixture.ts";
import "../private-files.ts";

/* Only same-uid ancestors are attributable, so fixtures speak as us. */
const UID = process.getuid?.() ?? 0;

const CLAUDE = { CLAUDECODE: "1" };
const CODEX = { CODEX_THREAD_ID: "00000000-0000-7000-8000-000000000001" };
const PI = { PI_CODING_AGENT: "true" };
const HERMES = { HERMES_REAL_HOME: "/home/todou" };
/* omp sets the claude-code marker too, so its shells always carry both. */
const OMP = { OMPCODE: "1", CLAUDECODE: "1" };

/* ------------------------------------------------------------- macOS */

function psTree(procs: Proc[]): {
  io: Partial<ProcessTreeIo>;
  calls: () => number;
} {
  let calls = 0;
  const ps = async (args: readonly string[]): Promise<string> => {
    calls++;
    if (args[0] === "-Ao") {
      return procs
        .map((p) => `  ${p.pid} ${p.ppid} ${p.uid ?? UID}`)
        .join("\n");
    }
    const wanted = new Set(
      (args[args.length - 1] as string).split(",").map(Number),
    );
    return procs
      .filter((p) => wanted.has(p.pid))
      .map((p) =>
        [
          p.pid,
          ...(p.argv ?? ["proc"]),
          ...Object.entries(p.env ?? {}).map(([k, v]) => `${k}=${v}`),
        ].join(" "),
      )
      .join("\n");
  };
  return {
    io: { platform: "darwin", startPid: procs[0]?.pid ?? 1, ps },
    calls: () => calls,
  };
}

describe("process-tree arbitration", () => {
  it("picks the inner harness when claude code launched codex", async () => {
    // The shell codex spawned carries both; codex itself carries only what it
    // inherited, which is what marks it as the one that introduced the rest.
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 102, env: { ...CLAUDE } },
      { pid: 102, ppid: 103, env: { ...CLAUDE } },
      { pid: 103, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe("codex");
  });

  it("picks the inner harness when codex launched claude code", async () => {
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 102, env: { ...CODEX } },
      { pid: 102, ppid: 103, env: { ...CODEX } },
      { pid: 103, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe(
      "claude-code",
    );
  });

  it("picks pi over the claude code session that launched it", async () => {
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...PI } },
      { pid: 101, ppid: 102, env: { ...CLAUDE } },
      { pid: 102, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...PI }, io)).toBe("pi");
  });

  it("picks hermes over the claude code session it spawned from", async () => {
    // The registry puts hermes last, so this can only come from the tree.
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...HERMES } },
      { pid: 101, ppid: 102, env: { ...CLAUDE } },
      { pid: 102, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...HERMES }, io)).toBe(
      "hermes-agent",
    );
  });

  it("picks omp over the claude code session that launched it", async () => {
    // omp inherits CLAUDECODE from the claude that spawned it and sets it
    // again for its own shells, so only the tree separates the two.
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...OMP } },
      { pid: 101, ppid: 102, env: { ...CLAUDE } },
      { pid: 102, ppid: 103, env: { ...CLAUDE } },
      { pid: 103, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...OMP }, io)).toBe("omp");
  });

  it("picks claude code over the omp session that launched it", async () => {
    // Here CLAUDECODE is introduced twice over — by omp at the bottom and by
    // claude in the middle — and the nearer one is what we are running under.
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...OMP } },
      { pid: 101, ppid: 102, env: { OMPCODE: "1" } },
      { pid: 102, ppid: 103, env: { OMPCODE: "1" } },
      { pid: 103, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...OMP }, io)).toBe("claude-code");
  });

  it("gives omp the equal-depth tie its double marker creates", async () => {
    // One process introduced both markers, and only omp does that — so this
    // is the case the registry order exists to settle, and it settles it the
    // one way that can be right (T-109).
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...OMP } },
      { pid: 101, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...OMP }, io)).toBe("omp");
    expect(await detectHarnessId({ ...OMP }, noTree())).toBe("omp");
  });

  it("reads a ppid past a comm holding spaces and parentheses", async () => {
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX }, comm: "we (ird) p" },
      { pid: 101, ppid: 0, env: { ...CLAUDE } },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe("codex");
  });

  it("falls back to the registry order with no process tree", async () => {
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, noTree())).toBe(
      "claude-code",
    );
  });

  it("falls back to the registry order on an unreadable ancestor", async () => {
    // The chain ends at the process whose environ cannot be read, leaving
    // both markers unattributed rather than half-attributed.
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 999, env: { ...CLAUDE, ...CODEX } },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe(
      "claude-code",
    );
  });

  it("falls back to the registry order when nothing is attributable", async () => {
    // Every visible ancestor carries both markers: they were introduced
    // outside the chain — a container boundary, or a permanent export.
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 0, env: { ...CLAUDE, ...CODEX } },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe(
      "claude-code",
    );
  });

  it("falls back to the registry order when two hosts sit at one depth", async () => {
    const io = procTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe(
      "claude-code",
    );
  });

  it("stops at a depth limit instead of following a cycle", async () => {
    const procs: Proc[] = [];
    for (let i = 0; i < 40; i++) {
      procs.push({
        pid: 100 + i,
        ppid: 101 + i,
        env: { ...CLAUDE, ...CODEX },
      });
    }
    // The only ancestor lacking a marker sits below the cap, so neither
    // harness is attributable and the order decides.
    procs.push({ pid: 140, ppid: 0, env: {} });
    expect(
      await detectHarnessId({ ...CLAUDE, ...CODEX }, procTree(procs)),
    ).toBe("claude-code");
  });

  it("reads no process tree on any platform without one", async () => {
    const { io, calls } = psTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 0, env: { ...CLAUDE } },
    ]);
    expect(
      await detectHarnessId(
        { ...CLAUDE, ...CODEX },
        { ...io, platform: "win32" },
      ),
    ).toBe("claude-code");
    expect(calls()).toBe(0);
  });
});

describe("process-tree cost", () => {
  const chain = (): Proc[] => [
    { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
    { pid: 101, ppid: 102, env: { ...CLAUDE } },
    { pid: 102, ppid: 0, env: {} },
  ];

  /*
   * Where a harness extension publishes what session it is in. Selection looks
   * here when nothing matched on the environment, so every assertion below
   * about spending nothing needs the directory to be empty — left unset it
   * would resolve to $TMPDIR and pick up whatever a real omp on the machine
   * running the suite had written.
   */
  const NO_RUNTIME = { XDG_RUNTIME_DIR: scratchDir("todou-noruntime-") };

  it("reads nothing at all outside every harness", async () => {
    const { io, calls } = psTree(chain());
    expect(await detectHarnessId(NO_RUNTIME, io)).toBeNull();
    expect(calls()).toBe(0);
  });

  it("reads nothing when a single harness signals", async () => {
    const { io, calls } = psTree(chain());
    expect(await detectHarnessId({ ...CLAUDE, ...NO_RUNTIME }, io)).toBe(
      "claude-code",
    );
    expect(calls()).toBe(0);
  });

  it("spends exactly two ps calls to break a tie", async () => {
    const { io, calls } = psTree(chain());
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe("codex");
    expect(calls()).toBe(2);
  });

  it("does not cache an injected tree across calls", async () => {
    const { io, calls } = psTree(chain());
    await detectHarnessId({ ...CLAUDE, ...CODEX }, io);
    await detectHarnessId({ ...CLAUDE, ...CODEX }, io);
    expect(calls()).toBe(4);
  });

  it("stops the chain at a uid that is not ours", async () => {
    const { io } = psTree([
      { pid: 100, ppid: 101, env: { ...CLAUDE, ...CODEX } },
      { pid: 101, ppid: 102, uid: UID + 1, env: { ...CLAUDE } },
      { pid: 102, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe(
      "claude-code",
    );
  });

  /*
   * Matching published records needs the chain but nothing off it, so it pays
   * for the process table and not for the second `ps` that reads every
   * ancestor's environment. Our own pid stands in for the publisher because a
   * record is only believed while the process it names is alive.
   */
  it("spends one ps call, not two, to match a published record", async () => {
    const runtime = scratchDir("todou-runtime-");
    const dir = join(runtime, "todou-omp");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${process.pid}.json`),
      JSON.stringify({
        v: 1,
        pid: process.pid,
        agent: "omp",
        session_id: "01900000-0000-7000-8000-000000000001",
      }),
    );
    const { io, calls } = psTree([
      { pid: 100, ppid: process.pid, env: {} },
      { pid: process.pid, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId({ XDG_RUNTIME_DIR: runtime }, io)).toBe("omp");
    expect(calls()).toBe(1);
  });
});

describe("macOS ps parsing", () => {
  it("keeps markers straight when a value holds spaces", async () => {
    // `ps -E` prints argv and the environment run together, and a value with
    // spaces is split across tokens — as SSH_CLIENT always is.
    const { io } = psTree([
      {
        pid: 100,
        ppid: 101,
        argv: ["/bin/zsh", "-c", "todou whoami"],
        env: {
          SSH_CLIENT: "203.0.113.1 60020 22",
          ...CLAUDE,
          ...CODEX,
          LANG: "en_US.UTF-8",
        },
      },
      {
        pid: 101,
        ppid: 0,
        argv: ["/opt/harness/bin/codex"],
        env: { SSH_CLIENT: "203.0.113.1 60020 22", ...CLAUDE },
      },
    ]);
    expect(await detectHarnessId({ ...CLAUDE, ...CODEX }, io)).toBe("codex");
  });

  it("carries the host argv through to a detector", async () => {
    const home = scratchDir("todou-pt-home-");
    const flat = scratchDir("todou-pt-flat-");
    const project = scratchDir("todou-pt-project-");
    writeFileSync(
      join(flat, "session.jsonl"),
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: "01900000-0000-7000-8000-00000000000a",
        cwd: project,
      })}\n`,
    );
    const { io } = psTree([
      { pid: 100, ppid: 101, env: { ...PI } },
      {
        pid: 101,
        ppid: 0,
        argv: ["node", "/opt/harness/pi/cli.js", "--session-dir", flat],
        env: {},
      },
    ]);
    expect(await detectAgentContext(PI, home, project, io)).toEqual({
      agent: "pi",
      session_id: "01900000-0000-7000-8000-00000000000a",
    });
  });
});

describe("the pid-only chain", () => {
  /**
   * A /proc offering `stat` and nothing else. `readAncestors` needs `environ`
   * and `cmdline` and would end the chain here; the pid walk must not, because
   * it runs on the path where nothing has matched yet and has no use for
   * either file.
   */
  function statOnlyTree(procs: [number, number][]): Partial<ProcessTreeIo> {
    const root = scratchDir("todou-statonly-");
    for (const [pid, ppid] of procs) {
      const dir = join(root, String(pid));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "stat"), `${pid} (proc) S ${ppid} 0 0 0 -1`);
    }
    return {
      platform: "linux",
      procRoot: root,
      startPid: procs[0]?.[0] ?? 1,
    };
  }

  function publish(pid: number, sessionId: string): Record<string, string> {
    const runtime = scratchDir("todou-runtime-");
    const dir = join(runtime, "todou-omp");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${pid}.json`),
      JSON.stringify({ v: 1, pid, agent: "omp", session_id: sessionId }),
    );
    return { XDG_RUNTIME_DIR: runtime };
  }

  const SID = "01900000-0000-7000-8000-000000000001";

  it("walks past ancestors that expose only stat", async () => {
    expect(
      await detectHarnessId(
        publish(process.pid, SID),
        statOnlyTree([
          [424245, 424246],
          [424246, process.pid],
          [process.pid, 0],
        ]),
      ),
    ).toBe("omp");
  });

  it("stops at an ancestor it cannot read at all", async () => {
    // The publisher sits beyond a gap in the tree, so the chain never reaches
    // it and the record is never found — ignorance, not a wrong answer.
    expect(
      await detectHarnessId(
        publish(process.pid, SID),
        statOnlyTree([[424245, 424247]]),
      ),
    ).toBeNull();
  });

  it("stops at a uid that is not ours", async () => {
    const { io } = psTree([
      { pid: 100, ppid: 101, env: {} },
      { pid: 101, ppid: process.pid, uid: UID + 1, env: {} },
      { pid: process.pid, ppid: 0, env: {} },
    ]);
    expect(await detectHarnessId(publish(process.pid, SID), io)).toBeNull();
  });
});
