import {
  chmodSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ompStateDirRefused,
  ompStateDirs,
  publishedState,
  publishedStateAttempt,
  publishedStatePids,
  readOmpState,
} from "../../src/harness/omp-state.ts";
import { withPlatform } from "../platform.ts";
import "../private-files.ts";
import { scratchDir } from "./proc-fixture.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** A record as the extension leaves one, and the two ways it is looked up. */
function published() {
  const runtime = scratchDir("todou-state-");
  const dir = join(runtime, "todou-omp");
  mkdirSync(dir);
  const path = join(dir, `${process.pid}.json`);
  writeFileSync(
    path,
    JSON.stringify({ v: 1, pid: process.pid, agent: "omp", session_id: "s" }),
  );
  const env = { XDG_RUNTIME_DIR: runtime };
  return {
    dir,
    path,
    env,
    byProcess: () => publishedState(env, async () => [process.pid]),
    byVariable: () => readOmpState({ TODOU_OMP_STATE: path }),
  };
}

describe.skipIf(process.platform === "win32")("whose record is read", () => {
  it("reads one that only this user can write", async () => {
    const state = published();
    expect((await state.byProcess())?.sessionId).toBe("s");
    expect((await state.byVariable())?.sessionId).toBe("s");
    expect(await ompStateDirRefused(state.dir)).toBe(false);
  });

  it.each([
    ["the group can write to its directory", "dir", 0o770],
    ["anyone can write to its directory", "dir", 0o707],
    ["the group can write to it", "path", 0o660],
    ["anyone can write to it", "path", 0o606],
  ] as const)("passes it over where %s", async (_, which, mode) => {
    const state = published();
    chmodSync(state[which], mode);
    expect(await state.byProcess()).toBeUndefined();
    expect(await state.byVariable()).toBeUndefined();
    expect(await ompStateDirRefused(state.dir)).toBe(which === "dir");
  });

  it("passes over what belongs to another user", async () => {
    const state = published();
    const uid = process.getuid?.() ?? 0;
    vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    expect(await publishedStatePids(state.dir)).toEqual([]);
    expect(await state.byProcess()).toBeUndefined();
    expect(await state.byVariable()).toBeUndefined();
    expect(await ompStateDirRefused(state.dir)).toBe(true);
  });

  it("follows a link this user made", async () => {
    const state = published();
    const moved = `${state.dir}-moved`;
    renameSync(state.dir, moved);
    symlinkSync(moved, state.dir);
    expect((await state.byProcess())?.sessionId).toBe("s");
  });

  it("does not take a directory that is not there for a refused one", async () => {
    const dir = join(scratchDir("todou-state-none-"), "todou-omp");
    expect(await publishedStatePids(dir)).toEqual([]);
    expect(await ompStateDirRefused(dir)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")(
  "where records are looked for",
  () => {
    const uid = process.getuid?.();
    const on = (platform: NodeJS.Platform, env = {}) =>
      withPlatform(platform, async () => ompStateDirs(env));

    /** A temporary directory, and records of live processes in it. */
    function shared() {
      const tmp = scratchDir("todou-shared-");
      vi.stubEnv("TMPDIR", tmp);
      return {
        tmp,
        put(name: string, pid: number, session_id: string) {
          mkdirSync(join(tmp, name), { recursive: true });
          writeFileSync(
            join(tmp, name, `${pid}.json`),
            JSON.stringify({ v: 1, pid, agent: "omp", session_id }),
          );
        },
        find: (...ancestors: number[]) =>
          withPlatform("linux", async () => {
            const state = await publishedState({}, async () => ancestors);
            return state?.sessionId;
          }),
      };
    }

    it("is the runtime directory alone where there is one", async () => {
      vi.stubEnv("TMPDIR", "/shared");
      const env = { XDG_RUNTIME_DIR: "/run/user/7" };
      for (const platform of ["linux", "darwin"] as const) {
        expect(await on(platform, env)).toEqual(["/run/user/7/todou-omp"]);
      }
    });

    it("is one directory per user, then the shared one, on Linux", async () => {
      vi.stubEnv("TMPDIR", "/shared");
      expect(await on("linux")).toEqual([
        `/shared/todou-omp-${uid}`,
        "/shared/todou-omp",
      ]);
      // Set but empty is unset, to the extension as well.
      expect(await on("linux", { XDG_RUNTIME_DIR: "" })).toHaveLength(2);
    });

    it("stays the shared name where each user has a temporary directory", async () => {
      vi.stubEnv("TMPDIR", "/own");
      expect(await on("darwin")).toEqual(["/own/todou-omp"]);
      expect(await on("win32")).toEqual(["/own/todou-omp"]);
    });

    it("still reads what an older extension published", async () => {
      const { put, find } = shared();
      put("todou-omp", process.pid, "older");
      expect(await find(process.pid)).toBe("older");
    });

    it("takes the nearest ancestor, whichever directory it published in", async () => {
      const { put, find } = shared();
      put(`todou-omp-${uid}`, process.ppid, "new");
      put("todou-omp", process.pid, "older");
      expect(await find(process.pid, process.ppid)).toBe("older");
      expect(await find(process.ppid, process.pid)).toBe("new");
    });

    it("does not read a leftover for a process that published anew", async () => {
      const { tmp, put, find } = shared();
      put("todou-omp", process.pid, "leftover");
      put(`todou-omp-${uid}`, process.pid, "new");
      expect(await find(process.pid)).toBe("new");
      const current = join(tmp, `todou-omp-${uid}`, `${process.pid}.json`);
      writeFileSync(current, "{");
      const attempt = await withPlatform("linux", () =>
        publishedStateAttempt({}, async () => [process.pid]),
      );
      expect(attempt).toEqual({ unreadable: current });
    });

    it.each([
      ["this user's", `todou-omp-${uid}`, "todou-omp"],
      ["the shared", "todou-omp", `todou-omp-${uid}`],
    ])(
      "passes over %s directory alone when others can write to it",
      async (_, refused, kept) => {
        const { tmp, put, find } = shared();
        put(refused, process.pid, "refused");
        put(kept, process.ppid, "kept");
        chmodSync(join(tmp, refused), 0o777);
        expect(await find(process.pid)).toBeUndefined();
        expect(await find(process.pid, process.ppid)).toBe("kept");
      },
    );
  },
);
