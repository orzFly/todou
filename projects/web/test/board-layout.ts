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
  return (
    element.classList.contains("overflow-y-auto") &&
    element.closest('[data-testid^="column-"]') !== null
  );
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

/** The column's `p-2`, which sits between the viewport and its list of cards. */
const PADDING = 8;

function translateOf(element: Element): number {
  const match = /translateY\((-?[\d.]+)px\)/.exec(
    (element as HTMLElement).style?.transform ?? "",
  );
  return match ? Number(match[1]) : 0;
}

function viewportOf(element: Element): HTMLElement | null {
  const parent = element.parentElement;
  if (parent === null) return null;
  if (isBoardViewport(parent)) return parent;
  const grandparent = parent.parentElement;
  return grandparent !== null && isBoardViewport(grandparent)
    ? grandparent
    : null;
}

/**
 * A column laid out the way a browser would lay it out, so the virtualizer's
 * window can be watched moving (T-840): every viewport 600px tall with its top
 * at `top`, every card `cardHeight` tall, the list of cards inside the
 * viewport's padding, each card at the offset its `translateY` names. Writing
 * `scrollTop` clamps to what the content allows and fires `scroll` a task
 * later, which is what the virtualizer listens to and happy-dom never sends.
 * A `ResizeObserver` reports each card's height a task after it is observed:
 * the virtualizer skips measuring a card mounted mid-scroll and waits for the
 * observer, whose happy-dom stand-in never calls back. A card's computed
 * `transform` is the matrix a browser serializes its `translateY` to, with the
 * origin at its centre; happy-dom hands back the inline text, which dnd-kit
 * does not parse, so a drag measured there could never see the card's own
 * offset (T-874).
 *
 * Returns the undo; nothing here is a spy, so call it yourself. Its `resize`
 * gives one drawn card another height and has the observer report it at once,
 * before anything has rendered again (T-860).
 */
export function layOutCards({
  cardHeight,
  top = 100,
}: {
  cardHeight: number;
  top?: number;
}): (() => void) & { resize: (card: HTMLElement, height: number) => void } {
  const height = boardViewport.height;
  boardViewport.height = 600;
  const element = Element.prototype;
  const html = HTMLElement.prototype;
  const offsetHeight = Object.getOwnPropertyDescriptor(html, "offsetHeight");
  const scrollHeight = Object.getOwnPropertyDescriptor(element, "scrollHeight");
  const scrollTop = Object.getOwnPropertyDescriptor(element, "scrollTop");
  const measure = element.getBoundingClientRect;
  const computedStyle = window.getComputedStyle;

  const listOf = (viewport: HTMLElement) =>
    viewport.querySelector<HTMLElement>(":scope > .relative");
  const contentOf = (viewport: HTMLElement) =>
    Number.parseFloat(listOf(viewport)?.style.height ?? "0") + 2 * PADDING;
  const heights = new WeakMap<Element, number>();
  const heightOf = (card: Element) => heights.get(card) ?? cardHeight;
  const observers = new WeakMap<Element, (card: Element) => void>();

  Object.defineProperty(html, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute("data-index") && viewportOf(this) !== null) {
        return heightOf(this);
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
  element.getBoundingClientRect = function (this: Element) {
    if (isBoardViewport(this)) return new DOMRect(0, top, 288, 600);
    const viewport = viewportOf(this);
    if (viewport === null) return measure.call(this);
    const listTop = top + PADDING - viewport.scrollTop;
    if (this === listOf(viewport)) {
      return new DOMRect(0, listTop, 272, contentOf(viewport) - 2 * PADDING);
    }
    return new DOMRect(0, listTop + translateOf(this), 272, heightOf(this));
  };
  window.getComputedStyle = (target, pseudo) => {
    const style = computedStyle.call(window, target, pseudo);
    if (!target.hasAttribute("data-index") || viewportOf(target) === null) {
      return style;
    }
    const transform = `matrix(1, 0, 0, 1, 0, ${translateOf(target)})`;
    const transformOrigin = `136px ${heightOf(target) / 2}px`;
    return new Proxy(style, {
      get(declaration, name) {
        if (name === "transform") return transform;
        if (name === "transformOrigin") return transformOrigin;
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
      if (!target.hasAttribute("data-index") || viewportOf(target) === null) {
        return;
      }
      const report = (card: Element) => {
        if (!card.isConnected) return;
        const size = { blockSize: heightOf(card), inlineSize: 272 };
        const entry = {
          target: card,
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [size],
          contentRect: new DOMRect(0, 0, 272, size.blockSize),
        } as ResizeObserverEntry;
        this.#report([entry], this);
      };
      observers.set(target, report);
      setTimeout(() => report(target), 0);
    }
  };

  const resize = (card: HTMLElement, to: number) => {
    const report = observers.get(card);
    if (report === undefined) throw new Error("no observer watches this card");
    heights.set(card, to);
    report(card);
  };

  const undo = () => {
    boardViewport.height = height;
    window.ResizeObserver = Observer;
    element.getBoundingClientRect = measure;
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
  return Object.assign(undo, { resize });
}
