import { referencesAsTyped, type SpecCommentItem } from "@todou/shared";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import { useWholeParagraphs } from "@/components/shared/whole-paragraphs.tsx";
import { useCommentImages } from "@/lib/external-content.ts";

/**
 * Says on the element whether there is more of it under its lower edge, for
 * the edge to fade there: cut between two lines, a comment would read as if it
 * ended. One that scrolls takes the focus as well, or the keys alone would
 * reach no more than its links. Written past React, which has nothing to draw
 * again for it.
 */
function watchTheEnd(el: HTMLElement): () => void {
  const read = () => {
    const under = el.scrollHeight - el.clientHeight - el.scrollTop;
    el.toggleAttribute("data-more", under > 1);
    if (el.scrollHeight > el.clientHeight + 1) el.tabIndex = 0;
    else el.removeAttribute("tabindex");
  };
  el.addEventListener("scroll", read, { passive: true });
  // The box stops growing at its height, and what is in it does not.
  const observer = new ResizeObserver(read);
  for (const part of [el, el.firstElementChild])
    if (part !== null) observer.observe(part);
  return () => {
    el.removeEventListener("scroll", read);
    observer.disconnect();
  };
}

const isNear = (el: Element) => {
  const { top, bottom } = el.getBoundingClientRect();
  return top < window.innerHeight * 2 && bottom > -window.innerHeight;
};

const isUnslotted = (el: Element) =>
  el.closest<HTMLElement>("[slot]")?.assignedSlot === null;

/** The comments of a source file whose slots are still to be made. */
const unslotted = new Map<Element, (near: boolean) => void>();
let slots: ResizeObserver | undefined;
const forget = (el: Element) => {
  unslotted.delete(el);
  slots?.unobserve(el);
};

/**
 * Asks once `el` has a slot to be drawn in, still ahead of the first frame
 * that shows it. Not sooner: with no slot it has no place to be near, and what
 * is drawn in it reads its own sizes as nothing, a card's title cut to none.
 * For all of them together, as each one drawn moves the ones after it, and
 * asked by turns they would lay the page out as often.
 */
function askOnceSlotted(el: Element, tell: (near: boolean) => void) {
  slots ??= new ResizeObserver((entries) => {
    const told = entries.flatMap(({ target }) => {
      const tell = unslotted.get(target);
      // Told of once for being watched, whether it has a slot or not.
      if (isUnslotted(target)) return [];
      forget(target);
      return tell === undefined ? [] : [{ tell, near: isNear(target) }];
    });
    flushSync(() => {
      for (const { tell, near } of told) tell(near);
    });
  });
  unslotted.set(el, tell);
  slots.observe(el);
  return () => forget(el);
}

/**
 * Whether a comment is within a window of the reader's, up or down, and from
 * then on. A source file has every comment on it in the page at once, and a
 * hundred of them took more than half a second to draw (T-1282).
 */
function useCameNear(box: RefObject<HTMLElement | null>, ask: boolean) {
  const [at, setAt] = useState<"unasked" | "near" | "far">(
    ask ? "unasked" : "near",
  );
  useLayoutEffect(() => {
    const el = box.current;
    if (at === "near" || el === null) return;
    const tell = (near: boolean) => setAt(near ? "near" : "far");
    if (at === "unasked") {
      if (isUnslotted(el)) return askOnceSlotted(el, tell);
      tell(isNear(el));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) tell(true);
      },
      { rootMargin: "100% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [at, box]);
  return at === "near";
}

/**
 * In the page, where what comes after a long comment is the text it is about,
 * a comment stops at the height of a block's popover and scrolls. A popover
 * and a sheet scroll themselves, all their comments at once.
 */
function Body({
  box,
  inPage,
  children,
}: {
  box: RefObject<HTMLDivElement | null>;
  inPage: boolean;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    if (inPage && box.current !== null) return watchTheEnd(box.current);
  }, [inPage, box]);
  const region = useWholeParagraphs();
  const setBox = useCallback(
    (el: HTMLDivElement | null) => {
      box.current = el;
      region(el);
    },
    [box, region],
  );
  return (
    <div
      ref={setBox}
      className={
        inPage
          ? "todou-spec-thread-body todou-spec-thread-body--place-page max-h-96 overflow-y-auto"
          : "todou-spec-thread-body"
      }
    >
      <div>{children}</div>
    </div>
  );
}

/** What a comment on a spec says, drawn as the card's timeline draws it. */
export function AnnotationBody({
  slug,
  issueNumber,
  annotation,
  inPage = false,
}: {
  /** The card the spec belongs to. */
  slug: string;
  issueNumber: number;
  annotation: SpecCommentItem;
  inPage?: boolean;
}) {
  const images = useCommentImages(slug, issueNumber, {
    id: annotation.comment_id,
    external_images: annotation.external_images,
  });
  const box = useRef<HTMLDivElement>(null);
  const near = useCameNear(box, inPage);
  return (
    <Body box={box} inPage={inPage}>
      {near ? (
        <MarkdownView source={images} slug={slug} issueNumber={issueNumber}>
          {annotation.body}
        </MarkdownView>
      ) : (
        <p className="whitespace-pre-wrap">
          {referencesAsTyped(annotation.body)}
        </p>
      )}
    </Body>
  );
}

/**
 * What a draft says, as it was typed: all that has not been sent is shown so,
 * in the composers and in the list a review is sent from. Drawn, a mention in
 * it would look like somebody called, and a number nobody has like a card.
 */
export function DraftBody({
  inPage = false,
  children,
}: {
  inPage?: boolean;
  children: string;
}) {
  return (
    <Body box={useRef<HTMLDivElement>(null)} inPage={inPage}>
      <p className="whitespace-pre-wrap">{children}</p>
    </Body>
  );
}
