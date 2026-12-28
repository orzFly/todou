import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * An agent's groove is its avatar's hexagon again, 2px outside it all round
 * (T-1161). The avatar is orz's path, stretched to the size it is drawn at;
 * the groove is a path of ours. It was first worked out for a hexagon as wide
 * as its box, which orz's in a square box is not, and stood 2px from the
 * point and 3.6px from the sides.
 */

const read = (file: string) => readFileSync(file, "utf8");
const avatarSheet = read(
  resolve(process.cwd(), "node_modules/@orz/ui/dist/css/avatar.base.css"),
);
const grooveSheet = read(resolve(process.cwd(), "src/css/timeline-run.css"));

type Shape = { points: [number, number][]; stroke: number; box: number[] };

/** The corners of a path of straight lines, and what is drawn round it. */
function shapeOf(sheet: string, variable: string): Shape {
  const url = new RegExp(`${variable}: url\\("([^"]+)"\\)`).exec(sheet)?.[1];
  if (url === undefined) throw new Error(`no ${variable}`);
  const svg = decodeURIComponent(url);
  const attribute = (name: string) =>
    new RegExp(` ${name}='([^']+)'`).exec(svg)?.[1] ?? "";
  const points: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (const [, letter, rest] of attribute("d").matchAll(
    /([MLHVv]?)\s*([-\d.\s]+)/g,
  )) {
    const n = (rest ?? "").match(/-?(?:\d*\.\d+|\d+)/g)?.map(Number) ?? [];
    const [first = 0] = n;
    if (letter === "H") x = first;
    else if (letter === "V") y = first;
    else if (letter === "v") y += first;
    if (letter === "H" || letter === "V" || letter === "v") {
      points.push([x, y]);
      continue;
    }
    for (let i = 0; i + 1 < n.length; i += 2) {
      [x = 0, y = 0] = n.slice(i, i + 2);
      points.push([x, y]);
    }
  }
  return {
    points,
    stroke: Number(attribute("stroke-width")),
    box: attribute("viewBox").split(" ").map(Number),
  };
}

const ROOM = 2;
const WIDTH = 28;

describe("an agent's groove", () => {
  const avatar = shapeOf(avatarSheet, "--orz-avatar-hexagon");
  const scale = WIDTH / (avatar.box[2] ?? 0);
  // Where the avatar stands in the groove at its upper end.
  const drawn = avatar.points.map(([x, y]) => [
    ROOM + x * scale,
    ROOM + y * scale,
  ]);
  const top = Math.min(...drawn.map(([, y]) => y ?? 0));
  const tip = drawn.find(([, y]) => y === top) as number[];
  const shoulder = drawn
    .filter(([x]) => (x ?? 0) > (tip[0] ?? 0))
    .sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0))[0] as number[];

  it("draws the avatar in orz's proportions", () => {
    const height = (WIDTH * (avatar.box[3] ?? 0)) / (avatar.box[2] ?? 1);
    expect(grooveSheet).toContain(`h-[${height}px]`);
  });

  it("has the same corners, with room round them", () => {
    const head = shapeOf(grooveSheet, "--head");
    const [at, side] = head.points;
    for (const [mine, theirs] of [
      [at, tip],
      [side, shoulder],
    ]) {
      expect(Math.abs((mine?.[0] ?? 0) - (theirs?.[0] ?? 0))).toBeLessThan(0.1);
      expect(Math.abs((mine?.[1] ?? 0) - (theirs?.[1] ?? 0))).toBeLessThan(0.1);
    }
    expect(head.stroke / 2).toBeCloseTo((avatar.stroke * scale) / 2 + ROOM, 1);
  });

  it("ends below as it begins above", () => {
    const head = shapeOf(grooveSheet, "--head");
    const foot = shapeOf(grooveSheet, "--foot");
    const height = head.box[3] ?? 0;
    expect(foot.stroke).toBe(head.stroke);
    expect(foot.points.slice(0, 2)).toEqual(
      head.points.slice(0, 2).map(([x, y]) => [x, +(height - y).toFixed(2)]),
    );
  });
});
