import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentTextQuery } from "@/api/attachments.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("attachmentTextQuery (T-934)", () => {
  it("reads a file's text from /raw, whichever address names it", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      asked.push(String(input));
      return new Response("notes");
    });
    const client = new QueryClient();
    const base = "/api/projects/a/attachments/3";
    for (const url of [`${base}/download/notes.txt`, `${base}/view`]) {
      expect(await client.fetchQuery(attachmentTextQuery(url))).toBe("notes");
    }
    expect(asked).toEqual([`${base}/raw/notes.txt`, `${base}/raw`]);
  });
});
