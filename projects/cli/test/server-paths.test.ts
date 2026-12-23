import { describe, expect, it, vi } from "vitest";
import { targetsUnder, windowsNameProblem } from "../src/server-paths.ts";
import { withPlatform } from "./platform.ts";

// Windows' own path rules, which node:path only follows there. Nothing below
// exists on the host that runs this, so every lstat answers ENOENT.
vi.mock("node:path", async (importOriginal) => {
  const { win32 } = await importOriginal<typeof import("node:path")>();
  return { ...win32, default: win32 };
});

const DIR = "C:\\work\\spec";
const targets = (path: string) =>
  withPlatform("win32", () => targetsUnder(DIR, [{ path, body: "" }]));

describe("targetsUnder with Windows paths", () => {
  it("puts an ordinary path under the directory", async () => {
    expect(await targets("notes/phases.md")).toEqual([
      { target: `${DIR}\\notes\\phases.md`, body: "" },
    ]);
  });

  it.each([
    "../x.md",
    "..\\x.md",
    "notes\\..\\..\\x.md",
    "../spec-evil/x.md",
    "/x.md",
    "\\x.md",
    "C:/Users/x.md",
    "D:/x.md",
    "D:x.md",
    "//host/share/x.md",
    "\\\\host\\share\\x.md",
    "\\\\?\\C:\\x.md",
  ])("refuses %j as leading outside", async (path) => {
    await expect(targets(path)).rejects.toThrow(`it leads outside ${DIR}`);
  });

  // These resolve to somewhere inside, and are refused all the same.
  it.each(["C:x.md", "notes\\x.md", "NUL/x.md", "x.md:y.md", ".. /x.md"])(
    "refuses %j",
    async (path) => {
      await expect(targets(path)).rejects.toThrow("refusing to write");
    },
  );
});

describe("windowsNameProblem", () => {
  it.each([
    "NUL",
    "nul.md",
    "Con.tar.gz",
    "AUX .md",
    "COM1",
    "lpt9.md",
    "com³.md",
    "CONIN$",
    "a:b",
    "a|b",
    "a\u0007b",
    "a.",
    "a ",
  ])("finds one with %j", (name) => {
    expect(windowsNameProblem(name)).toMatch(/^Windows /);
  });

  it.each([
    "design.md",
    "null.md",
    "console.md",
    "com10.md",
    "com.md",
    "my nul.md",
    "设计 v2.md",
    ".envrc",
  ])("finds none with %j", (name) => {
    expect(windowsNameProblem(name)).toBeNull();
  });
});
