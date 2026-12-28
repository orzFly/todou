import { type ChangeEvent, type CompositionEvent, useRef } from "react";

/**
 * Spread on a field that takes something spelled one way and not words: a
 * slug, a login, a label, a token's name, a URL, what a search looks for. Left
 * to itself a phone's keyboard starts such a thing with a capital, and turns
 * it into a word it knows as the form is sent (T-1261). No attribute turns an
 * input method off — `inputmode` has no Latin-only value, `ime-mode` is
 * Firefox's and deprecated — so these are all a phone keyboard can be told
 * (T-799#comment-16422).
 *
 * `verbatim-fields.guard.test.ts` lists the fields that take words.
 */
export const VERBATIM_FIELD = {
  autoCapitalize: "none",
  autoComplete: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;

/** The same for what is spelled in capitals: a prefix, a code. */
export const CAPITALS_FIELD = {
  ...VERBATIM_FIELD,
  autoCapitalize: "characters",
} as const;

/**
 * Normalizes a controlled input per keystroke, except while an IME composes:
 * a rewritten value is written back into the DOM, which ends the composition
 * and duplicates or scrambles the letters.
 */
export function useComposedInput(
  value: string,
  setValue: (next: string) => void,
  normalize: (raw: string) => string,
) {
  const composing = useRef(false);
  return {
    value,
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      const inComposition =
        composing.current || (e.nativeEvent as InputEvent).isComposing === true;
      setValue(inComposition ? raw : normalize(raw));
    },
    onCompositionStart: () => {
      composing.current = true;
    },
    // Chrome sends the committing input event before compositionend and
    // nothing after it, so the committed text is normalized here.
    onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => {
      composing.current = false;
      setValue(normalize(e.currentTarget.value));
    },
  };
}
