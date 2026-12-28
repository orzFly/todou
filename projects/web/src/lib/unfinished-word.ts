/**
 * Whether a send would take a word its input method has not finished
 * (T-1234). Pinyin stands in the box as the letters typed, `ni hao ma`, until
 * the reader picks 你好吗 for them, and a send in between posted the letters.
 *
 * Every form of the app is held at the document (`holdFormsForWords`); what
 * sends without one asks `wordUnfinished` first. A send held here is pressed
 * again once the word is picked: going on by itself, it would take a comment
 * whose second half is still to be typed.
 */

type Word = { text: string; box: EventTarget | null };

/** The word being composed. */
let open: Word | null = null;
/** The last one that ended, and when. */
let ended: (Word & { at: number }) | null = null;
/** When the press under way, or the last one, began; null after a key. */
let pressed: number | null = null;

/** An engine may end the word a little ahead of telling the page of the press. */
const AHEAD_MS = 100;

/**
 * Letters, or bopomofo, still to be turned into something else. Hangul and
 * kana may stand as they are. Android composes every word it types, the
 * English ones too, so there it takes the gap between two syllables.
 */
function unconverted(text: string): boolean {
  return /\bAndroid\b/.test(navigator.userAgent)
    ? /[a-z][ '’][a-z]/i.test(text)
    : /[a-z\u3105-\u312f\u31a0-\u31bf]/i.test(text);
}

/** Follows what is composed in `doc`: the page, or a window opened from it. */
export function watchWords(doc: Document): void {
  const on = <K extends keyof DocumentEventMap>(
    type: K,
    hear: (event: DocumentEventMap[K]) => void,
  ) => doc.addEventListener(type, hear, { capture: true, passive: true });
  const end = (text: string, box: EventTarget | null) => {
    open = null;
    ended = { text, box, at: performance.now() };
  };
  on("compositionstart", (event) => {
    open = { text: "", box: event.target };
  });
  on("compositionupdate", (event) => {
    open = { text: event.data, box: event.target };
  });
  on("compositionend", (event) => end(event.data, event.target));
  // Safari now and then leaves the end of a word out, and nothing could be
  // sent any more: a box left, or typed in plainly, is composing nothing.
  on("focusout", (event) => {
    if (open?.box === event.target && open !== null) end(open.text, open.box);
  });
  on("input", (event) => {
    if ((event as InputEvent).isComposing === false) open = ended = null;
  });
  on("pointerdown", () => {
    pressed = performance.now();
  });
  // A press moves the focus to the button, or to nowhere, and an iPhone ends
  // the word on its letters with that: the box keeps the focus instead, and
  // the word can still be picked. The click comes all the same.
  doc.addEventListener(
    "mousedown",
    (event) => {
      if (open === null || !unconverted(open.text)) return;
      if ((event.target as Element).closest("button") === null) return;
      event.preventDefault();
    },
    { capture: true },
  );
  // A word ended by a key was ended on purpose: Enter takes the letters.
  on("keydown", () => {
    pressed = null;
  });
}

/**
 * Asked by a send before it reads the box. A browser may have ended the word
 * on the press all the same, and left its letters in the text; the box gets
 * the focus back.
 */
export function wordUnfinished(): boolean {
  if (open !== null) return unconverted(open.text);
  if (ended === null || pressed === null) return false;
  if (ended.at < pressed - AHEAD_MS || !unconverted(ended.text)) return false;
  (ended.box as HTMLElement | null)?.focus?.();
  // Said once: pressed again, the letters are what the reader means.
  ended = null;
  return true;
}

/** Holds every form on the page while a word in it is unfinished. */
export function holdFormsForWords(doc: Document): void {
  doc.addEventListener(
    "submit",
    (event) => {
      if (!wordUnfinished()) return;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true },
  );
}
