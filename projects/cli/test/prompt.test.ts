import { PassThrough, Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { confirm } from "../src/prompt.ts";

/** What `confirm` makes of these keys, and what the screen shows by then. */
async function typing(...keys: string[]) {
  const stdin = Readable.from(keys.map((key) => Buffer.from(key)));
  const screen = new PassThrough();
  const answer = await confirm(
    Object.assign(stdin, { isTTY: true }),
    screen,
    "Delete it?",
  );
  return { answer, screen: await text(screen.end()) };
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ["y\n", true],
  ["YES\n", true],
  ["y", true],
  ["\n", false],
  ["yep\n", false],
  ["n\ny\n", false],
  ["", false],
])("reads %j as %s", async (typed, answer) => {
  const stdin = Readable.from([Buffer.from(typed)]);
  expect(await confirm(stdin, new PassThrough(), "Delete it?")).toBe(answer);
});

it("takes Ctrl-D on an empty line for a no, on a line of its own", async () => {
  const { answer, screen } = await typing("\x04");
  expect(answer).toBe(false);
  expect(screen).toMatch(/\[y\/N\] .*\n$/);
});

it("goes on asking after Ctrl-D half way through a line", async () => {
  expect((await typing("y", "\x04", "\r")).answer).toBe(true);
});

it("does not take what was typed when the terminal goes away", async () => {
  expect((await typing("y")).answer).toBe(false);
});

it.each([[["\x03"]], [["y", "\x03"]]])(
  "ends the process by SIGINT on Ctrl-C, after %j",
  async (keys) => {
    const killed = new Promise((resolve) => {
      vi.spyOn(process, "kill").mockImplementation((...args) => {
        resolve(args);
        return true;
      });
    });
    const answered = vi.fn();
    void typing(...keys).then(answered);
    expect(await killed).toEqual([process.pid, "SIGINT"]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).not.toHaveBeenCalled();
  },
);
