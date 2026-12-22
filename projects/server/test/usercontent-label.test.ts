import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppContext } from "../src/bootstrap.ts";
import { systemSettings } from "../src/db/system-schema.ts";
import {
  base32Prefix60,
  labelFor,
  parseLabel,
} from "../src/usercontent/label.ts";
import { makeTestApp, type TestApp } from "./helpers.ts";

/** T-873 design 4.2: a card's subdomain on the user content site. */
describe("user content labels", () => {
  let t: TestApp;
  const card = { projectId: 2, slug: "parasol", number: 873, external: false };

  beforeAll(async () => {
    t = await makeTestApp("shared");
  });

  afterAll(async () => {
    await t.cleanup();
  });

  /** A second process on the same database: its own cache, the same rows. */
  const otherProcess = (): AppContext => ({ ...t.ctx });

  const keyRows = () =>
    t.ctx.router
      .system()
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, "usercontent_label_key"));

  it("writes the first 60 bits as lowercase base32", () => {
    expect(base32Prefix60(new Uint8Array(8))).toBe("aaaaaaaaaaaa");
    expect(base32Prefix60(new Uint8Array(8).fill(0xff))).toBe("777777777777");
    // Python: base64.b32encode(b"foobar\0\0")[:12].lower()
    expect(base32Prefix60(new TextEncoder().encode("foobar\0\0"))).toBe(
      "mzxw6ytboiaa",
    );
  });

  it("parses back the card it was made for", async () => {
    const label = await labelFor(t.ctx, card);
    expect(label).toMatch(/^parasol-873-2d[a-z2-7]{12}$/);
    expect(await parseLabel(t.ctx, label)).toEqual({
      projectId: 2,
      number: 873,
      external: false,
    });
  });

  it("signs the project id and number, not the slug", async () => {
    const label = await labelFor(t.ctx, card);
    const renamed = await labelFor(t.ctx, { ...card, slug: "renamed" });
    expect(renamed.replace(/^renamed-/, "")).toBe(
      label.replace(/^parasol-/, ""),
    );
    const tail = label.replace(/^parasol-/, "");
    for (const segment of ["anything", "x", "made-up-1"]) {
      expect(await parseLabel(t.ctx, `${segment}-${tail}`)).toEqual({
        projectId: 2,
        number: 873,
        external: false,
      });
    }
  });

  it("recognises nothing whose signature is off", async () => {
    const label = await labelFor(t.ctx, card);
    const sig = label.slice(-12);
    const head = label.slice(0, -12);
    const flip = (c: string) => (c === "a" ? "b" : "a");
    const broken = [
      `${head}${flip(sig[0] as string)}${sig.slice(1)}`,
      `${head}${sig.slice(0, 6)}${flip(sig[6] as string)}${sig.slice(7)}`,
      `${head}${sig.slice(0, 11)}${flip(sig[11] as string)}`,
      `${head}${sig.slice(0, 11)}`,
      `${head}${sig}a`,
      `${head}${sig.toUpperCase()}`,
      label.replace("-873-", "-874-"),
      label.replace("-2d", "-3d"),
    ];
    for (const label of broken) {
      expect(await parseLabel(t.ctx, label)).toBeNull();
    }
  });

  it("spells a second host for pages with network access, and signs which (T-1021)", async () => {
    const label = await labelFor(t.ctx, card);
    const open = await labelFor(t.ctx, { ...card, external: true });
    expect(open).toMatch(/^parasol-873-2x[a-z2-7]{12}$/);
    expect(open.slice(-12)).not.toBe(label.slice(-12));
    expect(await parseLabel(t.ctx, open)).toEqual({
      projectId: 2,
      number: 873,
      external: true,
    });
    for (const respelled of [
      label.replace("-873-2d", "-873-2x"),
      open.replace("-873-2x", "-873-2d"),
    ]) {
      expect(await parseLabel(t.ctx, respelled)).toBeNull();
    }
  });

  it("still knows a label minted before there was a second host (T-1021)", async () => {
    const before = otherProcess();
    const restore = await keyRows();
    const setKey = (value: unknown) =>
      t.ctx.router
        .system()
        .insert(systemSettings)
        .values({ key: "usercontent_label_key", value })
        .onConflictDoUpdate({ target: systemSettings.key, set: { value } });
    // 32 bytes of 0x07; the label is what the code before T-1021 made of it.
    await setKey(Buffer.alloc(32, 7).toString("base64"));
    try {
      const card = { projectId: 27, slug: "parasol", number: 873 };
      const label = "parasol-873-27dx2nq3zfwlodt";
      expect(await parseLabel(before, label)).toEqual({
        projectId: 27,
        number: 873,
        external: false,
      });
      expect(await labelFor(before, { ...card, external: false })).toBe(label);
    } finally {
      const was = restore[0]?.value;
      if (was !== undefined) await setKey(was);
    }
  });

  it("normalises the slug part into a DNS label", async () => {
    expect(await labelFor(t.ctx, { ...card, slug: "xn--abc" })).toMatch(
      /^xn-abc-873-2d/,
    );
    expect(await labelFor(t.ctx, { ...card, slug: "a--b-" })).toMatch(
      /^a-b-873-2d/,
    );
    const long = await labelFor(t.ctx, {
      ...card,
      slug: `${"a".repeat(32)}-${"b".repeat(31)}`,
    });
    expect(long.length).toBeLessThanOrEqual(63);
    expect(long).not.toMatch(/--/);
    expect(await parseLabel(t.ctx, long)).toEqual({
      projectId: 2,
      number: 873,
      external: false,
    });
    // 44 characters of slug fit beside `-873-2d<signature>`; cut right
    // after a dash, the dash goes too.
    const cut = await labelFor(t.ctx, {
      ...card,
      slug: `${"a".repeat(43)}-${"b".repeat(20)}`,
    });
    expect(cut).toMatch(/^a{43}-873-2d[a-z2-7]{12}$/);
  });

  it("reads a slug ending in digits, and a label with no slug part", async () => {
    const app = { projectId: 12, slug: "app-2", number: 5, external: false };
    const label = await labelFor(t.ctx, app);
    expect(label).toMatch(/^app-2-5-12d/);
    expect(await parseLabel(t.ctx, label)).toEqual({
      projectId: 12,
      number: 5,
      external: false,
    });
    const bare = label.replace(/^app-2-/, "");
    expect(await parseLabel(t.ctx, bare)).toEqual({
      projectId: 12,
      number: 5,
      external: false,
    });
  });

  it("spells a card the same from every process on one database", async () => {
    const label = await labelFor(t.ctx, card);
    expect(await labelFor(otherProcess(), card)).toBe(label);
    expect(await keyRows()).toHaveLength(1);
  });

  it("settles on one key when two processes make it at once", async () => {
    await t.ctx.router
      .system()
      .delete(systemSettings)
      .where(eq(systemSettings.key, "usercontent_label_key"));
    const [a, b] = await Promise.all([
      labelFor(otherProcess(), card),
      labelFor(otherProcess(), card),
    ]);
    expect(a).toBe(b);
    expect(await keyRows()).toHaveLength(1);
  });
});
