import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * Where an unanswered question card tells the page it is on it, so the
 * floating Comment button can stand aside while one is on screen (T-800):
 * a reader looking at a question is about to answer it, and the button
 * would sit on top of the very options they are reaching for.
 *
 * `register` takes the card's element on the page and hands back the
 * function that takes it off again. Outside a page that listens, nothing
 * happens.
 */
export type OpenQuestions = {
  register: (element: HTMLElement) => () => void;
};

const NOBODY_LISTENING: OpenQuestions = { register: () => () => {} };

export const OpenQuestionsContext =
  createContext<OpenQuestions>(NOBODY_LISTENING);

export function useOpenQuestions(): OpenQuestions {
  return useContext(OpenQuestionsContext);
}

/**
 * The page's side of the context: one observer over every card that
 * registers, and whether any of them is on screen now. Engines without the
 * observer say none is.
 */
export function useOpenQuestionsOnScreen(): {
  value: OpenQuestions;
  onScreen: boolean;
} {
  const [onScreen, setOnScreen] = useState(false);
  const observer = useRef<IntersectionObserver | null>(null);
  const visible = useRef(new Set<Element>());
  const value = useMemo<OpenQuestions>(
    () => ({
      register: (element) => {
        if (typeof IntersectionObserver === "undefined") return () => {};
        observer.current ??= new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) visible.current.add(entry.target);
            else visible.current.delete(entry.target);
          }
          setOnScreen(visible.current.size > 0);
        });
        observer.current.observe(element);
        return () => {
          observer.current?.unobserve(element);
          visible.current.delete(element);
          setOnScreen(visible.current.size > 0);
        };
      },
    }),
    [],
  );
  useEffect(
    () => () => {
      observer.current?.disconnect();
      observer.current = null;
    },
    [],
  );
  return { value, onScreen };
}
