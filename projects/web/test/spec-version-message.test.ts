import { describe, expect, it } from "vitest";
import { shownMessage } from "../src/lib/spec-version-message.ts";

describe("shownMessage (T-801)", () => {
  it("hides a message that only repeats the version's own number", () => {
    expect(shownMessage("v2", 2)).toBeNull();
    expect(shownMessage(" V2 ", 2)).toBeNull();
  });

  it("keeps every other message as it was written", () => {
    expect(shownMessage("v2", 3)).toBe("v2");
    expect(shownMessage("brainstorm v1", 1)).toBe("brainstorm v1");
    expect(shownMessage(" plan v2 ", 2)).toBe(" plan v2 ");
    expect(shownMessage(null, 2)).toBeNull();
  });
});
