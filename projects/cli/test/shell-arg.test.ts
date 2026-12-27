import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { shellArg } from "../src/shell-arg.ts";

const HOSTILE = [
  "https://todou.example/$(id)",
  "`id`",
  "a; id #",
  "a && id",
  "a | id > out",
  "*",
  "~",
  "$HOME",
  "#16",
  "!!",
  "it's",
  "'; id; '",
  "\\'; id; \\'",
  "\\",
  "‘; id; ’",
  '"; id; "',
  "",
];

describe("shellArg", () => {
  it("leaves a plain word as it is", () => {
    for (const word of ["T-16", "acme/3", "a_b.c", "--all", "3"]) {
      expect(shellArg(word, "linux")).toBe(word);
      expect(shellArg(word, "win32")).toBe(word);
    }
    expect(shellArg(16)).toBe("16");
  });

  it("quotes anything else", () => {
    expect(shellArg("https://todou.example", "linux")).toBe(
      "'https://todou.example'",
    );
    expect(shellArg("area:web", "darwin")).toBe("'area:web'");
    expect(shellArg("it's", "linux")).toBe(`'it'"'"'s'`);
    expect(shellArg("a\\b", "linux")).toBe(`'a'\\\\'b'`);
  });

  it("stays on one line and spells a control character out", () => {
    expect(shellArg("a\n  id", "linux")).toBe("'a id'");
    expect(shellArg("a\rid", "linux")).not.toContain("\r");
  });

  it.skipIf(process.platform === "win32")(
    "is one argument to sh, with the value it was given",
    () => {
      const line = HOSTILE.map((value) => shellArg(value)).join(" ");
      const out = execFileSync("sh", ["-c", `printf '%s\\0' ${line}`], {
        encoding: "utf8",
      });
      expect(out.split("\0").slice(0, -1)).toEqual(HOSTILE);
    },
  );

  it("keeps an address bare on Windows, where `set` keeps the quotes", () => {
    expect(shellArg("https://todou.example:8443/x", "win32")).toBe(
      "https://todou.example:8443/x",
    );
  });

  it("uses the double quotes both Windows shells know", () => {
    expect(shellArg("https://a&calc", "win32")).toBe('"https://a&calc"');
    expect(shellArg("it's done", "win32")).toBe('"it\'s done"');
    expect(shellArg("", "win32")).toBe('""');
  });

  it("leaves out what no quotes hold there", () => {
    const left = '"<a value that cannot be quoted here>"';
    for (const value of [
      'a" & calc',
      "a” ; calc",
      "$(calc)",
      "`calc`",
      "%CMDCMDLINE:~-1%&calc",
      "!!",
      "a b\\",
    ]) {
      expect(shellArg(value, "win32")).toBe(left);
    }
  });
});
