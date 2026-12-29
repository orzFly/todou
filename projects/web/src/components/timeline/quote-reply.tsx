import {
  SelectionActionProvider,
  useSelectionRegion,
} from "@orz/ui/components/selection-action";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { keepToParagraph } from "@/lib/quote-selection.ts";

/** What a rendered body hands the floating Quote reply. */
export type QuoteRegion = {
  /** The stored markdown. */
  body: string;
  /** The rendered body, which a quoted selection has to lie wholly in. */
  element: () => Element | null;
};

/**
 * The way a Quote reply reaches the comment box.
 *
 * The box is the page's, a sibling of the timeline; the menu that fires this
 * sits deep inside one comment. Nothing else connects them, and threading a
 * callback down would put a prop on every row between.
 */
type QuoteReply = {
  /** The comment box claims the channel on mount; the return unclaims it. */
  register: (sink: (markdown: string) => void) => () => void;
  /** Whether there is a box to write into — a trashed card has none. */
  available: boolean;
  quote: (markdown: string) => void;
};

const NOT_PROVIDED: QuoteReply = {
  register: () => () => {},
  available: false,
  quote: () => {},
};

const Ctx = createContext<QuoteReply>(NOT_PROVIDED);

export function QuoteReplyProvider({ children }: { children: ReactNode }) {
  const sink = useRef<((markdown: string) => void) | null>(null);
  const [available, setAvailable] = useState(false);

  // Stable, deliberately: the box registers from an effect keyed on this
  // identity, and a `register` that changed with `available` would unregister
  // and re-register itself forever.
  const register = useCallback((next: (markdown: string) => void) => {
    sink.current = next;
    setAvailable(true);
    return () => {
      if (sink.current !== next) return;
      sink.current = null;
      setAvailable(false);
    };
  }, []);
  const quote = useCallback((markdown: string) => sink.current?.(markdown), []);

  const value = useMemo<QuoteReply>(
    () => ({ register, available, quote }),
    [register, available, quote],
  );
  return (
    <Ctx.Provider value={value}>
      <SelectionActionProvider>{children}</SelectionActionProvider>
    </Ctx.Provider>
  );
}

export function useQuoteReply(): QuoteReply {
  return useContext(Ctx);
}

/** The comment box's side: this mount is where quotes land. */
export function useQuoteSink(sink: (markdown: string) => void): void {
  const { register } = useQuoteReply();
  const latest = useRef(sink);
  latest.current = sink;
  useEffect(() => register((markdown) => latest.current(markdown)), [register]);
}

/**
 * A rendered body's side: selecting text inside the element this ref lands
 * on floats a Quote reply (T-723). Fills `bodyRef` as well, which the
 * entry's menu reads the selection against.
 */
export function useQuoteTarget(
  body: string,
  bodyRef: RefObject<HTMLElement | null>,
): (el: HTMLElement | null) => void {
  const region = useQuoteRegion(body, bodyRef);
  return useCallback(
    (el: HTMLElement | null) => {
      bodyRef.current?.removeEventListener("click", onThreeClicks);
      el?.addEventListener("click", onThreeClicks);
      bodyRef.current = el;
      region(el);
    },
    [bodyRef, region],
  );
}

function onThreeClicks({ detail, currentTarget }: MouseEvent) {
  if (detail === 3) keepToParagraph(currentTarget as HTMLElement);
}

/**
 * `useQuoteTarget` for a body that is not a block of its own: an action's
 * sentence runs inline after its author's name. The ref goes on the row, so
 * the button lines up with the row's edge rather than the sentence's end;
 * `bodyRef` stays on the sentence, and only a selection inside it is quoted.
 */
export function useQuoteRow(
  body: string,
  bodyRef: RefObject<HTMLElement | null>,
): (el: HTMLElement | null) => void {
  return useQuoteRegion(body, bodyRef);
}

function useQuoteRegion(
  body: string,
  bodyRef: RefObject<HTMLElement | null>,
): (el: Element | null) => void {
  return useSelectionRegion<QuoteRegion>({
    body,
    element: () => bodyRef.current,
  });
}
