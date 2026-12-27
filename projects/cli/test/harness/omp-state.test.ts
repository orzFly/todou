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
  publishedState,
  publishedStatePids,
  readOmpState,
} from "../../src/harness/omp-state.ts";
import "../private-files.ts";
import { scratchDir } from "./proc-fixture.ts";

afterEach(() => vi.restoreAllMocks());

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
    expect(await ompStateDirRefused(state.env)).toBe(false);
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
    expect(await ompStateDirRefused(state.env)).toBe(which === "dir");
  });

  it("passes over what belongs to another user", async () => {
    const state = published();
    const uid = process.getuid?.() ?? 0;
    vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    expect(await publishedStatePids(state.env)).toEqual([]);
    expect(await state.byProcess()).toBeUndefined();
    expect(await state.byVariable()).toBeUndefined();
    expect(await ompStateDirRefused(state.env)).toBe(true);
  });

  it("follows a link this user made", async () => {
    const state = published();
    const moved = `${state.dir}-moved`;
    renameSync(state.dir, moved);
    symlinkSync(moved, state.dir);
    expect((await state.byProcess())?.sessionId).toBe("s");
  });

  it("does not take a directory that is not there for a refused one", async () => {
    const env = { XDG_RUNTIME_DIR: scratchDir("todou-state-none-") };
    expect(await publishedStatePids(env)).toEqual([]);
    expect(await ompStateDirRefused(env)).toBe(false);
  });
});
