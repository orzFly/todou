import { type PartName, type PartState, readPart } from "@orz/ui/names";

/**
 * How orz draws `el` as its part `part`: the variant, size, intent and so on
 * it was given. Throws unless `el` is that part, so that a case expecting a
 * look to be absent cannot pass on an element that never had one.
 */
export function partOf<P extends PartName>(
  el: Element | null | undefined,
  part: P,
): PartState<P> {
  const state = el ? readPart(el, part) : null;
  if (state === null) {
    throw new Error(`not orz's ${part}: ${el?.outerHTML.slice(0, 200)}`);
  }
  return state;
}
