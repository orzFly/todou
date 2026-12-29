/**
 * The link layer above the reference grammar (T-266).
 *
 * References are resolved when they are submitted, and the result is stored
 * as an explicit markdown link anchored on a project id:
 * `[#12](/projects/7/issues/12)`. A project id never changes and a card that
 * moves keeps answering on its old (project, number) through the address
 * book, so a stored link never has to be rewritten again.
 *
 * This module is the pure half of that: it finds the links already in the
 * text, masks them so the token scanner cannot see inside one, and splices
 * the rewrites back in. Deciding what a candidate actually points at needs
 * the database and stays on the server.
 *
 * The rewrite is a string splice over spans, never a markdown parse: nothing
 * outside a rewritten span may differ by one byte, which a tree-and-serialize
 * round trip could not promise (T-247 review #2362).
 */

import { SLUG_PATTERN } from "./ref-shapes.ts";

const blank = (segment: string): string => segment.replace(/[^\n]/g, " ");

/**
 * Every character a code region covers becomes a space, newlines included in
 * place, so a scan of the mask yields spans that index straight back into the
 * original string — which is why this masks rather than deletes.
 *
 * Inline spans are paired the way CommonMark pairs them, because the stored
 * text has to read the same as the rendered one: an escaped backtick opens
 * nothing (`` \`T-12\` `` is prose whose reference resolves), and a run closes
 * only on a run of exactly its own length. Two differences from CommonMark
 * remain, both masking more than a renderer would: a backtick inside an HTML
 * tag or an `<…>` autolink still opens a span, and a span may run across a
 * paragraph or list-item boundary.
 */
export function maskMarkdownCode(text: string): string {
  const masked: string[] = [];
  let fence: { char: string; len: number } | null = null;
  for (const line of text.split("\n")) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open?.[1] !== undefined) {
      const char = open[1][0] as string;
      const len = open[1].length;
      if (fence === null) {
        fence = { char, len };
        masked.push(blank(line));
        continue;
      }
      if (char === fence.char && len >= fence.len) {
        fence = null;
        masked.push(blank(line));
        continue;
      }
    }
    masked.push(fence === null ? line : blank(line));
  }
  return maskInlineCode(masked.join("\n"));
}

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

function backtickRunEnd(text: string, at: number): number {
  let end = at;
  while (text[end] === "`") end++;
  return end;
}

function firstAtOrAfter(
  sorted: readonly number[] | undefined,
  at: number,
): number | undefined {
  if (sorted === undefined) return undefined;
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sorted[middle] as number) < at) low = middle + 1;
    else high = middle;
  }
  return sorted[low];
}

function maskInlineCode(text: string): string {
  // Indexed up front because searching forward from every opener rescans the
  // rest of the text once per unmatched run, which a body of a few megabytes
  // full of stray backticks turns into a stall. Escapes are ignored here on
  // purpose: a backslash is literal inside a span, so it cannot stop a closer.
  const closers = new Map<number, number[]>();
  for (let at = text.indexOf("`"); at !== -1; ) {
    const end = backtickRunEnd(text, at);
    const starts = closers.get(end - at);
    if (starts === undefined) closers.set(end - at, [at]);
    else starts.push(at);
    at = text.indexOf("`", end);
  }
  if (closers.size === 0) return text;

  const pieces: string[] = [];
  let cut = 0;
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (char === "\\") {
      at += ASCII_PUNCTUATION.test(text[at + 1] ?? "") ? 2 : 1;
      continue;
    }
    if (char !== "`") {
      at++;
      continue;
    }
    const openEnd = backtickRunEnd(text, at);
    const length = openEnd - at;
    const close = firstAtOrAfter(closers.get(length), openEnd);
    if (close === undefined) {
      at = openEnd;
      continue;
    }
    const closeEnd = close + length;
    pieces.push(text.slice(cut, at), blank(text.slice(at, closeEnd)));
    cut = closeEnd;
    at = closeEnd;
  }
  pieces.push(text.slice(cut));
  return pieces.join("");
}

/** How a stored href names a project: by permanent id, or by a mutable slug. */
export type LinkProject =
  | { kind: "id"; id: number }
  | { kind: "slug"; slug: string };

export type AttachmentVariant = "download" | "view";

/** An address of this deployment that a link's href was written with. */
export type LinkTarget =
  | {
      kind: "issue";
      project: LinkProject;
      number: number;
      commentId?: number;
    }
  | {
      kind: "attachment";
      project: LinkProject;
      id: number;
      variant: AttachmentVariant;
      /** The cosmetic trailing segment, still percent-encoded, or null. */
      name: string | null;
    }
  | {
      kind: "user";
      user: { kind: "id"; id: number } | { kind: "login"; login: string };
    };

export type MarkdownLink = {
  /** The whole construct, image marker and brackets included. */
  start: number;
  end: number;
  /** The destination alone, so a normalisation can rewrite only that. */
  hrefStart: number;
  hrefEnd: number;
  href: string;
  /**
   * The link has no text of its own — a bare URL or an `<url>` autolink. Such
   * a link is rewritten whole, with the URL as written kept as the link text,
   * because a bare URL has no destination span to replace on its own.
   */
  bare: boolean;
  /** What of this deployment the href names, or null for anything else. */
  target: LinkTarget | null;
};

export type FindLinksOptions = {
  /**
   * The deployment's public origin. Absolute URLs are recognised as internal
   * addresses only when one is configured, because without it an absolute URL
   * naming this server is indistinguishable from one naming another.
   */
  origin?: string | undefined;
};

/**
 * Every link in the text, in source order and never overlapping.
 *
 * Code regions are masked before the scan, so a link inside a fence or an
 * inline span is not reported and therefore never rewritten. Reference-style
 * definitions (`[ref]: /projects/alpha/issues/1`) are not reported either:
 * the shape is rare and its destination sits outside any bracket pair this
 * scanner recognises, so it is kept verbatim as a known boundary.
 */
export function findMarkdownLinks(
  text: string,
  options: FindLinksOptions = {},
): MarkdownLink[] {
  return linksIn(maskMarkdownCode(text), text, options);
}

/**
 * The text with code regions and whole link constructs blanked, offsets kept.
 *
 * Masking the links is what makes the rewrite idempotent: the tokens inside
 * `[#1](/projects/1/issues/1)` — in the link text as much as in the href —
 * are invisible to the reference scanner, so a second pass over already
 * resolved text finds no candidates at all.
 *
 * Callers that already have the links pass them in; the shapes must be the
 * ones this text yields, since they index into it.
 */
export function maskForResolve(
  text: string,
  links: readonly MarkdownLink[] = findMarkdownLinks(text),
): string {
  const masked = maskMarkdownCode(text);
  if (links.length === 0) return masked;
  const pieces: string[] = [];
  let cut = 0;
  for (const link of links) {
    pieces.push(
      masked.slice(cut, link.start),
      blank(masked.slice(link.start, link.end)),
    );
    cut = link.end;
  }
  pieces.push(masked.slice(cut));
  return pieces.join("");
}

/** One span of the input replaced by `text`; everything else survives byte for byte. */
export type ResolveEdit = { start: number; end: number; text: string };

/**
 * Apply the rewrites and prove the promise the whole design rests on.
 *
 * Overlapping or out-of-range spans throw rather than produce half-rewritten
 * text: the caller assembled them from two independent scans (tokens and
 * links), and a collision there means one of the two saw something the mask
 * should have hidden. The length check catches a slicing mistake in this
 * loop, which would otherwise show up as content quietly lost.
 */
export function spliceResolved(
  text: string,
  edits: readonly ResolveEdit[],
): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start);
  const pieces: string[] = [];
  let cut = 0;
  let delta = 0;
  for (const edit of ordered) {
    if (edit.end < edit.start || edit.end > text.length || edit.start < 0) {
      throw new Error(
        `resolve edit [${edit.start}, ${edit.end}) is outside the text`,
      );
    }
    if (edit.start < cut) {
      throw new Error(`resolve edits overlap at ${edit.start}`);
    }
    pieces.push(text.slice(cut, edit.start), edit.text);
    delta += edit.text.length - (edit.end - edit.start);
    cut = edit.end;
  }
  pieces.push(text.slice(cut));
  const out = pieces.join("");
  if (out.length !== text.length + delta) {
    throw new Error("resolve splice changed bytes outside its own spans");
  }
  return out;
}

/** A target the server has resolved to a current address, ready to be written. */
export type ResolvedTarget =
  | { kind: "issue"; projectId: number; number: number; commentId?: number }
  | {
      kind: "attachment";
      projectId: number;
      id: number;
      variant: AttachmentVariant;
      name: string | null;
    }
  | { kind: "user"; userId: number };

/** The canonical id-anchored href for a resolved target. */
export function hrefFor(target: ResolvedTarget): string {
  if (target.kind === "issue") {
    const anchor =
      target.commentId === undefined ? "" : `#comment-${target.commentId}`;
    return `/projects/${target.projectId}/issues/${target.number}${anchor}`;
  }
  if (target.kind === "user") return `/users/${target.userId}`;
  const name = target.name === null ? "" : `/${target.name}`;
  return `/api/projects/${target.projectId}/attachments/${target.id}/${target.variant}${name}`;
}
/**
 * The stored form of a reference: the author's own spelling as the link text,
 * the permanent address as the destination. Keeping the text verbatim is what
 * lets an editor read back what they wrote, and it is why a project rename
 * never has to touch stored content.
 */
export function linkFor(target: ResolvedTarget, asTyped: string): string {
  return `[${escapeLinkText(asTyped)}](${hrefFor(target)})`;
}

/** What a reference is written with: `@login`, `T-12`, `#comment-5`, a URL. */
const REFERENCE_WORDS = /^(?:@|https?:\/\/)\S+$|^\S*\d$/i;

/**
 * A stored text with its references as their author typed them, for a place
 * that shows it as plain text (T-1281). Only a link just as `linkFor` writes
 * it, around the words of a reference, is taken for one of the pass's:
 * `[the login bug](/projects/7/issues/12)` was written by hand and keeps its
 * address.
 */
export function referencesAsTyped(stored: string): string {
  if (!stored.includes("](/")) return stored;
  const edits: ResolveEdit[] = [];
  for (const { start, end, hrefStart, target } of findMarkdownLinks(stored)) {
    if (target === null || stored[start] !== "[") continue;
    let resolved: ResolvedTarget;
    if (target.kind === "user") {
      if (target.user.kind !== "id") continue;
      resolved = { kind: "user", userId: target.user.id };
    } else {
      if (target.project.kind !== "id") continue;
      resolved = { ...target, projectId: target.project.id };
    }
    const words = stored
      .slice(start + 1, hrefStart - 2)
      .replace(/\\([\\[\]])/g, "$1");
    if (!REFERENCE_WORDS.test(words)) continue;
    if (stored.slice(start, end) !== linkFor(resolved, words)) continue;
    // `linkEdit` escapes a `!` that would have made the link an image.
    const escaped = stored.slice(start - 2, start) === "\\!";
    edits.push(
      escaped
        ? { start: start - 2, end, text: `!${words}` }
        : { start, end, text: words },
    );
  }
  return spliceResolved(stored, edits);
}

/**
 * A link replacing `text[start, end)`, adjusted so whatever stands before it
 * cannot escape its `[` or turn it into an image.
 *
 * An odd run of backslashes before the candidate ends in one that would escape
 * the `[`. When the candidate opens with punctuation (`\@alice`, `\#12`) that
 * backslash was escaping it, so it goes with the candidate; otherwise (`\T-12`)
 * markdown reads it as a literal backslash, and doubling it keeps it one.
 *
 * A `!` left touching the `[` makes the link an image (T-1010), so an
 * unescaped one is rewritten as `\!`: what the author typed reads as a `!`
 * followed by a link, and the stored text has to read the same.
 */
export function linkEdit(
  text: string,
  start: number,
  end: number,
  link: string,
): ResolveEdit {
  const backslashes = backslashesBefore(text, start);
  const escapesCandidate =
    backslashes % 2 === 1 && ASCII_PUNCTUATION.test(text[start] ?? "");
  if (backslashes % 2 === 1 && !escapesCandidate) {
    return { start, end, text: `\\${link}` };
  }
  const from = escapesCandidate ? start - 1 : start;
  if (text[from - 1] === "!" && backslashesBefore(text, from - 1) % 2 === 0) {
    return { start: from - 1, end, text: `\\!${link}` };
  }
  return { start: from, end, text: link };
}

function backslashesBefore(text: string, at: number): number {
  let count = 0;
  while (text[at - count - 1] === "\\") count++;
  return count;
}

/**
 * Only the characters that would end the link text early. A reference token
 * contains none of them, so this is normally a no-op; a bare URL carrying a
 * bracket is the case it exists for.
 */
function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]]/g, (char) => `\\${char}`);
}

const ISSUE_PATH = new RegExp(
  `^/projects/(${SLUG_PATTERN})/issues/(\\d{1,9})/?$`,
);
const ATTACHMENT_PATH = new RegExp(
  `^/api/projects/(${SLUG_PATTERN})/attachments/(\\d{1,9})/(download|view)(?:/([^/]*))?$`,
);
const COMMENT_HASH = /^#comment-(\d{1,9})$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/**
 * The one query an address may carry and still name what its path names
 * (T-936): the collection a card was opened from, which tells the web client
 * how to lay the card out and nothing about which card it is. Copied out of
 * the address bar into a comment, it is still a reference to that card.
 */
const FROM_QUERY = /^\?from=(?:inbox|list|board)$/;

/**
 * `/users/<id|login>`. No project segment: the user's address is global to
 * the deployment. A query or hash is refused by the shared rules above.
 */
const USER_PATH = /^\/users\/([a-z0-9][a-z0-9-]{0,63})\/?$/;

/**
 * A digit run this long fits in a JavaScript number exactly, which is what a
 * project id is carried as everywhere else. Anything longer is left as a slug
 * spelling that resolves to nothing, rather than silently rounded.
 */
function projectOf(segment: string): LinkProject {
  return /^\d{1,15}$/.test(segment)
    ? { kind: "id", id: Number(segment) }
    : { kind: "slug", slug: segment };
}

/** What of this deployment an href names, or null when it names nothing here. */
export function parseInternalHref(
  href: string,
  origin?: string | undefined,
): LinkTarget | null {
  let path: string;
  let query: string;
  let hash: string;
  if (SCHEME.test(href)) {
    if (origin === undefined) return null;
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (url.origin !== origin) return null;
    path = url.pathname;
    query = url.search;
    hash = url.hash;
  } else if (href.startsWith("/") && !href.startsWith("//")) {
    const at = href.indexOf("#");
    const beforeHash = at === -1 ? href : href.slice(0, at);
    const ask = beforeHash.indexOf("?");
    path = ask === -1 ? beforeHash : beforeHash.slice(0, ask);
    query = ask === -1 ? "" : beforeHash.slice(ask);
    hash = at === -1 ? "" : href.slice(at);
  } else {
    return null;
  }

  const issue = ISSUE_PATH.exec(path);
  // A query means the href asks for something other than the resource
  // itself, and carrying it through a rewrite would change what is fetched.
  if (query !== "" && (issue === null || !FROM_QUERY.test(query))) return null;
  if (issue !== null) {
    let commentId: number | undefined;
    if (hash !== "") {
      const anchor = COMMENT_HASH.exec(hash);
      if (anchor === null) return null;
      commentId = Number(anchor[1]);
    }
    return {
      kind: "issue",
      project: projectOf(issue[1] as string),
      number: Number(issue[2]),
      ...(commentId === undefined ? {} : { commentId }),
    };
  }
  if (hash !== "") return null;

  const user = USER_PATH.exec(path);
  if (user !== null) {
    const segment = user[1] as string;
    return {
      kind: "user",
      // Same ruler as `projectOf`: an all-digit segment is an id, anything
      // else a login someone wrote by hand.
      user: /^\d{1,15}$/.test(segment)
        ? { kind: "id", id: Number(segment) }
        : { kind: "login", login: segment },
    };
  }

  const attachment = ATTACHMENT_PATH.exec(path);
  if (attachment === null) return null;
  return {
    kind: "attachment",
    project: projectOf(attachment[1] as string),
    id: Number(attachment[2]),
    variant: attachment[3] as AttachmentVariant,
    name: attachment[4] ?? null,
  };
}

type Found = { link: MarkdownLink; next: number };

const isSpace = (char: string | undefined): boolean =>
  char === " " || char === "\t" || char === "\n";

/** Where the searches the link scan makes end. Escaped characters are in none of it. */
type Closers = {
  /** At the index of a `[` or `(`: the bracket that balances it, 0 for none. */
  partner: Int32Array;
  /** Ascending positions of each character that can end part of a destination. */
  spaces: number[];
  /** `>` closes an `<…>` destination and a newline breaks it off. */
  angles: number[];
  doubleQuotes: number[];
  singleQuotes: number[];
  parens: number[];
  /** The first character after each run of spaces. */
  spaceEnds: number[];
};

/**
 * Collected in one pass before the scan, because searching forward from every
 * `[` rereads the rest of the text once per link that never closes, and once
 * more for every link that ends on the same character. That is quadratic, and
 * a 40 KB comment of `![` is enough to hold the whole server for seconds
 * (T-1028).
 */
function closersIn(scan: string): Closers {
  const closers: Closers = {
    partner: new Int32Array(scan.length),
    spaces: [],
    angles: [],
    doubleQuotes: [],
    singleQuotes: [],
    parens: [],
    spaceEnds: [],
  };
  const openBrackets: number[] = [];
  const openParens: number[] = [];
  let inSpaces = false;
  for (let at = 0; at < scan.length; at++) {
    const char = scan[at] as string;
    const space = isSpace(char);
    if (space) closers.spaces.push(at);
    else if (inSpaces) closers.spaceEnds.push(at);
    inSpaces = space;
    if (char === "\\") at++;
    else if (char === "[") openBrackets.push(at);
    else if (char === "(") openParens.push(at);
    else if (char === "]") {
      const open = openBrackets.pop();
      if (open !== undefined) closers.partner[open] = at;
    } else if (char === ")") {
      const open = openParens.pop();
      if (open !== undefined) closers.partner[open] = at;
      closers.parens.push(at);
    } else if (char === ">" || char === "\n") closers.angles.push(at);
    else if (char === '"') closers.doubleQuotes.push(at);
    else if (char === "'") closers.singleQuotes.push(at);
  }
  return closers;
}

/**
 * `scan` is the code-masked copy the shapes are found in; `source` is the
 * original the reported bytes come from. Slicing the mask instead would hand
 * back spaces for an inline code span that happens to sit inside a link.
 */
function linksIn(
  scan: string,
  source: string,
  options: FindLinksOptions,
): MarkdownLink[] {
  const found: MarkdownLink[] = [];
  const closers = closersIn(scan);
  let at = 0;
  while (at < scan.length) {
    const char = scan[at] as string;
    if (char === "\\") {
      at += 2;
      continue;
    }
    const hit =
      char === "<"
        ? autolinkAt(scan, source, at, options)
        : char === "[" || char === "!"
          ? inlineLinkAt(scan, source, at, closers, options)
          : char === "h" || char === "H"
            ? bareUrlAt(scan, source, at, options)
            : null;
    if (hit === null) {
      at++;
      continue;
    }
    found.push(hit.link);
    at = hit.next;
  }
  return found;
}

function inlineLinkAt(
  scan: string,
  source: string,
  at: number,
  closers: Closers,
  options: FindLinksOptions,
): Found | null {
  const open = scan[at] === "!" ? at + 1 : at;
  if (scan[open] !== "[") return null;
  const close = closers.partner[open];
  if (!close || scan[close + 1] !== "(") return null;

  const destination = destinationAt(scan, close + 1, closers);
  if (destination === null) return null;
  const href = source.slice(destination.hrefStart, destination.hrefEnd);
  return {
    link: {
      start: at,
      end: destination.end,
      hrefStart: destination.hrefStart,
      hrefEnd: destination.hrefEnd,
      href,
      bare: false,
      target: parseInternalHref(href, options.origin),
    },
    next: destination.end,
  };
}

function pastSpaces(scan: string, at: number, closers: Closers): number {
  if (!isSpace(scan[at])) return at;
  return firstAtOrAfter(closers.spaceEnds, at) ?? scan.length;
}

/** Reads `(href "title")`, `paren` being where its `(` stands. */
function destinationAt(
  scan: string,
  paren: number,
  closers: Closers,
): { hrefStart: number; hrefEnd: number; end: number } | null {
  let hrefStart = pastSpaces(scan, paren + 1, closers);
  let hrefEnd: number;
  let cursor: number;
  if (scan[hrefStart] === "<") {
    hrefStart++;
    const angle = firstAtOrAfter(closers.angles, hrefStart);
    if (angle === undefined || scan[angle] !== ">") return null;
    hrefEnd = angle;
    cursor = angle + 1;
  } else {
    const space = firstAtOrAfter(closers.spaces, hrefStart);
    hrefEnd = Math.min(
      space ?? scan.length,
      closers.partner[paren] || scan.length,
    );
    cursor = hrefEnd;
  }

  let after = pastSpaces(scan, cursor, closers);
  if (after > cursor) {
    const titleEnds =
      scan[after] === '"'
        ? closers.doubleQuotes
        : scan[after] === "'"
          ? closers.singleQuotes
          : scan[after] === "("
            ? closers.parens
            : null;
    if (titleEnds !== null) {
      const end = firstAtOrAfter(titleEnds, after + 1);
      if (end === undefined) return null;
      after = pastSpaces(scan, end + 1, closers);
    }
  }
  if (scan[after] !== ")") return null;
  return { hrefStart, hrefEnd, end: after + 1 };
}

function autolinkAt(
  scan: string,
  source: string,
  at: number,
  options: FindLinksOptions,
): Found | null {
  // Not `indexOf(">")`: that reads to the end of the text for every stray `<`.
  let close = at + 1;
  while (close < scan.length && !/[\s<>]/.test(scan[close] as string)) close++;
  if (scan[close] !== ">" || !SCHEME.test(scan.slice(at + 1, close))) {
    return null;
  }
  const href = source.slice(at + 1, close);
  return {
    link: {
      start: at,
      end: close + 1,
      hrefStart: at + 1,
      hrefEnd: close,
      href,
      bare: true,
      target: parseInternalHref(href, options.origin),
    },
    next: close + 1,
  };
}

/** GFM starts an extended autolink only after one of these, or at the start. */
const AUTOLINK_LEFT = /[\s*_~(]/;
const TRAILING = "?!.,:*_~'\"";

function bareUrlAt(
  scan: string,
  source: string,
  at: number,
  options: FindLinksOptions,
): Found | null {
  if (!/^https?:\/\/./i.test(scan.slice(at, at + 9))) return null;
  if (at > 0 && !AUTOLINK_LEFT.test(scan[at - 1] as string)) return null;

  let end = at;
  let unopened = 0;
  for (; end < scan.length && !/[\s<]/.test(scan[end] as string); end++) {
    if (scan[end] === ")") unopened++;
    else if (scan[end] === "(") unopened--;
  }
  // Trailing punctuation belongs to the sentence, not to the URL; a closing
  // parenthesis only does when the URL has no opening one to match it.
  while (end > at) {
    const char = scan[end - 1] as string;
    if (TRAILING.includes(char)) {
      end--;
      continue;
    }
    if (char !== ")" || unopened <= 0) break;
    end--;
    unopened--;
  }
  if (end <= at + 8) return null;

  const href = source.slice(at, end);
  return {
    link: {
      start: at,
      end,
      hrefStart: at,
      hrefEnd: end,
      href,
      bare: true,
      target: parseInternalHref(href, options.origin),
    },
    next: end,
  };
}
