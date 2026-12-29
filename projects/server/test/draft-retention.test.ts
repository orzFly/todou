import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attachments } from "../src/db/project-schema.ts";
import { runHousekeepingTick } from "../src/services/housekeeping.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const DAY = 24 * 3600 * 1000;

/** A deployment with projects `a` and `b`, and what a browser asks of it. */
async function deployment(systemUrl?: string) {
  const t: TestApp = await makeTestApp("shared", { systemUrl });
  const cookie = await t.login();

  const api = async (path: string, method = "GET", body?: unknown) => {
    const form = body instanceof FormData;
    const res = await t.app.request(path, {
      method,
      headers:
        body === undefined || form
          ? { cookie }
          : { cookie, "content-type": "application/json" },
      body: form ? body : JSON.stringify(body),
    });
    expect(res.ok, `${method} ${path}`).toBe(true);
    return res;
  };
  for (const slug of ["a", "b"])
    await api("/api/projects", "POST", { slug, name: slug });
  // One database holds both.
  const db = await t.ctx.router.forProject({
    id: 1,
    slug: "a",
    database_url: null,
  });

  return {
    t,
    api,
    card: async (slug: string): Promise<number> => {
      const card = await api(`/api/projects/${slug}/issues`, "POST", {
        title: "a card",
      });
      return (await json(card)).number;
    },
    /** A file whose comment did not get there, `days` ago. */
    draft: async (slug: string, card: number, days: number) => {
      const form = new FormData();
      form.set("file", new File(["bytes"], "shot.png"));
      form.set("issue_number", String(card));
      form.set("draft", "true");
      const { id, url } = await json(
        await api(`/api/projects/${slug}/attachments`, "POST", form),
      );
      await db
        .update(attachments)
        .set({ createdAt: new Date(Date.now() - days * DAY) })
        .where(eq(attachments.id, id));
      return { id: id as number, url: url as string };
    },
  };
}

/**
 * The browser keeps a comment that was not sent for 30 days from when it was
 * last opened or changed, and the comment links files that went up before that.
 */
describe("a file waiting for a comment that was not sent (T-1276)", () => {
  let site: Awaited<ReturnType<typeof deployment>>;

  beforeAll(async () => {
    site = await deployment();
  });
  afterAll(async () => {
    await site.t.cleanup();
  });

  /** Sends the comment, and reads the picture from where it then says it is. */
  async function sent(slug: string, card: number, url: string) {
    const { body } = await json(
      await site.api(`/api/projects/${slug}/issues/${card}/comments`, "POST", {
        body: `![shot.png](${url})`,
      }),
    );
    const picture = /\]\((.+)\)/.exec(body)?.[1] ?? "";
    expect(await (await site.api(picture)).text()).toBe("bytes");
    const list = await json(
      await site.api(`/api/projects/${slug}/attachments?issue_number=${card}`),
    );
    return list.map(({ filename }: { filename: string }) => filename);
  }

  it("is there on the 59th day, and gone on the 61st", async () => {
    const card = await site.card("a");
    const waiting = await site.draft("a", card, 59);
    const forgotten = await site.draft("a", card, 61);
    await runHousekeepingTick(site.t.ctx);
    expect(await sent("a", card, waiting.url)).toEqual(["shot.png"]);
    await expect(site.api(forgotten.url)).rejects.toThrow();
  });

  it("is found by the comment after its card has moved", async () => {
    const card = await site.card("a");
    const waiting = await site.draft("a", card, 59);
    const { moved_to } = await json(
      await site.api(`/api/projects/a/issues/${card}/move`, "POST", {
        to_project: "b",
      }),
    );
    await runHousekeepingTick(site.t.ctx);
    expect(await sent("b", moved_to.number, waiting.url)).toEqual(["shot.png"]);
  });

  it("is found by the comment after its project was renamed", async () => {
    const card = await site.card("a");
    const waiting = await site.draft("a", card, 59);
    await site.api("/api/projects/a", "PATCH", { slug: "renamed" });
    await runHousekeepingTick(site.t.ctx);
    expect(await sent("renamed", card, waiting.url)).toEqual(["shot.png"]);
  });
});

describe("todou-server storage gc, on drafts", () => {
  const dir = testTmpDir("todou-draft-gc-");
  const config = join(dir, "config.toml");

  const gc = (...args: string[]) =>
    new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) =>
      execFile(
        process.execPath,
        ["src/index.ts", "storage", "gc", "--config", config, ...args],
        { cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 15_000 },
        (error, stdout, stderr) =>
          resolve({ code: error?.code ?? 0, stdout, stderr }),
      ),
    );

  beforeAll(async () => {
    const system = `pglite://${join(dir, "system")}`;
    writeFileSync(
      config,
      `[database]\nsystem = "${system}"\n[storage]\npath = "${dir}"\n`,
    );
    const site = await deployment(system);
    const card = await site.card("a");
    for (const days of [2, 59, 61]) await site.draft("a", card, days);
    await site.t.cleanup();
  });

  it("goes by the age the server does, whatever --min-age says", async () => {
    const { stdout } = await gc("--dry-run", "--min-age", "0");
    expect(stdout).toContain("would delete 1 draft attachment(s)");
  });

  it("goes by --draft-min-age where that is given", async () => {
    const { stdout } = await gc("--dry-run", "--draft-min-age", "24");
    expect(stdout).toContain("would delete 3 draft attachment(s)");
  });

  it("takes no age that is not one", async () => {
    const [draft, upload] = await Promise.all([
      gc("--draft-min-age", "soon"),
      gc("--min-age=-1"),
    ]);
    expect(draft).toMatchObject({
      code: 1,
      stderr: "--draft-min-age must be a non-negative number\n",
    });
    expect(upload).toMatchObject({
      code: 1,
      stderr: "--min-age must be a non-negative number\n",
    });
  });
});
