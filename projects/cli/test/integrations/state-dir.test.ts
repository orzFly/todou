import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ompStateDirs } from "../../src/harness/omp-state.ts";
import ompExtension from "../../src/integrations/omp/extension.ts";
import piExtension from "../../src/integrations/pi/extension.ts";
import { withPlatform } from "../platform.ts";
import { socketTmpdir } from "../socket-dir.ts";

const EXTENSIONS = [
  ["omp", ompExtension, "TODOU_OMP_STATE"],
  ["pi", piExtension, "TODOU_PI_STATE"],
] as const;
const before = { ...process.env };
const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  // In place: `os.tmpdir()` does not see an object put where the environment was.
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, before);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

function scratch() {
  const dir = mkdtempSync(join(socketTmpdir(), "todou-dir-"));
  dirs.push(dir);
  return dir;
}

/** A session starting where `prepare` has already made the state directory. */
async function start(
  extension: (typeof EXTENSIONS)[number][1],
  prepare: (dir: string) => void,
) {
  const runtime = scratch();
  const dir = join(runtime, "todou-omp");
  mkdirSync(dir, { mode: 0o700 });
  prepare(dir);
  process.env.XDG_RUNTIME_DIR = runtime;
  return { dir, stop: await session(extension) };
}

/** A session in the environment as it stands, and what ends it. */
async function session(extension: (typeof EXTENSIONS)[number][1]) {
  for (const [, , name] of EXTENSIONS) delete process.env[name];
  delete process.env.TODOU_MESSAGING_SOCKET;

  const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> =
    {};
  extension({
    on: (event: string, handler: (typeof handlers)[string]) => {
      handlers[event] = handler;
    },
    sendMessage() {},
    registerTool() {},
    registerCommand() {},
    arktype: (definition: unknown) => definition,
  } as never);
  const ctx = { sessionManager: { getSessionId: () => "session" } };
  await handlers.session_start?.({}, ctx);
  return () => handlers.session_shutdown?.({}, ctx);
}

describe.skipIf(process.platform === "win32").each(EXTENSIONS)(
  "where the %s extension publishes",
  (_, extension, variable) => {
    it("uses a directory only this user can write to", async () => {
      const { dir, stop } = await start(extension, () => {});
      const record = join(dir, `${process.pid}.json`);
      expect(process.env[variable]).toBe(record);
      expect(existsSync(record)).toBe(true);
      await stop();
    });

    it.each([
      ["others can write to", () => {}, 0o777],
      [
        "belongs to another user",
        () => {
          const uid = process.getuid?.() ?? 0;
          vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
        },
        0o700,
      ],
    ])("leaves one that %s alone", async (_, arrange, mode) => {
      const kept = mkdtempSync(join(socketTmpdir(), "todou-kept-"));
      dirs.push(kept);
      const file = join(kept, "file");
      writeFileSync(file, "kept");
      const link = `${process.pid}.json.tmp`;
      const { dir, stop } = await start(extension, (dir) => {
        symlinkSync(file, join(dir, link));
        chmodSync(dir, mode);
        arrange();
      });
      expect(readdirSync(dir)).toEqual([link]);
      expect(readFileSync(file, "utf8")).toBe("kept");
      expect(process.env[variable]).toBeUndefined();
      expect(process.env.TODOU_MESSAGING_SOCKET).toBeUndefined();
      await stop();
    });

    describe("without XDG_RUNTIME_DIR", () => {
      function shared() {
        const tmp = scratch();
        delete process.env.XDG_RUNTIME_DIR;
        process.env.TMPDIR = tmp;
        return tmp;
      }

      /** Where a session publishes on `platform`, which the CLI looks at first. */
      const publishes = (platform: NodeJS.Platform) =>
        withPlatform(platform, async () => {
          const stop = await session(extension);
          const record = process.env[variable];
          const socket = process.env.TODOU_MESSAGING_SOCKET;
          const written = record !== undefined && existsSync(record);
          const [first] = ompStateDirs({});
          await stop();
          return { record, socket, written, first };
        });

      it("is not kept out by whoever came first", async () => {
        const tmp = shared();
        // Stands for another user's: refused by the same check.
        mkdirSync(join(tmp, "todou-omp"));
        chmodSync(join(tmp, "todou-omp"), 0o777);
        const dir = join(tmp, `todou-omp-${process.getuid?.()}`);
        expect(await publishes("linux")).toEqual({
          record: join(dir, `${process.pid}.json`),
          socket: join(dir, `${process.pid}.sock`),
          written: true,
          first: dir,
        });
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(readdirSync(join(tmp, "todou-omp"))).toEqual([]);
      });

      it("keeps the name it had on macOS, where each user has a TMPDIR", async () => {
        const dir = join(shared(), "todou-omp");
        expect(await publishes("darwin")).toEqual({
          record: join(dir, `${process.pid}.json`),
          socket: join(dir, `${process.pid}.sock`),
          written: true,
          first: dir,
        });
      });

      it("leaves its own directory alone when somebody else made that", async () => {
        const tmp = shared();
        const dir = join(tmp, `todou-omp-${process.getuid?.()}`);
        mkdirSync(dir);
        chmodSync(dir, 0o777);
        expect(await publishes("linux")).toMatchObject({
          record: undefined,
          socket: undefined,
        });
        expect(readdirSync(tmp)).toEqual([basename(dir)]);
        expect(readdirSync(dir)).toEqual([]);
      });
    });
  },
);
