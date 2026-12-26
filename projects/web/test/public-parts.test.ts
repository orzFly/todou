import { describe, expect, it } from "vitest";
import { type Media, todouLook } from "./todou-look.ts";

/**
 * The parts that stand for no module and are drawn all over the client. Each
 * took the place of the same few classes on many tags, so it says exactly
 * what they said, at rest and in every state (T-1077).
 */
const PARTS: Record<string, string> = {
  "todou-code": "font-mono",
  "todou-emphasis": "font-medium",
  "todou-emphasis--tone-foreground": "text-foreground",
  "todou-note": "text-muted-foreground",
  "todou-note--size-xs": "text-ui-sm",
  "todou-note--size-ui-sm": "text-ui-sm",
  "todou-note--size-sm": "text-ui",
  "todou-note--size-ui": "text-ui",
  "todou-online-dot": "size-2 rounded-full bg-success",
  "todou-page-title": "font-heading text-title font-semibold",
  "todou-plain-link": "hover:underline",
  "todou-quiet-button":
    "text-muted-foreground hover:text-foreground aria-expanded:text-foreground",
  "todou-quiet-icon": "size-3.5 text-muted-foreground",
};

describe("the public parts", async () => {
  const look = await todouLook();
  const drawn = (classes: string, how: Media & { state: string }) => {
    const element = document.createElement("i");
    element.className = classes;
    return look.on(element, how);
  };

  it.each(Object.entries(PARTS))("%s says %s", (part, classes) => {
    for (const media of [{}, { touch: true }, { dark: true }]) {
      for (const state of ["", ":hover", ":focus-visible", ":active"]) {
        const how = { ...media, state };
        expect(drawn(part, how), state).toEqual(drawn(classes, how));
      }
    }
    const pointed = { state: ":hover" };
    expect(drawn(part, pointed)).not.toEqual(drawn("", pointed));
  });

  it("keeps the ink of a quiet button while what it opens is open", () => {
    const open = '.todou-quiet-button[aria-expanded="true"]';
    for (const state of ["", ":hover"]) {
      expect(look.of(`${open}${state}`).color).toBe("var(--orz-foreground)");
    }
  });
});
