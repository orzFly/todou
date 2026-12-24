/** One page of two builds, held against each other. */
import { pixelsApart } from "./picture.mjs";
import { PageFailed } from "./side.mjs";

/** How each state is forced, on the part itself and on what it is in. */
const STATES = {
  hover: { self: ["hover"], above: ["hover"] },
  "focus-visible": {
    self: ["focus", "focus-visible", "focus-within"],
    above: ["focus-within"],
  },
  active: { self: ["hover", "active"], above: ["hover", "active"] },
};
/** Elements whose values are fetched at once; the ones past it are counted. */
const DETAILED = 250;

/**
 * How far a box may be from where the other side has it, in px. The same words
 * in the same type come out up to 0.16 px longer from one load to the next,
 * and carry what follows them on the line.
 */
const NUDGE = 0.25;
const moved = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > NUDGE);

/** What the browser answers in px as it was laid out, whatever was asked. */
const LAID_OUT =
  /^(?:width|height|left|right|top|bottom|(?:transform|perspective)-origin|grid-template-(?:columns|rows))$/;
/** Whether two values of such a property are the same but for that. */
function barelyMoved(name, x, y) {
  if (!LAID_OUT.test(name)) return false;
  const [a, b] = [x, y].map((value) => value.split(" ").map(Number.parseFloat));
  return (
    a.length === b.length && ![...a, ...b].some(Number.isNaN) && !moved(a, b)
  );
}

const pathsOf = ({ shape, parents }) => {
  const tags = shape.split(",");
  const count = new Map();
  const paths = [];
  tags.forEach((tag, i) => {
    const parent = parents[i];
    const key = `${parent} ${tag}`;
    const nth = (count.get(key) ?? 0) + 1;
    count.set(key, nth);
    paths.push(`${parent < 0 ? "" : `${paths[parent]}>`}${tag}:${nth}`);
  });
  return paths;
};

/** Which element of `before` stands where each of `after` does. */
function pair(before, after) {
  if (
    before.shape === after.shape &&
    before.parents.join() === after.parents.join()
  ) {
    return { places: after.numbers.map((_, i) => i), gone: [], added: [] };
  }
  const from = new Map(pathsOf(before).map((path, i) => [path, i]));
  const added = [];
  const places = pathsOf(after).map((path) => {
    const found = from.get(path);
    if (found === undefined) added.push(path);
    from.delete(path);
    return found ?? -1;
  });
  return { places, gone: [...from.keys()], added };
}

/** The properties two elements disagree on. */
function differences(b, a, where) {
  const out = [];
  let slight = false;
  const add = (property, before, after) =>
    out.push({
      ...where,
      label: a.label,
      words: a.words.trim().slice(0, 40) || a.classes,
      property,
      before,
      after,
    });
  if (b.words !== a.words) add("words", b.words, a.words);
  if (moved(b.box, a.box)) {
    add("box", b.box.join(" "), a.box.join(" "));
  }
  for (const pseudo of new Set([
    ...Object.keys(b.styles),
    ...Object.keys(a.styles),
  ])) {
    const [x, y] = [b.styles[pseudo], a.styles[pseudo]];
    if (x === undefined || y === undefined) {
      add(pseudo, x ? "drawn" : "absent", y ? "drawn" : "absent");
      continue;
    }
    for (const name of Object.keys(y)) {
      if (x[name] === y[name]) continue;
      if (barelyMoved(name, x[name], y[name])) slight = true;
      else add(`${pseudo}${pseudo && " "}${name}`, x[name], y[name]);
    }
  }
  // The numbers differed, so something did, however short.
  if (out.length === 0 && !slight) {
    add("something", "unlike", "alike when asked again");
  }
  return out;
}

/** Everything read once, on both sides, with the values where they differ. */
async function readBoth(sides, frame, where) {
  const [before, after] = await Promise.all(
    sides.map((side) => side.call("read", frame)),
  );
  const { places, gone, added } = pair(before, after);
  const off = after.numbers.flatMap((number, i) => {
    const at = places[i];
    return at >= 0 &&
      (before.numbers[at] !== number || moved(before.boxes[at], after.boxes[i]))
      ? [i]
      : [];
  });
  const found = [];
  if (off.length > 0) {
    const some = off.slice(0, DETAILED);
    const [b, a] = await Promise.all([
      sides[0].call(
        "detail",
        some.map((i) => places[i]),
      ),
      sides[1].call("detail", some),
    ]);
    const paths = pathsOf(after);
    some.forEach((i, n) => {
      found.push(
        ...differences(b[n], a[n], {
          ...where,
          path: paths[i],
          parent: paths[after.parents[i]],
        }),
      );
    });
  }
  return {
    before,
    after,
    places,
    found,
    nudged: after.boxes.filter(
      (box, i) =>
        places[i] >= 0 && before.boxes[places[i]].join() !== box.join(),
    ),
    more: Math.max(0, off.length - DETAILED),
    shape: { gone, added },
  };
}

/** The elements whose class list is not the one they had. */
async function relisted(sides, places) {
  const [before, after] = await Promise.all(
    sides.map((side) => side.call("lists")),
  );
  return places.flatMap((at, i) =>
    at >= 0 && before[at] !== after[i] ? [i] : [],
  );
}

/**
 * What to force states on: every part of the build after, every element whose
 * class list is not the one it had, whether it has a class of ours now or not,
 * and what a class hangs a state on from around it (`has-[a:focus-visible]:…`).
 * Each kind once a run: `seen` holds those done before, on this or another
 * page, told by what the element is on both sides, since two that were drawn
 * apart may share a class by now.
 */
async function partsToForce(sides, places, seen) {
  const [before, after] = await Promise.all(
    sides.map((side) => side.call("kinds")),
  );
  const differing = await relisted(sides, places);
  const inner = new Set(before.inner);
  const wanted = new Set([
    ...(await sides[1].call("candidates")),
    ...differing,
    ...after.inner,
    ...places.flatMap((at, i) => (inner.has(at) ? [i] : [])),
  ]);
  const picked = [...wanted]
    .sort((a, b) => a - b)
    .filter((i) => {
      if (places[i] < 0) return false;
      const kind = `${before.kinds[places[i]]} ${after.kinds[i]}`;
      if (seen.has(kind)) return false;
      seen.add(kind);
      return true;
    });
  return picked.length === 0
    ? []
    : await sides[1].call("parts", picked, differing);
}

/**
 * Forces every state on every part that has not had it done elsewhere. A
 * change of state restyles the whole page, so all parts that are not inside
 * one another take it at once; a part inside another waits for a turn of its
 * own, in which the outer one is in the state too, as under a real pointer.
 */
async function forceStates(sides, { after, places }, { seen, given }, told) {
  const parts = (given ?? (await partsToForce(sides, places, seen))).filter(
    ({ place }) => places[place] >= 0,
  );
  if (parts.length === 0) return { parts, read: 0, found: [], more: 0 };
  const paths = pathsOf(after);

  // Every element as each side counts them, the ones only one side has left
  // out. The protocol names elements by ids of its own, given in the order
  // the marked ones stand.
  const both = (list) => list.filter((i) => places[i] >= 0);
  const on = [(i) => places[i], (i) => i];
  const marked = [
    ...new Set(parts.flatMap(({ place, above }) => [place, ...both(above)])),
  ];
  const nodes = await Promise.all(
    sides.map(async (side, n) => {
      const own = marked.map(on[n]).sort((a, b) => a - b);
      await side.call("mark", own);
      const ids = await side.nodeIds();
      await side.call("unmark");
      return new Map(own.map((place, i) => [place, ids[i]]));
    }),
  );
  const force = (n, classes) =>
    Promise.all(
      [...classes].map(([i, names]) =>
        sides[n].force(nodes[n].get(on[n](i)), names),
      ),
    );

  const depth = new Map(parts.map(({ place }) => [place, 0]));
  const turns = [];
  for (const part of parts) {
    // In the order they stand, so an outer part has its depth already.
    const outer = part.above.filter((i) => depth.has(i));
    const at = Math.max(-1, ...outer.map((i) => depth.get(i))) + 1;
    depth.set(part.place, at);
    turns[at] ??= [];
    turns[at].push(part);
  }

  const found = [];
  let read = 0;
  let more = 0;
  for (const turn of turns) {
    const owner = new Map();
    for (const part of turn) {
      for (const i of both(part.reach)) if (!owner.has(i)) owner.set(i, part);
      owner.set(part.place, part);
    }
    const reach = [...owner.keys()];
    for (const [state, { self, above }] of Object.entries(STATES)) {
      const classes = new Map();
      for (const part of turn) {
        for (const i of both(part.above)) classes.set(i, above);
      }
      for (const { place } of turn) classes.set(place, self);
      const [b, a] = await Promise.all(
        sides.map(async (side, n) => {
          await force(n, classes);
          return await side.call("again", reach.map(on[n]));
        }),
      );
      read += reach.length;
      await told(true);
      const unlike = reach.filter((_, i) => a[i] !== b[i]);
      const off = unlike.slice(0, DETAILED);
      more += unlike.length - off.length;
      if (off.length > 0) {
        const [x, y] = await Promise.all(
          sides.map((side, n) => side.call("detail", off.map(on[n]))),
        );
        off.forEach((i, at) => {
          found.push(
            ...differences(x[at], y[at], {
              state: `${owner.get(i).label}:${state}`,
              path: paths[i],
              parent: paths[after.parents[i]] ?? null,
            }),
          );
        });
      }
      const none = new Map([...classes.keys()].map((i) => [i, []]));
      await Promise.all(sides.map((_, n) => force(n, none)));
    }
  }
  return { parts, read, found, more };
}

/** The animations a reader who asked for less motion never sees. */
async function readMotion(sides, told) {
  const still = (rate) =>
    Promise.all(
      sides.map((side) =>
        side.page.send("Animation.setPlaybackRate", { playbackRate: rate }),
      ),
    );
  const found = [];
  await Promise.all(sides.map((side) => side.page.send("Animation.enable")));
  // An animation of 120 ms is over before anyone could ask for its first frame.
  await still(0);
  await Promise.all(sides.map((side) => side.motion("no-preference")));
  for (const frame of ["first", "last"]) {
    const read = await readBoth(sides, frame, { state: `motion, ${frame}` });
    found.push(...read.found);
    await told(false);
  }
  await Promise.all(sides.map((side) => side.motion("reduce")));
  await still(1);
  await Promise.all(sides.map((side) => side.page.send("Animation.disable")));
  return found;
}

/**
 * Compares one page and returns what it found. `wants` says whether the page
 * is asked for at all, given what it shows: the classes of ours it has in
 * either build, and whether any element has other classes than it had. `seen`
 * holds the parts done
 * before, and `given` names the ones to do instead, as another comparison of
 * the page returned them; the rules of `probes` that hit are added to `hits`.
 */
export async function comparePage(sides, spec, options) {
  try {
    return await compareStates(sides, spec, options);
  } catch (error) {
    if (error instanceof PageFailed) return { failed: error.message };
    throw error;
  }
}

async function compareStates(sides, spec, options) {
  const { environment, seen, given, wants, probes, hits, insert } = options;
  await Promise.all(sides.map((side) => side.visit(spec)));
  await Promise.all(sides.map((side) => side.call("tellColoursApart")));
  if (insert) await sides[1].call("insert", insert);
  let rest = await readBoth(sides, "rest", { state: "" });
  const shown = {
    classes: [...new Set([...rest.before.classes, ...rest.after.classes])],
    changed:
      rest.shape.gone.length + rest.shape.added.length > 0 ||
      (await relisted(sides, rest.places)).length > 0,
  };
  if (wants && !wants(shown)) return { skipped: true, shown };
  // A page can hold still for a second and yet have a block to come. What is
  // different for good is so again.
  const unlike = ({ found, shape: { gone, added } }) =>
    found.length + gone.length + added.length > 0;
  for (let again = 0; again < 2 && unlike(rest); again++) {
    await Promise.all(sides.map((side) => side.settle(spec)));
    rest = await readBoth(sides, "rest", { state: "" });
  }
  const told = async (forced) => {
    if (!probes) return;
    for (const id of await sides[1].call("hits", forced)) hits.add(id);
  };
  if (probes) {
    await sides[1].call(
      "probe",
      probes.filter(({ id }) => !hits.has(id)),
    );
    await told(false);
  }
  const states = await forceStates(sides, rest, { seen, given }, told);
  const motion = environment.motion ? await readMotion(sides, told) : [];
  await Promise.all(sides.map((side) => side.call("noCaret")));
  await Promise.all(sides.map((side) => side.call("hold", "rest")));
  const shots = await Promise.all(sides.map((side) => side.screenshot()));
  return {
    elements: rest.after.numbers.length,
    parts: states.parts.length,
    forced: states.parts,
    read: states.read,
    shown,
    found: [...rest.found, ...states.found, ...motion],
    more: rest.more + states.more,
    shape: rest.shape,
    pixels: pixelsApart(...shots, rest.nudged),
    shots,
  };
}
