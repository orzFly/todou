import { type ChangeEvent, type CompositionEvent, useRef } from "react";

/**
 * Spread beside `useComposedInput` on a field that takes a slug, a login, a
 * prefix or a URL. No attribute turns an input method off — `inputmode` has
 * no Latin-only value, `ime-mode` is Firefox's and deprecated — so these are
 * all a phone keyboard can be told (T-799#comment-16422). `autoCapitalize`
 * is the caller's: "characters" for a prefix, "none" for the rest.
 */
export const VERBATIM_FIELD = {
  autoComplete: "off",
  autoCorrect: "off",
  spellCheck: false,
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
