/**
 * Words that are hard to read: those under 4.5:1 against what is drawn under
 * them (WCAG 2), measured on a picture taken with the words made clear, so a
 * gradient, a picture and a scrim count as what they come out as.
 */

/** Runs in the page: where words stand, and then hides them. */
function noteWords(shortNames) {
  const known = new Set(shortNames);
  const isPart = (el) =>
    [...el.classList].some((c) => known.has(c) || c.startsWith("todou-"));
  const style = document.createElement("style");
  style.id = "look-compare-faint";
  style.textContent =
    "*,*::before,*::after{transition:none!important;animation:none!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important;caret-color:transparent!important}";
  const words = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const text = node.data.trim();
    // A picture in the shape of a letter has colours of its own.
    if (!/[\p{L}\p{N}\p{P}]/u.test(text)) continue;
    const el = node.parentElement;
    if (
      el.closest(
        ":disabled,[aria-disabled=true],[data-disabled]:not([data-disabled=false]),script,style,.sr-only",
      )
    ) {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const line = range.getClientRects()[0];
    if (!line || line.width < 2 || line.height < 6) continue;
    let left = Math.max(0, line.left);
    let top = Math.max(0, line.top);
    let right = Math.min(innerWidth, line.right);
    let bottom = Math.min(innerHeight, line.bottom);
    let opacity = 1;
    for (let up = el; up; up = up.parentElement) {
      const style = getComputedStyle(up);
      opacity *= Number(style.opacity);
      if (up !== document.body && style.overflow !== "visible") {
        const box = up.getBoundingClientRect();
        left = Math.max(left, box.left);
        top = Math.max(top, box.top);
        right = Math.min(right, box.right);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    if (right - left < 2 || bottom - top < 6 || opacity < 0.05) continue;
    // Something may lie over it.
    const hit = document.elementFromPoint(
      left + Math.min((right - left) / 2, 30),
      (top + bottom) / 2,
    );
    // Under an open menu the page feels no pointer, and nothing answers.
    if (hit === null || hit === document.documentElement) continue;
    if (!(hit.contains(el) || el.contains(hit))) continue;
    let own = el;
    while (own && !isPart(own)) own = own.parentElement;
    words.push({
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      ink: getComputedStyle(el).color,
      size: getComputedStyle(el).fontSize,
      opacity,
      text: text.slice(0, 32),
      on: (own ?? el).classList,
    });
  }
  document.head.append(style);
  return words.map((word) => ({ ...word, on: [...word.on] }));
}

/** Runs in the page: how each word stands out, off the picture without them. */
async function measureWords(png, words) {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const options = { willReadFrequently: true };
  const picture = new OffscreenCanvas(image.width, image.height).getContext(
    "2d",
    options,
  );
  picture.drawImage(image, 0, 0);
  const dot = new OffscreenCanvas(1, 1).getContext("2d", options);
  const light = (rgb) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const v = rgb[i] / 255;
      return (
        sum + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  const ratios = words.map(({ x, y, width, height, ink, opacity }) => {
    const { data } = picture.getImageData(
      Math.round(x),
      Math.round(y),
      Math.max(1, Math.round(width)),
      Math.max(1, Math.round(height)),
    );
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      for (let k = 0; k < 3; k++) sum[k] += data[i + k];
    }
    const ground = sum.map((v) => v / (data.length / 4));
    dot.globalAlpha = 1;
    dot.fillStyle = `rgb(${ground.join()})`;
    dot.fillRect(0, 0, 1, 1);
    dot.globalAlpha = opacity;
    dot.fillStyle = ink;
    dot.fillRect(0, 0, 1, 1);
    const drawn = light(dot.getImageData(0, 0, 1, 1).data);
    const [more, less] = [drawn, light(ground)].sort((a, b) => b - a);
    return (more + 0.05) / (less + 0.05);
  });
  document.getElementById("look-compare-faint").remove();
  return ratios;
}

/** The faintest word of each part that has one under `least`. */
export async function faintWords(side, least = 4.5) {
  const run = async (fn, ...args) => {
    const { result, exceptionDetails } = await side.page.send(
      "Runtime.evaluate",
      {
        expression: `(${fn})(...${JSON.stringify(args)})`,
        returnByValue: true,
        awaitPromise: true,
      },
      60_000,
    );
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description);
    }
    return result.value;
  };
  const words = await run(noteWords, Object.values(side.shortNames));
  const ratios = await run(measureWords, await side.screenshot(), words);
  const parts = Object.fromEntries(
    Object.entries(side.shortNames).map(([long, short]) => [short, long]),
  );
  const found = new Map();
  words.forEach(({ on, text, size, x, y }, i) => {
    if (ratios[i] >= least) return;
    const part =
      on
        .map((name) => parts[name] ?? name)
        .filter((name) => /^(todou|orz)-/.test(name))
        .join(".") || "no part";
    const known = found.get(part);
    if (known && known.ratio <= ratios[i]) known.words++;
    else {
      found.set(part, {
        part,
        text,
        size,
        at: `${Math.round(x)},${Math.round(y)}`,
        ratio: ratios[i],
        words: (known?.words ?? 0) + 1,
      });
    }
  });
  return [...found.values()].sort((a, b) => a.ratio - b.ratio);
}
