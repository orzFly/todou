import type { Plugin } from "vite";
import {
  BODY,
  FRAMES_A_SECOND,
  LIST_CLIP,
  MOVES,
  type Move,
  type Pose,
  SHEET,
  still,
} from "./runner.ts";

/**
 * What stands in the window until the scripts have drawn the app (T-1216): the
 * runner, ticking its list off or throwing it up, whichever this page draws.
 *
 * It is markup and CSS alone, since no script of ours is there yet, and nothing
 * it needs is asked for: on the connections it is meant for, a file of its own
 * would come after it was wanted. Nor does it wait for the app's stylesheets
 * (`late-sheets.ts`). It takes its styles along when it goes
 * (`src/lib/opening-screen.ts`).
 *
 * The server cuts it out, or puts the instance's logo in the runner's place,
 * where an instance admin has asked for that (`http/branded-shell.ts`); it
 * finds the parts by the comments round them.
 */
const SLOT = "<!-- opening -->";
const PICTURE_SIDE = 80;

const placed = (value: number) => Number(value.toFixed(3));
const attribute = (name: string, value: string) =>
  value === "" ? "" : ` ${name}="${value}"`;

/**
 * A move with every one of its frames drawn, laid out in a grid behind a
 * window one frame wide, and an animation that goes from frame to frame.
 *
 * `transform` is what the browser can animate while the page's own thread is
 * busy, and reading the app's scripts keeps it busy for most of the wait on a
 * phone. The shapes themselves cannot be: Safari ignores `d` in CSS. A square
 * grid keeps every frame near the window, where the browser has it drawn.
 */
function filmOf(id: string, move: Move): { css: string; html: string } {
  const [left, top, width, height] = move.box;
  // First the drawing itself, which is what there is with the animation off.
  const frames: Pose[] = [still];
  const known = new Map([[JSON.stringify(still), 0]]);
  const order = Array.from({ length: move.frames }, (_, i) => {
    const pose = move.at(i);
    const key = JSON.stringify(pose);
    let at = known.get(key);
    if (at === undefined) {
      at = frames.push(pose) - 1;
      known.set(key, at);
    }
    return at;
  });
  const columns = Math.ceil(Math.sqrt(frames.length));
  const lines = Math.ceil(frames.length / columns);

  // Many frames have the same thing written on the sheet, or the same face.
  const parts = new Map<string, string>();
  const part = (markup: string, transform: string) => {
    const name = parts.get(markup) ?? `${id}${parts.size}`;
    parts.set(markup, name);
    return `<use href="#${name}"${attribute("transform", transform)}/>`;
  };
  const drawn = frames.map((pose, i) => {
    const x = (i % columns) * width - left;
    const y = Math.floor(i / columns) * height - top;
    const sheet = part(
      `<path class="b" d="${SHEET}"/>${pose.rows}`,
      pose.sheet,
    );
    const body = part(
      `<path class="a" d="${BODY}"/><path class="k" d="${pose.eyes}"${attribute("transform", pose.look)}/><g class="k" opacity=".48"><ellipse cx="22" cy="44" rx="2.1" ry="1.7"/><circle cx="26" cy="47" r="1.4"/></g>`,
      pose.body,
    );
    return `<g transform="translate(${x} ${y})">${sheet}<path class="l" d="${pose.limbs}"/>${body}</g>`;
  });
  const defs = [...parts].map(
    ([markup, name]) => `<g id="${name}">${markup}</g>`,
  );
  if (frames.some(({ rows }) => rows.includes('class="list"'))) {
    defs.push(
      `<clipPath id="opening-list"><path d="${LIST_CLIP}"/></clipPath>`,
    );
  }

  const stops = order.map((frame, i) => {
    const x = placed((-(frame % columns) * 100) / columns);
    const y = placed((-Math.floor(frame / columns) * 100) / lines);
    return `${placed((i / move.frames) * 100)}%{transform:translate(${x}%,${y}%)}`;
  });
  const scale = PICTURE_SIDE / 64;
  const seconds = placed(move.frames / FRAMES_A_SECOND);
  return {
    css:
      `.opening .${id}{width:${width * scale}px;height:${height * scale}px;margin-top:${(width - height) * scale}px}` +
      `.${id} svg{width:${columns * 100}%;height:${lines * 100}%;animation:${id} ${seconds}s step-end 1s infinite}` +
      `@keyframes ${id}{${stops.join("")}}`,
    html: `<div class="${id}"><svg viewBox="0 0 ${columns * width} ${lines * height}"><defs>${defs.join("")}</defs>${drawn.join("")}</svg></div>`,
  };
}

/**
 * The box of whichever picture it is. A second passes before any of it shows,
 * from the first frame the browser could draw: a page that opens in less, as
 * on a desk with a fair connection, never flashes a picture at the reader. The
 * wait is an animation's, so that it too runs while the page is busy.
 *
 * The page is a dark one by the class the theme's paint guard gave it, which
 * is what the ground goes by. Under forced colours the ground is the system's
 * and may be either, so the sheet takes the colour of its text.
 *
 * The parts are told apart by one class and nothing round it: what a `use`
 * draws is a tree of its own, where no selector sees `.opening`.
 */
const FRAME = `
.opening{position:fixed;inset:0 0 10%;display:grid;place-items:center;opacity:0;animation:opening .15s 1s forwards}
@keyframes opening{to{opacity:1}}
.opening i{width:72px;height:72px;background:var(--light) center/contain no-repeat;animation:opening-logo 1.8s ease-in-out 1s infinite}
.dark .opening i{background-image:var(--dark)}
@keyframes opening-logo{50%{opacity:.35}}
@media(prefers-reduced-motion:reduce){.opening i{animation:none}}
`;
const RUNNER = `
.opening{--a:#C66D1A;--b:#24292F;--c:#FFF9E9;--d:#FFC35C;--k:#241B17}
.dark .opening{--a:#FFAC49;--b:#F6EEDC;--c:#24292F;--d:#A6580F;--k:#261D18}
@media(forced-colors:active){:root .opening{--a:#C66D1A;--b:CanvasText;--c:Canvas;--d:Canvas;--k:#241B17}}
.opening div{overflow:hidden}
.opening svg{display:block;max-width:none;will-change:transform}
.a{fill:var(--a)}
.b{fill:var(--b)}
.k{fill:var(--k)}
.c,.d,.l{fill:none;stroke-linecap:round;stroke-linejoin:round}
.c{stroke:var(--c);stroke-width:4.2}
.d{stroke:var(--d);stroke-width:4}
.l{stroke:var(--a);stroke-width:8.4}
.list{clip-path:url(#opening-list)}
.opening .toss,.opening.tossing .tick{display:none}
.opening.tossing .toss{display:block}
@media(prefers-reduced-motion:reduce){.opening div svg{animation:none}}
`;
const CHOOSE =
  'Math.random()<.5&&document.currentScript.parentNode.classList.add("tossing")';

const packed = (css: string) => css.replaceAll("\n", "");

export function openingMarkup(): string {
  const tick = filmOf("tick", MOVES.ticking);
  const toss = filmOf("toss", MOVES.tossing);
  return (
    `<!-- opening --><div class="opening" aria-hidden="true"><style>${packed(FRAME)}</style>` +
    `<!-- opening-runner --><style>${tick.css}${toss.css}${packed(RUNNER)}</style>${tick.html}${toss.html}<script>${CHOOSE}</script><!-- /opening-runner -->` +
    "</div><!-- /opening -->"
  );
}

export function opening(): Plugin {
  return {
    name: "todou-opening",
    // The app's page only, as the paint guard's is.
    transformIndexHtml(html, { path }) {
      if (path !== "/index.html") return html;
      if (!html.includes(SLOT))
        throw new Error(`index.html has no ${SLOT} placeholder`);
      return html.replace(SLOT, openingMarkup);
    },
  };
}
