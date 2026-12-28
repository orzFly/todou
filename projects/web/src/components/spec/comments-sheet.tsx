import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@orz/ui/components/sheet";
import { useScrollInsets } from "@orz/ui/hooks/scroll-insets";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { smoothly } from "@/lib/smoothly.ts";

/** Between the block and the sheet under it. */
const APART = 12;

/** Told how much of the window's foot is covered for `block`, and when it is not. */
export type CommentsFoot = {
  /** `opening`: the block is to be brought out from under it. */
  stand: (block: HTMLElement, height: number, opening: boolean) => void;
  leave: (block: HTMLElement) => void;
};

/**
 * The comments on `block` on a phone (T-1178): from the window's foot, with the
 * block over them, where a popover beside it stood on the very words. Not
 * modal, as the popover is not: the document still scrolls behind it, and a
 * tap on another block's count goes from one to the other.
 */
export function CommentsSheet({
  open,
  onOpenChange,
  trigger,
  block,
  foot,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  /** Read as it opens. */
  block: () => HTMLElement | null;
  foot: CommentsFoot;
  children: ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
      {trigger}
      <SheetContent
        side="bottom"
        aria-describedby={undefined}
        // Where the focus already went with the press that closed it, to
        // another block's count or to the composer, it stays: handed back to
        // this block's, it would close that one's sheet as it opened.
        onCloseAutoFocus={(event) => {
          const { activeElement, body } = document;
          if (activeElement !== null && activeElement !== body)
            event.preventDefault();
        }}
        // Over an on-screen keyboard, as the review's dialog is (T-1191), and
        // never so high that the block has no room over it.
        data-vv-follow=""
        className="bottom-[var(--orz-vv-bottom,0px)] max-h-[min(24rem,(100dvh-var(--orz-vv-bottom,0px))*0.55)]"
      >
        <StandsOver open={open} block={block} foot={foot} />
        <SheetHeader>
          <SheetTitle>Comments</SheetTitle>
        </SheetHeader>
        <SheetBody className="todou-spec-thread-list">{children}</SheetBody>
      </SheetContent>
    </Sheet>
  );
}

/** In the sheet, which mounts what is in it only once it has a place. */
function StandsOver({
  open,
  block,
  foot,
}: {
  /** False while the sheet is on its way down, the page with it. */
  open: boolean;
  block: () => HTMLElement | null;
  foot: CommentsFoot;
}) {
  const own = useRef<HTMLSpanElement>(null);
  const latest = useRef(block);
  latest.current = block;
  useLayoutEffect(() => {
    const sheet = own.current?.closest<HTMLElement>("[role=dialog]");
    const over = latest.current();
    if (!open || !sheet || over === null) return;
    // Its own height, never where it is drawn: it is still on its way up.
    const measure = (opening: boolean) =>
      foot.stand(over, sheet.offsetHeight + APART, opening);
    measure(true);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => measure(false));
    observer?.observe(sheet);
    return () => {
      observer?.disconnect();
      foot.leave(over);
    };
  }, [open, foot]);
  return <span ref={own} hidden />;
}

type Foot = { block: HTMLElement | null; height: number; opening: boolean };
const NOTHING: Foot = { block: null, height: 0, opening: false };

/**
 * Room at the end of the page as high as the sheet over its foot, so that the
 * last block can be brought out from under it too. It is one of the page's
 * overlays, being what the sheet covers: the sheet has the focus, and orz
 * counts no overlay that has.
 */
export function useCommentsFoot(): { room: ReactNode; foot: CommentsFoot } {
  const [under, setUnder] = useState(NOTHING);
  const current = useRef(under);
  const room = useRef<HTMLDivElement>(null);
  const leaving = useRef<AbortController | null>(null);
  useScrollInsets({ bottom: [room] });

  const set = useCallback((next: Foot) => {
    current.current = next;
    setUnder(next);
  }, []);
  const stand = useCallback(
    (block: HTMLElement, height: number, opening: boolean) => {
      leaving.current?.abort();
      if (opening || current.current.height !== height)
        set({ block, height, opening });
    },
    [set],
  );
  const leave = useCallback(
    (block: HTMLElement) => {
      // The next one's sheet is up before this one's has gone.
      if (current.current.block !== block) return;
      leaving.current?.abort();
      const root = document.documentElement;
      const { height } = current.current;
      /** How far the page would fall if the room went now. */
      const short = () =>
        window.scrollY + window.innerHeight - (root.scrollHeight - height);
      const go = () => {
        if (short() > 0) return false;
        leaving.current?.abort();
        set(NOTHING);
        return true;
      };
      if (go()) return;
      leaving.current = new AbortController();
      window.addEventListener("scroll", go, {
        passive: true,
        signal: leaving.current.signal,
      });
      window.scrollBy({ top: -Math.ceil(short()), behavior: smoothly() });
    },
    [set],
  );
  useEffect(() => () => leaving.current?.abort(), []);

  useLayoutEffect(() => {
    // Not as it grows or shrinks, a comment in it resolved, with the reader
    // somewhere else in the document by then.
    if (under.opening)
      under.block?.scrollIntoView({ block: "nearest", behavior: smoothly() });
  }, [under]);

  const foot = useMemo(() => ({ stand, leave }), [stand, leave]);
  return {
    room:
      under.height === 0
        ? null
        : createPortal(
            <div ref={room} aria-hidden style={{ height: under.height }} />,
            document.body,
          ),
    foot,
  };
}
