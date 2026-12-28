import { describe, expect, it } from "vitest";
import { Branding, BrandingUpdateInput } from "../src/index.ts";

const name = (value: unknown) => BrandingUpdateInput.safeParse({ name: value });

describe("BrandingUpdateInput", () => {
  it("trims a name, and takes any script", () => {
    expect(name("  Riverside  ").data?.name).toBe("Riverside");
    expect(name("河边农场 🥔").data?.name).toBe("河边农场 🥔");
  });

  it("holds a name to one line of 1 to 40", () => {
    expect(name("x").success).toBe(true);
    expect(name("x".repeat(40)).success).toBe(true);
    for (const bad of ["", " ", "x".repeat(41), "a\nb", "a\tb", "a\u2029b"]) {
      expect(name(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("tells taking the name away from leaving it alone", () => {
    expect(name(null).data).toEqual({ name: null });
    expect(BrandingUpdateInput.parse({})).toEqual({});
  });

  it("knows the four ways on Luna Desk, and no field beside them", () => {
    for (const luna of ["light", "light-on-white", "dark", "mono"]) {
      expect(BrandingUpdateInput.safeParse({ luna }).success, luna).toBe(true);
    }
    expect(BrandingUpdateInput.safeParse({ luna: "red" }).success).toBe(false);
    expect(BrandingUpdateInput.safeParse({ light: "x" }).success).toBe(false);
  });

  it("knows what an opening screen may be", () => {
    for (const opening of ["potato", "logo", "none"]) {
      const parsed = BrandingUpdateInput.safeParse({ opening });
      expect(parsed.success, opening).toBe(true);
    }
    expect(BrandingUpdateInput.safeParse({ opening: null }).success).toBe(
      false,
    );
  });
});

it("reads what a server says of an instance nobody has named", () => {
  const none = {
    name: null,
    luna: "light-on-white",
    opening: "potato",
    light: null,
    dark: null,
    mono: null,
  };
  expect(Branding.parse(none)).toEqual(none);
});
