import type { ActivityCalendarQuery } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { UserRow } from "../src/auth/pat.ts";
import {
  getProjectActivityCalendar,
  getUserActivityCalendar,
} from "../src/services/activity-calendar/index.ts";
import { OneAtATime } from "../src/services/activity-calendar/one-at-a-time.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

/** Runs a test ends by hand, and how many of them were under way at once. */
function runs() {
  const ends: Array<(fail?: Error) => void> = [];
  let under = 0;
  let most = 0;
  const start = () =>
    new Promise<number>((resolve, reject) => {
      const nth = ends.length;
      under++;
      most = Math.max(most, under);
      ends.push((fail) => {
        under--;
        if (fail) reject(fail);
        else resolve(nth);
      });
    });
  return { start, ends, most: () => most };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("one run at a time (T-1173)", () => {
  it("gives everybody who comes during a run the one after it", async () => {
    const shared = new OneAtATime<number>();
    const { start, ends, most } = runs();
    const first = shared.run("a", start);
    const later = [shared.run("a", start), shared.run("a", start)];
    await settle();
    expect(ends).toHaveLength(1);
    ends[0]?.();
    expect(await first).toBe(0);
    await settle();
    expect(ends).toHaveLength(2);
    // During the second run: a third.
    const last = shared.run("a", start);
    ends[1]?.();
    expect(await Promise.all(later)).toEqual([1, 1]);
    await settle();
    ends[2]?.();
    expect(await last).toBe(2);
    expect(most()).toBe(1);

    const again = shared.run("a", start);
    expect(ends).toHaveLength(4);
    ends[3]?.();
    await again;
  });

  it("never starts one beside another, whenever the caller comes in", async () => {
    const shared = new OneAtATime<number>();
    const { start, ends, most } = runs();
    const all = [shared.run("a", start), shared.run("a", start)];
    ends[0]?.();
    // One caller in each of the microtasks it takes to hand over.
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      all.push(shared.run("a", start));
    }
    for (let i = 1; i < 4; i++) {
      await settle();
      ends[i]?.();
    }
    await Promise.all(all);
    expect(most()).toBe(1);
  });

  it("goes on after a run that failed, and fails nobody else", async () => {
    const shared = new OneAtATime<number>();
    const { start, ends } = runs();
    const first = shared.run("a", start);
    const second = shared.run("a", start);
    ends[0]?.(new Error("no"));
    await expect(first).rejects.toThrow("no");
    await settle();
    ends[1]?.();
    expect(await second).toBe(1);
  });

  it("keeps one key out of another's way", async () => {
    const shared = new OneAtATime<number>();
    const { start, ends } = runs();
    const both = [shared.run("a", start), shared.run("b", start)];
    expect(ends).toHaveLength(2);
    for (const end of ends) end();
    await Promise.all(both);
  });
});

describe("the calendar", () => {
  let app: TestApp;
  let author: Awaited<ReturnType<typeof addUserWithToken>>;
  let counted = 0;
  const daysOff = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const query: ActivityCalendarQuery = {
    from: daysOff(-30),
    to: daysOff(2),
    tz: "UTC",
    limit: 50,
  };

  beforeAll(async () => {
    app = await makeTestApp("shared", undefined, {
      onQuery: (sql) => {
        if (sql.includes("annual_counts as")) counted++;
      },
    });
    author = await addUserWithToken(app.ctx, "author");
    const made = await app.app.request("/api/projects", {
      method: "POST",
      headers: { ...author.headers, "content-type": "application/json" },
      body: JSON.stringify({ slug: "busy", name: "Busy" }),
    });
    expect(made.status).toBe(201);
  });
  afterAll(() => app.cleanup());

  const addCard = async () => {
    const made = await app.app.request("/api/projects/busy/issues", {
      method: "POST",
      headers: { ...author.headers, "content-type": "application/json" },
      body: JSON.stringify({ title: "a card" }),
    });
    expect(made.status).toBe(201);
  };

  it.each([
    ["an account's", getUserActivityCalendar, "author"],
    ["a project's", getProjectActivityCalendar, "busy"],
  ] as const)(
    "counts %s days twice for six who ask at once",
    async (_name, read, ref) => {
      const viewer: UserRow = author.user;
      const total = (answer: Awaited<ReturnType<typeof read>>) =>
        answer.days.reduce((sum, day) => sum + (day.count ?? 0), 0);
      const before = total(await read(app.ctx, viewer, ref, query));
      await addCard();

      counted = 0;
      const answers = await Promise.all(
        Array.from({ length: 6 }, () => read(app.ctx, viewer, ref, query)),
      );
      expect(answers.map(total)).toEqual(Array(6).fill(before + 1));
      expect(counted).toBe(2);
    },
  );
});
