import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.ts";

describe("GET /api/version", () => {
  it("reports the version publicly, without a session", async () => {
    const t = await makeTestApp();
    try {
      const res = await t.app.request("/api/version");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { version: string };
      expect(body.version).toBeTypeOf("string");
      expect(body.version.length).toBeGreaterThan(0);
    } finally {
      await t.cleanup();
    }
  });

  it("carries the configured public origin", async () => {
    const t = await makeTestApp("shared", {
      extraToml: '[http]\npublic_origin = "https://todou.example"',
    });
    try {
      const res = await t.app.request("/api/version");
      const body = (await res.json()) as { public_origin?: string };
      expect(body.public_origin).toBe("https://todou.example");
    } finally {
      await t.cleanup();
    }
  });

  it("omits the field entirely when no public origin is configured", async () => {
    const t = await makeTestApp();
    try {
      const res = await t.app.request("/api/version");
      // Absent, not null: a client distinguishes "this deployment has none"
      // from "this server predates the field" by the key being missing.
      expect(Object.hasOwn((await res.json()) as object, "public_origin")).toBe(
        false,
      );
    } finally {
      await t.cleanup();
    }
  });

  it("carries the user content origin when one is configured (T-873)", async () => {
    const t = await makeTestApp("shared", {
      publicOrigin: "https://todou.test",
      usercontentOrigin: "https://uc.test",
    });
    try {
      const res = await t.app.request("/api/version");
      const body = (await res.json()) as { usercontent_origin?: string };
      expect(body.usercontent_origin).toBe("https://uc.test");
    } finally {
      await t.cleanup();
    }
  });

  it("omits the user content origin when none is configured", async () => {
    const t = await makeTestApp("shared", {
      publicOrigin: "https://todou.test",
    });
    try {
      const res = await t.app.request("/api/version");
      expect(
        Object.hasOwn((await res.json()) as object, "usercontent_origin"),
      ).toBe(false);
    } finally {
      await t.cleanup();
    }
  });

  it("says which outside content a card may load (T-1021)", async () => {
    const off = await makeTestApp();
    const on = await makeTestApp("shared", {
      publicOrigin: "https://todou.test",
      extraToml: [
        "[external_content]",
        'trusted_origins = ["https://img.example"]',
        "[external_content.image_proxy]",
        'origin = "https://img.test"',
      ].join("\n"),
    });
    try {
      const read = async (t: typeof on) =>
        (await (await t.app.request("/api/version")).json()) as {
          external_content?: unknown;
        };
      expect((await read(off)).external_content).toEqual({
        image_proxy: false,
        trusted_origins: [],
      });
      expect((await read(on)).external_content).toEqual({
        image_proxy: true,
        trusted_origins: ["https://img.example"],
      });
    } finally {
      await off.cleanup();
      await on.cleanup();
    }
  });
});
