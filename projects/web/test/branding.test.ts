import type { Branding } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  brandLogoOn,
  brandLogoOnLuna,
  readBranding,
} from "../src/lib/branding.ts";

const NONE: Branding = {
  name: null,
  luna: "light-on-white",
  opening: "potato",
  light: null,
  dark: null,
  mono: null,
};

const page = (content?: string) => {
  const doc = document.implementation.createHTMLDocument();
  if (content !== undefined) {
    const meta = doc.createElement("meta");
    meta.name = "branding";
    meta.content = content;
    doc.head.append(meta);
  }
  return doc;
};

describe("readBranding", () => {
  it("takes what the server wrote into the page", () => {
    const brand = { ...NONE, name: "Riverside", light: "/l", luna: "dark" };
    expect(readBranding(page(JSON.stringify(brand)))).toEqual(brand);
  });

  it("is todou's own on a page that says nothing, or nothing sensible", () => {
    for (const content of [undefined, "", "{", "{}", "null"]) {
      expect(readBranding(page(content)), String(content)).toEqual(NONE);
    }
  });
});

describe("brandLogoOn", () => {
  it("falls back on the other one", () => {
    const both = { ...NONE, light: "l", dark: "d" };
    expect(brandLogoOn(both, "light")).toBe("l");
    expect(brandLogoOn(both, "dark")).toBe("d");
    expect(brandLogoOn({ ...NONE, light: "l" }, "dark")).toBe("l");
    expect(brandLogoOn({ ...NONE, dark: "d" }, "light")).toBe("d");
  });

  it("is todou's own for a single-colour logo alone", () => {
    expect(brandLogoOn({ ...NONE, mono: "m" }, "light")).toBeNull();
  });
});

describe("brandLogoOnLuna", () => {
  const all = { ...NONE, light: "l", dark: "d", mono: "m" };

  it("is what was chosen", () => {
    const ways = (["light", "light-on-white", "dark", "mono"] as const).map(
      (luna) => brandLogoOnLuna({ ...all, luna }),
    );
    expect(ways).toEqual([
      { src: "l", as: "plain" },
      { src: "l", as: "plate" },
      { src: "d", as: "plain" },
      { src: "m", as: "tint" },
    ]);
  });

  it("puts whatever there is on white where the chosen one is gone", () => {
    const plated = { src: "l", as: "plate" };
    const light = { ...NONE, light: "l" };
    expect(brandLogoOnLuna({ ...light, luna: "mono" })).toEqual(plated);
    expect(brandLogoOnLuna({ ...light, luna: "dark" })).toEqual(plated);
    expect(brandLogoOnLuna({ ...NONE, dark: "d", luna: "light" })).toEqual({
      src: "d",
      as: "plate",
    });
    expect(brandLogoOnLuna(NONE)).toBeNull();
  });
});
