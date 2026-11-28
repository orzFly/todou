import { MEMBER_ROLES } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { PRESET_COLORS, ROLES } from "../src/pages/project-settings.tsx";

describe("the member role picker", () => {
  it("offers every role, most privileged first", () => {
    expect(ROLES).toEqual(["admin", "writer", "reporter", "reader", "guest"]);
  });

  it("stays in step with the schema rather than keeping its own list", () => {
    expect(ROLES).toEqual([...MEMBER_ROLES]);
  });
});

describe("PRESET_COLORS presets", () => {
  it("are already canonical so the server's ColorHex accepts them", () => {
    for (const color of PRESET_COLORS) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("have no duplicates", () => {
    expect(new Set(PRESET_COLORS).size).toBe(PRESET_COLORS.length);
  });
});
