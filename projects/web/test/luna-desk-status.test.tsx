import { Button } from "@orz/ui/components/button";
import { render } from "@testing-library/react";
import { CANONICAL_STATUSES } from "@todou/shared";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import {
  type StatusFace,
  StatusGlyph,
  StatusName,
  StatusPill,
} from "../src/components/issue/status-pill.tsx";
import { contrast, evaluateColor, GAMUT_MAPS } from "./palette-colors.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({
  orz: ["button"],
  extra: '@import "./skins/luna-desk/skin.css";',
  container: 400,
});

const face = (category: StatusFace["category"]): StatusFace => ({
  name: "A status",
  color: "#3b82f6",
  category,
  progress: 0.5,
});

/** The glyph before a status's name, or before a reference to a card in it. */
const glyphIn = (place: "badge" | "reference", status: StatusFace) => {
  const { container } = render(
    place === "badge" ? (
      <StatusPill status={status} />
    ) : (
      <a
        href="/projects/p/issues/1"
        className="todou-rich-chip"
        data-ref-chip=""
      >
        <StatusGlyph status={status} className="todou-issue-link-icon" />
      </a>
    ),
  );
  return container.querySelector(".todou-status-glyph") as Element;
};

describe("Luna Desk: a status is a glass orb (T-1222)", () => {
  it.each(["badge", "reference"] as const)(
    "in place of the cup, in a %s",
    (place) => {
      for (const category of ["open", "closed", "deleted"] as const) {
        const glyph = glyphIn(place, face(category));
        expect(look.on(glyph)).toMatchObject({
          "--glass": "var(--todou-status, var(--dim))",
          "background-color": "var(--glass)",
          "border-top-left-radius": "50%",
        });
        expect(glyph.children.length).toBeGreaterThan(0);
        for (const line of glyph.children)
          expect(look.on(line).display).toBe("none");
      }
    },
  );

  it("is as large in a button as in a line of words", () => {
    const button = (
      <div className="todou-issue-row">
        <span className="todou-issue-row-status">
          <Button variant="ghost" size="xs">
            <StatusPill status={face("open")} />
          </Button>
        </span>
      </div>
    );
    const { container } = render(button);
    const glyph = container.querySelector(".todou-status-glyph") as Element;
    for (const at of [glyph, glyphIn("badge", face("open"))])
      expect(look.on(at)).toMatchObject({ width: "11px", height: "11px" });
    expect(look.on(glyphIn("reference", face("open"))).width).toBe("0.85em");
  });

  it("writes the name alone as it writes one in a badge", () => {
    const type = (element: ReactElement) => {
      const { container } = render(element);
      const own = look.on(container.firstElementChild as Element);
      return ["font-size", "line-height", "font-weight"].map((p) => own[p]);
    };
    expect(type(<StatusName status={face("open")} />)).toEqual(
      type(<StatusPill status={face("open")} />),
    );
  });

  it("has the lid on when the status is a closed one, and no other", () => {
    const over = (category: StatusFace["category"]) =>
      look.on(glyphIn("badge", face(category)))["background-image"];
    expect(over("open")).toMatch(/^radial-gradient\(/);
    expect(over("deleted")).toBe(over("open"));
    // The lid, then the gap under it, over the glass.
    expect(over("closed")).toMatch(
      /^linear-gradient\(\s*color-mix\(.*\) 27%,\s*var\(--paper\) 27% 45\.5%.*radial-gradient\(/s,
    );
  });

  it("can be told by the lid, whatever the colour of the glass", () => {
    const image = look.on(glyphIn("badge", face("closed")))["background-image"];
    const lid = /color-mix\(in oklab, var\(--glass\), #000 \d+%\)/.exec(
      image,
    )?.[0] as string;
    const white = GAMUT_MAPS.clip(evaluateColor("#fff", {}));
    for (const color of [
      ...CANONICAL_STATUSES.map((status) => status.color),
      "#ffffff",
      "#ffff00",
      "#00ffff",
    ]) {
      const ink = GAMUT_MAPS.clip(evaluateColor(lid, { glass: color }));
      expect(contrast(ink, white), color).toBeGreaterThanOrEqual(3);
    }
  });

  it("is the cup again where colours are the reader's own", () => {
    const own = { forcedColors: true };
    for (const place of ["badge", "reference"] as const) {
      const glyph = glyphIn(place, face("closed"));
      expect(look.on(glyph, own)["background-image"]).toBeUndefined();
      for (const line of glyph.children)
        expect(look.on(line, own).display).not.toBe("none");
    }
  });
});
