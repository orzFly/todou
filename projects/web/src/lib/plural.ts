/** `1 comment`, `2 comments`: how many of a thing whose plural takes an s. */
export const plural = (n: number, noun: string): string =>
  `${n} ${noun}${n === 1 ? "" : "s"}`;
