import { describe, expect, it } from "vitest";
import {
  contrast,
  evaluateColor,
  GAMUT_MAPS,
  type Lab,
  PALETTES,
  type Rgb,
} from "./palette-colors.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["card", "checkbox", "list"] });

const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
  fg.map((v, i) => v * alpha + (bg[i] as number) * (1 - alpha)) as Rgb;

/** Every palette where `ink`, faded to `opacity`, is under `least` on `ground`. */
function short(ink: string, ground: string, least: number, opacity = 1) {
  return PALETTES.flatMap(({ label, tokens }) =>
    Object.entries(GAMUT_MAPS).flatMap(([map, gamut]) => {
      const [fg, bg] = [ink, ground].map((c) =>
        gamut(evaluateColor(c, tokens) as Lab),
      ) as [Rgb, Rgb];
      const ratio = contrast(over(fg, bg, opacity), bg);
      return ratio < least ? [`${label} (${map}) ${ratio.toFixed(2)}:1`] : [];
    }),
  );
}

const opacityOf = (chain: string) => {
  const { opacity } = look.of(chain);
  if (opacity === undefined) return 1;
  return opacity.endsWith("%")
    ? Number.parseFloat(opacity) / 100
    : Number(opacity);
};

// What is quieter than the rest of its kind is still to be read or to be found
// (T-1166): words at 4.5:1, a box's edge at 3:1, in every palette.
describe("what stands back", () => {
  it("measures every palette", () => {
    expect(PALETTES.length).toBeGreaterThan(20);
  });

  it("keeps the edge of a list's unticked box at 3:1", () => {
    const row = opacityOf(".todou-issue-row .todou-issue-row-select");
    expect(
      opacityOf(
        ".todou-status-heading .todou-status-heading-box[data-state=unchecked]",
      ),
    ).toBe(row);
    expect(short("var(--orz-control-edge)", "var(--orz-card)", 3, row)).toEqual(
      [],
    );
    // Fuller once it is wanted: it is quiet until then.
    expect(row).toBeLessThan(1);
    expect(
      opacityOf(".todou-issue-row[data-current] .todou-issue-row-select"),
    ).toBe(1);
  });

  it("writes a project nobody has been to in the quiet ink, unfaded", () => {
    const place = "a.todou-home-sidebar-place[data-never-visited]";
    expect(opacityOf(place)).toBe(1);
    expect(look.of(place).color).toBe("var(--orz-muted-foreground)");
    expect(
      short("var(--orz-muted-foreground)", "var(--orz-sidebar)", 4.5),
    ).toEqual([]);
    expect(opacityOf(`${place} .orz-avatar`)).toBeLessThan(1);
    expect(opacityOf(`${place}[data-current] .orz-avatar`)).toBe(1);
  });

  it("writes a resolved comment in the quiet ink, unfaded", () => {
    const thread = ".todou-spec-thread-card .todou-spec-thread[data-resolved]";
    expect(opacityOf(thread)).toBe(1);
    expect(look.of(thread).color).toBe("var(--orz-muted-foreground)");
    expect(
      short("var(--orz-muted-foreground)", "var(--orz-card)", 4.5),
    ).toEqual([]);
    expect(opacityOf(`${thread} .orz-avatar`)).toBeLessThan(1);
    expect(opacityOf(".todou-spec-thread[data-resolved]")).toBe(1);
    // On the tone the quoted lines stand on, the quiet ink falls short on ten
    // dark sides; orz has one for that.
    expect(
      look.of(".todou-spec-thread .todou-spec-thread-quote")[
        "--orz-muted-foreground"
      ],
    ).toBe("var(--orz-muted-foreground-raised)");
  });

  it("keeps a version's counts at 4.5:1 on the lid that waits for the reader", () => {
    const count = (kind: string, card = ".orz-card--intent-warning") =>
      look
        .of(`${card} .todou-spec-version-card-total.diff-${kind}-text`)
        .color?.replace(/\s+/g, " ") as string;
    const plain = ".todou-spec-version-card";
    for (const kind of ["addition", "deletion"]) {
      expect(count(kind, plain)).toBe(`var(--orz-diff-${kind}-ink)`);
      expect(count(kind)).not.toBe(count(kind, plain));
    }
    // The lid as orz tints it on a light side; a dark one is well clear.
    const light = PALETTES.filter(({ scheme }) => scheme === "light");
    expect(light.length).toBeGreaterThan(8);
    const lid = "color-mix(in oklab, var(--orz-warning) 12%, var(--orz-muted))";
    const under = (kind: string) =>
      short(count(kind), lid, 4.5).filter((line) => line.includes("/light"));
    expect(under("addition")).toEqual([]);
    expect(under("deletion")).toEqual([]);
    expect(short(count("deletion", plain), lid, 4.5)).not.toEqual([]);
  });
});
