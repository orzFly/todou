import { type ReactNode, useEffect, useRef } from "react";

/**
 * Why a title was refused, over what is under its box, as a browser's own
 * word on a field is (T-1195): in the page's flow it would push the whole
 * card down. What it covers has it step aside for as long as the focus is
 * there.
 */
export function TitleRefusal({ children }: { children: ReactNode }) {
  const bubble = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const makeWay = () => {
      const own = bubble.current;
      const focus = document.activeElement;
      if (own === null || focus === null) return;
      const [a, b] = [own, focus].map((el) => el.getBoundingClientRect());
      own.toggleAttribute(
        "data-aside",
        !focus.contains(own) &&
          a.left < b.right &&
          b.left < a.right &&
          a.top < b.bottom &&
          b.top < a.bottom,
      );
    };
    // At once, for a reader who had gone on to what it comes to cover.
    makeWay();
    document.addEventListener("focusin", makeWay);
    return () => document.removeEventListener("focusin", makeWay);
  }, []);
  return (
    <div
      ref={bubble}
      className="todou-issue-title-refused absolute top-full start-0 z-10 mt-1 max-w-full"
    >
      {children}
    </div>
  );
}
