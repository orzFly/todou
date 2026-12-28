/**
 * happy-dom lays nothing out, so a board column's viewport is 0 tall and the
 * column's virtualizer (T-840) draws no card at all. setup.ts installs this for
 * every suite, because any suite that mounts the board would otherwise find
 * every column empty.
 *
 * The default is taller than any column a suite mounts, so every card is
 * drawn — the board those suites were written against.
 * `board-virtual.test.tsx` lowers it to see a window.
 */
export const boardViewport = { width: 288, height: 1_000_000 };

/** The column's scrolling element: the virtualizer's, and T-407's region. */
export function isBoardViewport(element: Element): boolean {
  return element.getAttribute("data-slot") === "board-cards";
}

/**
 * The virtualizer sizes its scrolling element by `clientWidth` and
 * `clientHeight`. Defined on the prototype rather than spied, so a suite's
 * `vi.restoreAllMocks()` keeps it; a suite that redefines these itself saves
 * this descriptor and restores to it.
 */
export function installBoardViewport(): void {
  const proto = HTMLElement.prototype;
  for (const [name, size] of [
    ["clientWidth", () => boardViewport.width],
    ["clientHeight", () => boardViewport.height],
  ] as const) {
    const native = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (isBoardViewport(this)) return size();
        return native?.get?.call(this) ?? 0;
      },
    });
  }
}

/** How far apart `layOutColumns` stands the columns, and how wide each is. */
export const COLUMN_STEP = 300;
const COLUMN_WIDTH = 288;

/**
 * The board's columns side by side, which is all a drag reads to find the
 * column under the pointer: column `i` at `i * COLUMN_STEP`, 800px tall, and
 * the board as wide as all of them. Anything else measures as it did before,
 * so it composes with `layOutCards`; undo it first.
 */
export function layOutColumns(): () => void {
  const element = Element.prototype;
  const measure = element.getBoundingClientRect;
  const columnsOf = (board: Element | null) => [
    ...(board?.querySelectorAll(":scope > [data-slot=board-column]") ?? []),
  ];
  element.getBoundingClientRect = function (this: Element) {
    const slot = this.getAttribute("data-slot");
    if (slot === "board") {
      return new DOMRect(0, 0, columnsOf(this).length * COLUMN_STEP, 800);
    }
    if (slot === "board-column") {
      const at = columnsOf(this.parentElement).indexOf(this);
      return new DOMRect(at * COLUMN_STEP, 0, COLUMN_WIDTH, 800);
    }
    return measure.call(this);
  };
  return () => {
    element.getBoundingClientRect = measure;
  };
}

/** Where a pointer is over the middle of column `index`. */
export const columnMiddle = (index: number, y = 400) => ({
  clientX: index * COLUMN_STEP + COLUMN_WIDTH / 2,
  clientY: y,
});

/** The list's top padding, which sits between the viewport's edge and its rows. */
const PADDING = 6;
/** The gap of orz's `BoardCards`, between the rows it lays out in flow. */
const GAP = 7;

function translateOf(element: Element): number {
  const match = /translateY\((-?[\d.]+)px\)/.exec(
    (element as HTMLElement).style?.transform ?? "",
  );
  return match ? Number(match[1]) : 0;
}

function viewportOf(element: Element): HTMLElement | null {
  const parent = element.parentElement;
  return parent !== null && isBoardViewport(parent) ? parent : null;
}

/**
 * A column laid out the way a browser would lay it out, so the virtualizer's
 * window can be watched moving (T-840): every viewport 600px tall with its top
 * at `top`, every card `cardHeight` tall and a drag's place as tall as its
 * inline height, the row that holds the list's height inside the viewport's
 * padding and under whatever stands in flow above it, and each row at the
 * offset its `translateY` names. Writing
 * `scrollTop`, or calling `scrollTo`, clamps to what the content allows and
 * fires `scroll` a task later, which is what the virtualizer listens to and
 * happy-dom never sends. A `ResizeObserver` reports each row's height a task
 * after it is observed: the virtualizer skips measuring a row mounted
 * mid-scroll and waits for the observer, whose happy-dom stand-in never calls
 * back. The viewport's computed `padding-top` is the 8px a browser gives it;
 * happy-dom loads no stylesheet.
 *
 * Returns the undo; nothing here is a spy, so call it yourself. Its `resize`
 * gives one drawn card another height and has the observer report it at once,
 * before anything has rendered again (T-860). Its `cover` stands a card in the
 * board's place, under which nothing of it is laid out and everything measures
 * 0, or takes it away; the observers report both at once (T-1152).
 */
export function layOutCards({
  cardHeight,
  top = 100,
}: {
  cardHeight: number;
  top?: number;
}): (() => void) & {
  resize: (card: HTMLElement, height: number) => void;
  cover: (covered: boolean) => void;
} {
  const { width, height } = boardViewport;
  boardViewport.height = 600;
  let covered = false;
  const element = Element.prototype;
  const html = HTMLElement.prototype;
  const offsetHeight = Object.getOwnPropertyDescriptor(html, "offsetHeight");
  const scrollHeight = Object.getOwnPropertyDescriptor(element, "scrollHeight");
  const scrollTop = Object.getOwnPropertyDescriptor(element, "scrollTop");
  const measure = element.getBoundingClientRect;
  const scrollTo = element.scrollTo;
  const computedStyle = window.getComputedStyle;

  /** The row that holds the height of all the rows, which are placed over it. */
  const listOf = (viewport: HTMLElement) =>
    viewport.querySelector<HTMLElement>(
      ":scope > li[aria-hidden]:not([data-slot])",
    );
  const heights = new WeakMap<Element, number>();
  const heightOf = (row: Element) => {
    const inline = Number.parseFloat((row as HTMLElement).style?.height ?? "");
    return heights.get(row) ?? (Number.isNaN(inline) ? cardHeight : inline);
  };
  /**
   * What stands in flow above the row holding the list's height — a loading
   * skeleton, a failure's notice — each as tall as a card and a gap: the
   * cards are placed by `translateY` over the list, so all of this pushes
   * them down. Rows placed by transform carry `data-index` and take no room.
   */
  const flowAbove = (list: Element) => {
    let room = 0;
    for (
      let row = list.previousElementSibling;
      row !== null;
      row = row.previousElementSibling
    ) {
      if (!row.hasAttribute("data-index")) room += heightOf(row) + GAP;
    }
    return room;
  };
  const contentOf = (viewport: HTMLElement) => {
    const list = listOf(viewport);
    if (list === null) return 2 * PADDING;
    return (
      Number.parseFloat(list.style.height || "0") +
      flowAbove(list) +
      2 * PADDING
    );
  };
  const observers = new WeakMap<Element, (row: Element) => void>();
  const watched = new Map<Element, Set<() => void>>();

  Object.defineProperty(html, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute("data-index") && viewportOf(this) !== null) {
        return covered ? 0 : heightOf(this);
      }
      return offsetHeight?.get?.call(this) ?? 0;
    },
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get(this: Element) {
      if (isBoardViewport(this)) return contentOf(this as HTMLElement);
      return scrollHeight?.get?.call(this) ?? 0;
    },
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return scrollTop?.get?.call(this) ?? 0;
    },
    set(this: Element, value: number) {
      if (!isBoardViewport(this)) {
        scrollTop?.set?.call(this, value);
        return;
      }
      const max = Math.max(contentOf(this as HTMLElement) - 600, 0);
      scrollTop?.set?.call(this, Math.min(Math.max(value, 0), max));
      setTimeout(() => this.dispatchEvent(new Event("scroll")), 0);
    },
  });
  element.scrollTo = function (
    this: Element,
    ...args: [ScrollToOptions?] | [number, number]
  ) {
    if (!isBoardViewport(this)) {
      (scrollTo as (...rest: unknown[]) => void).apply(this, args);
      return;
    }
    const [first, second] = args;
    const to = typeof first === "number" ? second : first?.top;
    if (to !== undefined) this.scrollTop = to;
  } as Element["scrollTo"];
  element.getBoundingClientRect = function (this: Element) {
    const viewport = viewportOf(this);
    if (viewport === null && !isBoardViewport(this)) return measure.call(this);
    if (covered) return new DOMRect(0, 0, 0, 0);
    if (viewport === null) return new DOMRect(0, top, 288, 600);
    if (this === listOf(viewport)) {
      return new DOMRect(
        PADDING,
        top + PADDING + flowAbove(this) - viewport.scrollTop,
        272,
        Number.parseFloat((this as HTMLElement).style.height || "0"),
      );
    }
    return new DOMRect(
      PADDING,
      top - viewport.scrollTop + translateOf(this),
      272,
      heightOf(this),
    );
  };
  window.getComputedStyle = (target, pseudo) => {
    const style = computedStyle.call(window, target, pseudo);
    if (!isBoardViewport(target)) return style;
    return new Proxy(style, {
      get(declaration, name) {
        if (name === "paddingTop") return `${PADDING}px`;
        const value = Reflect.get(declaration, name);
        return typeof value === "function" ? value.bind(declaration) : value;
      },
    });
  };
  const Observer = window.ResizeObserver;
  window.ResizeObserver = class extends Observer {
    readonly #report: ResizeObserverCallback;
    constructor(report: ResizeObserverCallback) {
      super(report);
      this.#report = report;
    }
    override observe(target: Element, options?: ResizeObserverOptions) {
      super.observe(target, options);
      if (isBoardViewport(target)) {
        const reports = watched.get(target) ?? new Set();
        watched.set(
          target,
          reports.add(() => this.#report([], this)),
        );
      }
      if (!target.hasAttribute("data-index") || viewportOf(target) === null) {
        return;
      }
      const report = (row: Element) => {
        if (!row.isConnected) return;
        const size = {
          blockSize: covered ? 0 : heightOf(row),
          inlineSize: covered ? 0 : 272,
        };
        const entry = {
          target: row,
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [size],
          contentRect: new DOMRect(0, 0, 272, size.blockSize),
        } as ResizeObserverEntry;
        this.#report([entry], this);
      };
      observers.set(target, report);
      watched.set(target, new Set([() => report(target)]));
      setTimeout(() => report(target), 0);
    }
  };

  const resize = (card: HTMLElement, to: number) => {
    const report = observers.get(card);
    if (report === undefined) throw new Error("no observer watches this card");
    heights.set(card, to);
    report(card);
  };

  const cover = (now: boolean) => {
    covered = now;
    boardViewport.width = now ? 0 : width;
    boardViewport.height = now ? 0 : 600;
    for (const [target, reports] of [...watched]) {
      if (target.isConnected) for (const report of reports) report();
    }
  };

  const undo = () => {
    boardViewport.width = width;
    boardViewport.height = height;
    window.ResizeObserver = Observer;
    element.getBoundingClientRect = measure;
    element.scrollTo = scrollTo;
    window.getComputedStyle = computedStyle;
    for (const [target, name, descriptor] of [
      [html, "offsetHeight", offsetHeight],
      [element, "scrollHeight", scrollHeight],
      [element, "scrollTop", scrollTop],
    ] as const) {
      if (descriptor === undefined) Reflect.deleteProperty(target, name);
      else Object.defineProperty(target, name, descriptor);
    }
  };
  return Object.assign(undo, { resize, cover });
}
