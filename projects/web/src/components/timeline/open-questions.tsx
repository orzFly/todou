import { createContext, useContext } from "react";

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
