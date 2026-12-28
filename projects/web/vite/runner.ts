/**
 * The potato that runs with a to-do list held over its head, posed frame by
 * frame (T-1216). It is a drawing somebody chose, `src/assets/potato-runner.svg`,
 * and only moves: every pose starts from that file's own numbers, and `still`
 * is the file.
 *
 * Its parts are cut so that a joint never shows. The arms go with what they
 * hold up, and slide under the body at the shoulder; the legs are bent lines
 * that start inside it.
 */

type Point = readonly [number, number];
/** `matrix(a b c d e f)`, as SVG writes one. */
type Matrix = readonly [number, number, number, number, number, number];
/** A hip, a knee and a foot, and the two controls between each. */
type Leg = readonly Point[];

/** One pose, as the pieces of markup that differ from another's. */
export type Pose = {
  /** The `transform` of the sheet of paper, and what is written on it. */
  sheet: string;
  rows: string;
  /** Arms and legs, one path. */
  limbs: string;
  body: string;
  eyes: string;
  /** The `transform` of the eyes. */
  look: string;
};

export const SHEET =
  "M14 6H50Q56 6 56 12V15A9 9 0 0 0 47 24V29H18V24A9 9 0 0 0 9 15V11Q9 6 14 6Z";
export const BODY =
  "M15 46C15 40 22 38 28 35C38 30 48 34 48 42C48 49 40 53 31 53C22 53 15 52 15 46Z";
export const EYES =
  "M29 41a2.5 2.5 0 0 1 5 0v3a2.5 2.5 0 0 1-5 0ZM39 40a2.5 2.5 0 0 1 5 0v3a2.5 2.5 0 0 1-5 0Z";
const EYES_SHUT =
  "M29 43.5a1 1 0 0 1 0-2h5a1 1 0 0 1 0 2ZM39 42.5a1 1 0 0 1 0-2h5a1 1 0 0 1 0 2Z";
export const TICK = "m16 13 3 3 6-6";
export const BARS = "M32 13H47M23 23H25M32 23H41";
const TILT = "rotate(-11 32 20)";
const LEGS = "M26 49Q21 61 10 57M37 49L45 57L55 51";

/** What the rolling list is cut off by, just inside the sheet's own edges. */
export const LIST_CLIP = "M8 7.6H58V27.6H8Z";

const round = (n: number) => String(Math.round(n * 10) / 10 || 0);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const between = (a: Point, b: Point, k: number): Point => [
  mix(a[0], b[0], k),
  mix(a[1], b[1], k),
];
const clamp = (v: number) => Math.min(1, Math.max(0, v));

type Ease = (k: number) => number;
const even: Ease = (k) => k;
const gently: Ease = (k) => (1 - Math.cos(Math.PI * k)) / 2;
const gathering: Ease = (k) => k * k;
const slowing: Ease = (k) => 1 - (1 - k) ** 2;
const rolling: Ease = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);

/** The value at `t`, each key saying how it is come to from the one before. */
function along(t: number, keys: readonly [number, number, Ease?][]): number {
  const next = keys.findIndex(([at]) => t <= at);
  if (next === 0) return keys[0][1];
  if (next === -1) return keys[keys.length - 1][1];
  const [from, a] = keys[next - 1];
  const [to, b, ease = gently] = keys[next];
  return mix(a, b, ease((t - from) / (to - from)));
}

/** A smooth curve through keys that comes round to its start at 1. */
function closed(p: number, keys: readonly Point[]): number {
  const phase = p - Math.floor(p);
  const n = keys.length;
  const at = (i: number): Point => {
    const [t, v] = keys[((i % n) + n) % n];
    return [t + Math.floor(i / n), v];
  };
  const i = keys.findLastIndex(([t]) => t <= phase);
  const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
  const span = c[0] - b[0];
  const k = (phase - b[0]) / span;
  const out = ((c[1] - a[1]) / (c[0] - a[0])) * span;
  const into = ((d[1] - b[1]) / (d[0] - b[0])) * span;
  return (
    (2 * k ** 3 - 3 * k ** 2 + 1) * b[1] +
    (k ** 3 - 2 * k ** 2 + k) * out +
    (-2 * k ** 3 + 3 * k ** 2) * c[1] +
    (k ** 3 - k ** 2) * into
  );
}

const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const all = (...steps: Matrix[]) => steps.reduce(times);
const shift = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
function turn(degrees: number, x: number, y: number): Matrix {
  const r = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(r), Math.sin(r)];
  return all(shift(x, y), [c, s, -s, c, 0, 0], shift(-x, -y));
}
const stretch = (sx: number, sy: number, x: number, y: number): Matrix =>
  all(shift(x, y), [sx, 0, 0, sy, 0, 0], shift(-x, -y));
const moved = (m: Matrix, [x, y]: Point): Point => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];
const written = (m: Matrix) =>
  `matrix(${m.map((v, i) => +v.toFixed(i < 4 ? 4 : 2)).join(" ")})`;

const straight = (hip: Point, knee: Point, foot: Point): Leg => [
  hip,
  between(hip, knee, 1 / 3),
  between(hip, knee, 2 / 3),
  knee,
  between(knee, foot, 1 / 3),
  between(knee, foot, 2 / 3),
  foot,
];
const bent = (hip: Point, knee: Point, foot: Point): Leg => [
  hip,
  between(hip, knee, 0.55),
  between(knee, hip, 0.25),
  knee,
  between(knee, foot, 0.25),
  between(foot, knee, 0.55),
  foot,
];
const raised = (leg: Leg, by: number): Leg => leg.map(([x, y]) => [x, y + by]);

// The drawing's two legs are both ends of the stride: the bent one in front,
// and the curved one, cut in the middle, behind.
const FRONT = straight([37, 49], [45, 57], [55, 51]);
const BACK: Leg = [
  [26, 49],
  [24.33, 53],
  [22.17, 55.67],
  [19.5, 57],
  [16.83, 58.33],
  [13.67, 58.33],
  [10, 57],
];

/** How far off the ground it is where the legs are furthest apart. */
const FLIGHT = -1.6;

/** One leg through a stride: in front at 0, on the ground, behind at a half. */
const STRIDE: readonly (readonly [number, Leg])[] = [
  [0, raised(FRONT, FLIGHT)],
  [0.11, straight([36.5, 49], [43.5, 54.5], [51.5, 57])],
  [0.24, bent([34, 50], [38, 55], [36, 58])],
  [0.37, bent([30, 49], [28.5, 54.5], [21, 58])],
  [0.5, raised(BACK, FLIGHT)],
  [0.63, bent([26, 49], [25.5, 55.5], [14, 51.5])],
  [0.76, bent([28.5, 49], [32, 55.5], [20.5, 54])],
  [0.88, bent([34, 49], [43.5, 53], [39.5, 58])],
];

/** Up and down, over one step. */
const BOB: readonly Point[] = [
  [0, FLIGHT],
  [0.18, 0.4],
  [0.32, 1.7],
  [0.5, -0.2],
  [0.76, FLIGHT],
];

/** The hip goes with the body, the foot does not. */
const strideAt = (p: number, bob: number): Leg =>
  FRONT.map((_, joint) => {
    const on = (axis: 0 | 1) =>
      closed(
        p,
        STRIDE.map(([t, leg]) => [t, leg[joint][axis]]),
      );
    return [on(0), on(1) + bob * 0.5 * (1 - joint / 6)];
  });

const legPath = (leg: Leg) => {
  const p = leg.map(([x, y]) => `${round(x)} ${round(y)}`);
  return `M${p[0]}C${p.slice(1).join(" ")}`;
};

/** Where the body and what it holds are at `p` of a stride, and its legs. */
function running(p: number) {
  // Half a stride on it looks the same: the legs have changed places.
  const half = p - Math.floor(p * 2 + 1e-9) / 2;
  const bob = closed(half * 2, BOB);
  const sway = Math.sin(2 * Math.PI * (half * 2 - 0.12));
  const squash = 1 - (bob - FLIGHT) * 0.012;
  // What it holds up comes after, and goes a little further.
  const late = closed((half - 0.055) * 2, BOB);
  return {
    body: all(
      shift(0, bob),
      turn(sway * 1.2, 31, 50),
      stretch(2 - squash, squash, 31, 52),
    ),
    hold: all(shift(0, late * 1.25 - FLIGHT * 0.25), turn(sway * -2.2, 32, 34)),
    legs: [strideAt(half, bob), strideAt(half + 0.5, bob)]
      .map(legPath)
      .join(""),
  };
}

function limbs(body: Matrix, hands: Matrix, legs: string): string {
  const arm = (shoulder: Point, elbow: Point, hand: Point) => {
    const at = [
      moved(body, shoulder),
      between(moved(body, elbow), moved(hands, elbow), 0.6),
      moved(hands, hand),
    ].map(([x, y]) => `${round(x)} ${round(y)}`);
    return `M${at[0]}Q${at[1]} ${at[2]}`;
  };
  return (
    arm([20, 45], [7, 42], [10, 28]) + arm([43, 41], [59, 35], [56, 20]) + legs
  );
}

const eyesUp = (by: number) =>
  Math.abs(by) < 0.05 ? "" : `translate(0 ${round(by)})`;

const WRITTEN = `<path class="d" d="${TICK}"/><path class="c" d="${BARS}"/>`;

/**
 * The list with its second row ticked by `tick`, and rolled up by `roll` of a
 * row. The second row stands further in than the first, clear of the hand.
 */
function listAt(tick: number, roll: number): string {
  const row = (n: number, done: number) => {
    const low = clamp(n);
    const y = 13 + 10 * n;
    const [x, small] = [mix(20.5, 24.2, low), mix(1, 0.68, low)];
    let row = `<path class="c" d="M32 ${round(y)}H${round(mix(47, 41, low))}`;
    const dot = 1 - done / 0.3;
    if (dot > 0) {
      const middle = mix(20.5, 24, low);
      row += `M${round(middle - dot)} ${round(y)}H${round(middle + dot)}`;
    }
    row += '"/>';
    if (done > 0) {
      // It comes up whole. Drawn from its short end, a tick this size is a
      // heart on the way.
      const pop = along(done, [
        [0, 0.25],
        [0.7, 1.18, slowing],
        [1, 1],
      ]);
      const at = (dx: number, dy: number) =>
        `${round(x + dx * small * pop)} ${round(y + dy * small * pop)}`;
      const width = round(mix(4, 3, low) * pop);
      row += `<path class="d" style="stroke-width:${width}" d="M${at(-4.5, 0)}L${at(-1.5, 3)}L${at(4.5, -3)}"/>`;
    }
    return row;
  };
  return `<g class="list">${row(-roll, 1)}${row(1 - roll, tick)}${row(2 - roll, 0)}</g>`;
}

/** The file as it was handed over. */
export const still: Pose = {
  sheet: TILT,
  rows: WRITTEN,
  limbs: `M20 45Q7 42 10 28M43 41Q59 35 56 20${LEGS}`,
  body: "",
  eyes: EYES,
  look: "",
};

export const FRAMES_A_SECOND = 30;
/** Frames to one step. */
const STEP = 12;

export type Move = {
  frames: number;
  /** What the frames are cut out of: x, y, width, height. */
  box: readonly [number, number, number, number];
  at(frame: number): Pose;
};

/** Running, it ticks the second row off, and the list rolls on by one. */
const ticking: Move = {
  frames: STEP * 4,
  box: [-2, -4, 68, 68],
  at(frame) {
    const u = frame / this.frames;
    const { body, hold, legs } = running(frame / STEP / 2);
    const nod = along(u, [
      [0.1, 0],
      [0.18, 1.2],
      [0.3, 0],
    ]);
    const hands = all(shift(0, nod), hold);
    const tick = along(u, [
      [0.12, 0],
      [0.3, 1, even],
    ]);
    const roll = along(u, [
      [0.46, 0],
      [0.68, 1, rolling],
    ]);
    return {
      sheet: written(all(hands, turn(-11, 32, 20))),
      // Rolled on by a whole row, it is the list it was at the start.
      rows:
        (tick === 0 && roll === 0) || roll === 1 ? WRITTEN : listAt(tick, roll),
      limbs: limbs(body, hands, legs),
      body: written(body),
      eyes: EYES,
      look: eyesUp(
        along(u, [
          [0.02, 0],
          [0.1, -1.2],
          [0.6, -1.2],
          [0.74, 0],
        ]),
      ),
    };
  },
};

/** Running, it throws the list up, which turns over once, and catches it. */
const tossing: Move = {
  frames: STEP * 5,
  box: [-2, -28, 68, 92],
  at(frame) {
    const t = frame / FRAMES_A_SECOND;
    const [thrown, caught] = [0.36, 1.16];
    const pose = running(frame / STEP / 2);
    const dip = along(t, [
      [0, 0],
      [0.22, 3.8],
      [thrown, -3.5, gathering],
      [0.6, -1, slowing],
      [caught, -1.5],
      [caught + 0.13, 4, slowing],
      [caught + 0.36, -1.2],
      [caught + 0.52, 0],
    ]);
    const hands = all(shift(0, dip), pose.hold);
    const body = all(shift(0, dip * 0.35), pose.body);
    const up = (t - thrown) / (caught - thrown);
    const inTheAir = up > 0 && up < 1;
    const facing = Math.cos(2 * Math.PI * up);
    const sheet = inTheAir
      ? all(
          shift(0, mix(-3.5, -1.5, up) - 27 * 4 * up * (1 - up)),
          turn(7 * Math.sin(2 * Math.PI * up), 32, 18),
          // Edge on, there is still the paper's own thickness to see.
          stretch(1, Math.max(0.09, Math.abs(facing)), 32, 18),
        )
      : hands;
    return {
      sheet: written(all(sheet, turn(-11, 32, 20))),
      rows: inTheAir && facing < 0 ? "" : WRITTEN,
      limbs: limbs(body, hands, pose.legs),
      body: written(body),
      eyes: t >= 1.62 && t < 1.75 ? EYES_SHUT : EYES,
      look: eyesUp(
        along(t, [
          [0.22, 0],
          [0.42, -3],
          [0.95, -3],
          [caught + 0.1, 0],
        ]),
      ),
    };
  },
};

export const MOVES = { ticking, tossing };
