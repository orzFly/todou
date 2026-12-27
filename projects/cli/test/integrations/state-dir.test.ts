import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import ompExtension from "../../src/integrations/omp/extension.ts";
import piExtension from "../../src/integrations/pi/extension.ts";
import { socketTmpdir } from "../socket-dir.ts";

const EXTENSIONS = [
  ["omp", ompExtension, "TODOU_OMP_STATE"],
  ["pi", piExtension, "TODOU_PI_STATE"],
] as const;
const before = { ...process.env };
const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...before };
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/** A session starting where `prepare` has already made the state directory. */
async function start(
  extension: (typeof EXTENSIONS)[number][1],
  prepare: (dir: string) => void,
) {
  const runtime = mkdtempSync(join(socketTmpdir(), "todou-dir-"));
  dirs.push(runtime);
  const dir = join(runtime, "todou-omp");
  mkdirSync(dir, { mode: 0o700 });
  prepare(dir);
  process.env.XDG_RUNTIME_DIR = runtime;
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
  return { dir, stop: () => handlers.session_shutdown?.({}, ctx) };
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
  },
);
