import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openBrowser } from "../src/login-flow.ts";
import { redirectPage } from "../src/redirect-page.ts";

const URL_ =
  "https://todou.example/cli-auth?port=1663&state=abc&name=cli+%40+x";

let root: string;
let env: Record<string, string>;
let config: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "todou-redirect-page-"));
  env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "xdg") };
  config = join(root, "xdg", "todou");
  await mkdir(env.HOME as string);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const signalListeners = () =>
  ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) =>
    process.listenerCount(signal),
  );

/** Neither a snap host nor the machine this runs on decides the directory. */
const noSnaps = () => ({ snapd: join(root, "no-snapd") });

describe("redirectPage", () => {
  it("writes a page for its owner alone, and removes it", async () => {
    const before = signalListeners();
    const page = redirectPage(URL_, env, noSnaps());
    const path = await page.written;
    expect(path.startsWith(`${config}/todou-login-`)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(config).mode & 0o777).toBe(0o700);
    }
    expect(readFileSync(path, "utf8")).toContain(
      `<meta http-equiv="refresh" content="0;url=${URL_.replaceAll("&", "&#38;")}">`,
    );
    await page.close();
    await page.close();
    expect(readdirSync(config)).toEqual([]);
    expect(signalListeners()).toEqual(before);
  });

  it("leaves nothing when it is closed before it was written", async () => {
    await redirectPage(URL_, env, noSnaps()).close();
    expect(readdirSync(config)).toEqual([]);
  });

  it("keeps markup in the address inside the attribute", async () => {
    const page = redirectPage(
      `https://todou.example/"><script>'&`,
      env,
      noSnaps(),
    );
    const html = readFileSync(await page.written, "utf8");
    expect(html).not.toContain("<script");
    expect(html).toContain("https://todou.example/&#34;&#62;&#60;script&#62;");
    await page.close();
  });

  it("goes where a snap can read it on a host that has them", async () => {
    const snapd = join(root, "snapd");
    await mkdir(snapd);
    const page = redirectPage(URL_, env, { snapd });
    const path = await page.written;
    expect(path.startsWith(`${env.HOME}/todou-login-`)).toBe(true);
    await page.close();
    expect(existsSync(path)).toBe(false);
  });

  it("sweeps the page of a login that was killed, and nothing else", async () => {
    await mkdir(config, { recursive: true });
    const left = "todou-login-0123456789abcdef.html";
    const running = "todou-login-fedcba9876543210.html";
    const foreign = "todou-login-notes.html";
    const hoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (const name of [left, running, foreign]) {
      await writeFile(join(config, name), "");
      if (name !== running)
        await utimes(join(config, name), hoursAgo, hoursAgo);
    }
    const page = redirectPage(URL_, env, noSnaps());
    await page.written;
    await page.close();
    expect(readdirSync(config).sort()).toEqual([running, foreign].sort());
  });
});

describe("openBrowser without a place for the page", () => {
  it("says so and starts nothing", async () => {
    await writeFile(join(root, "file"), "");
    const notes: string[] = [];
    const opened = openBrowser(
      URL_,
      "linux",
      { ...env, HOME: join(root, "file"), XDG_CONFIG_HOME: join(root, "file") },
      (line) => notes.push(line),
    );
    await opened.close();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^note: the browser was not opened: \S/);
    expect(notes[0]).not.toContain("state");
  });
});
