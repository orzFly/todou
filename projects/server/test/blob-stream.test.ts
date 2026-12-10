import { describe, expect, it } from "vitest";
import { entityTagOf } from "../src/http/blob-stream.ts";

const KEY = "ab/cd/abcd0000-0000-4000-8000-000000000000";
const HEADERS = {
  "content-type": "image/png",
  "content-disposition": 'attachment; filename="shot.png"',
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

describe("entityTagOf (T-933)", () => {
  it("is a quoted base64url SHA-256, the same for the same file", () => {
    const tag = entityTagOf(KEY, HEADERS);
    expect(tag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(entityTagOf(KEY, { ...HEADERS })).toBe(tag);
  });

  it("does not care what order the headers come in", () => {
    const reversed = Object.fromEntries(Object.entries(HEADERS).reverse());
    expect(entityTagOf(KEY, reversed)).toBe(entityTagOf(KEY, HEADERS));
  });

  it("changes with the stored object", () => {
    expect(
      entityTagOf("ab/cd/abcd0000-0000-4000-8000-000000000001", HEADERS),
    ).not.toBe(entityTagOf(KEY, HEADERS));
  });

  // A renamed file must not be revalidated into keeping its old name.
  it("changes with the file's name", () => {
    expect(
      entityTagOf(KEY, {
        ...HEADERS,
        "content-disposition": 'attachment; filename="shot-2.png"',
      }),
    ).not.toBe(entityTagOf(KEY, HEADERS));
  });
});
