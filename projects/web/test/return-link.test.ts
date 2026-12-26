import { describe, expect, it } from "vitest";
import { todouLook } from "./todou-look.ts";

/**
 * The back control in the header a phone gets, which a window made narrow
 * under a mouse gets as well. The comparison of scripts/look-compare has no
 * such window, so what the pointer does to it is held here (T-1077).
 */
describe("the back control in a narrow window's header", async () => {
  const look = await todouLook();
  const LINK = "a.todou-return-link.todou-return-link--scale-nav";
  const drawn = (ink: string) => look.words(`rounded-item px-1 py-1 ${ink}`);

  it("is grey until a mouse points at it", () => {
    for (const state of ["", ":focus-visible", ":active"]) {
      expect(look.of(`${LINK}${state}`), state).toMatchObject(
        drawn("text-muted-foreground"),
      );
    }
    expect(look.of(`${LINK}:hover`)).toMatchObject(drawn("text-foreground"));
  });

  it("stays grey under a finger, which leaves a hover behind", () => {
    expect(look.of(`${LINK}:hover`, { touch: true })).toMatchObject(
      drawn("text-muted-foreground"),
    );
  });
});
