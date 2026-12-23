/**
 * Attachment references in markdown are plain relative links to the
 * download API — real URLs, so they keep working in any renderer that
 * doesn't know about them. These helpers recognize and build that shape:
 * /api/projects/<slug|id>/attachments/<id>/download[/<name>]
 *
 * Neither project spelling is a legacy one. The resolve pass anchors what it
 * stores on the project id (T-266), because a slug can be renamed out from
 * under a stored link; a slug spelling is what an author types, and what a
 * body the pass never touched still holds. Telling the two apart is shared's
 * job — a second copy of that rule here is what `ref-shapes.ts` exists to
 * prevent, and getting it wrong is what left every id-anchored reference
 * unrecognized (T-290).
 *
 * Parsing also accepts the /view twin: the attachment list links viewable
 * types there (T-201), so a URL copied out of the UI and pasted into a
 * comment has to render rich too. What we *write* stays /download.
 *
 * What a page loads is decided as it draws, never stored (T-937): from
 * whichever address a body wrote, an embed takes /view where the browser
 * draws the type itself, Download takes /download, a script reading the
 * bytes takes /raw, and a link takes /view where a tab shows the file.
 */

import {
  isAudioFile,
  isImageFile,
  isPdfFile,
  isTextFile,
  isVideoFile,
} from "@orz/ui-content";
import {
  type Attachment,
  type LinkProject,
  parseInternalHref,
} from "@todou/shared";

// application/* subtypes a top-level tab renders inline, each one measured
// against the /view route rather than assumed (T-201). pdf is in: the built-in
// viewer works even under the route's CSP sandbox.
const VIEWABLE_APPLICATION_TYPES = new Set([
  "application/xhtml+xml",
  "application/json",
  "application/xml",
  "application/pdf",
]);

/** A stored type as the server reads it: the part before `;`, lower-cased. */
function baseType(type: string): string {
  return (type.split(";")[0] ?? "").trim().toLowerCase();
}

const isMedia = (type: string) =>
  type.startsWith("audio/") || type.startsWith("video/");

export function isAudioOrVideo(contentType: string): boolean {
  return isMedia(baseType(contentType));
}

export function isPdfType(contentType: string): boolean {
  return baseType(contentType) === "application/pdf";
}

/**
 * Whether /view would render this in a top-level tab, deciding where an
 * anchor points — a separate question from what an in-app click opens in the
 * viewer. A stored type is the only thing the browser acts on, since /view
 * answers `nosniff`: a generic one (octet-stream, empty) downloads either
 * way, so the name speaks only where no type is known at all. Audio and video
 * play there because /view serves them without its CSP sandbox (T-937).
 */
export function opensInBrowserTab(target: {
  content_type?: string;
  name?: string;
}): boolean {
  if (target.content_type !== undefined) {
    const type = baseType(target.content_type);
    return (
      type.startsWith("image/") ||
      type.startsWith("text/") ||
      isMedia(type) ||
      VIEWABLE_APPLICATION_TYPES.has(type)
    );
  }
  if (target.name === undefined || target.name === "") return false;
  const file = { name: target.name };
  return (
    isImageFile(file) ||
    isTextFile(file) ||
    isPdfFile(file) ||
    isAudioFile(file) ||
    isVideoFile(file)
  );
}

/**
 * Whether `<img>`, `<video>` and `<audio>` load this from /view. Not SVG: an
 * image's request for an SVG's /view is sent to the shell page (T-652).
 */
function embedsFromView(file: { name: string; mime?: string }): boolean {
  if (file.mime !== undefined) {
    const type = baseType(file.mime);
    return (
      (type.startsWith("image/") && type !== "image/svg+xml") || isMedia(type)
    );
  }
  const named = { name: file.name };
  return (
    (isImageFile(named) && !/\.svg$/i.test(file.name)) ||
    isAudioFile(named) ||
    isVideoFile(named)
  );
}

/** An attachment address as an href spells it, project segment and all. */
export type AttachmentRef = {
  project: LinkProject;
  id: number;
  /** Decoded cosmetic name segment, when the URL carries one. */
  name: string | null;
};

/**
 * The same address once it has landed on a project. Slug, not id, because
 * that is what an alias records (T-242) and what a reader knows a project by.
 */
export type AttachmentAddress = {
  slug: string;
  id: number;
  name: string | null;
};

/**
 * Whether `address` is one this attachment answers on: its current address,
 * or one it kept across a move or a rename (T-242).
 *
 * Both arms compare the slug as well as the id, which is what keeps a
 * foreign `a/88` from matching a live, unrelated `b/88`.
 */
export function attachmentAnswersTo(
  attachment: Attachment,
  address: AttachmentAddress,
  slug: string,
): boolean {
  if (address.slug === slug && address.id === attachment.id) return true;
  return attachment.aliases.some(
    (alias) => alias.project === address.slug && alias.id === address.id,
  );
}

/**
 * No origin is passed, so same-origin absolute URLs stay unrecognized: where
 * a `public_origin` is configured the resolve pass has already rewritten them
 * to the relative form, and where it is not there is nothing to compare
 * against.
 */
export function parseAttachmentHref(
  href: string | undefined,
): AttachmentRef | null {
  const target = href === undefined ? null : parseInternalHref(href);
  if (target === null || target.kind !== "attachment") return null;
  let name: string | null = null;
  if (target.name !== null && target.name !== "") {
    try {
      name = decodeURIComponent(target.name);
    } catch {
      name = target.name;
    }
  }
  return { project: target.project, id: target.id, name };
}

export function attachmentHref(
  slug: string,
  id: number,
  filename: string,
): string {
  return `/api/projects/${encodeURIComponent(slug)}/attachments/${id}/download/${encodeFilenameSegment(filename)}`;
}

/** An attachment address up to its use segment, and that segment. */
const ADDRESS_USE =
  /^(\/api\/projects\/[^/?#]+\/attachments\/\d+\/)(?:download|view|raw)(?=[/?#]|$)/;

/**
 * The same attachment address for another use. /download saves the file;
 * /view serves it inline, under a CSP sandbox where todou serves it itself
 * (T-58); /raw is what a script reads (T-934): on S3 the other two send the
 * browser to the bucket, and /raw does only where the deployment says the
 * bucket answers CORS, so a script's fetch of it works everywhere. Anything
 * else comes back as it was.
 */
export function variantHref(
  url: string,
  variant: "download" | "view" | "raw",
): string {
  return url.replace(ADDRESS_USE, `$1${variant}`);
}

/**
 * The three addresses a file is drawn from, all made from the one a body
 * wrote or the card lists. No `mime` leaves the name to say what it is.
 */
export function attachmentAddresses(
  url: string,
  file: { name: string; mime?: string },
): { url: string; downloadUrl: string; rawUrl: string } {
  return {
    url: variantHref(url, embedsFromView(file) ? "view" : "download"),
    downloadUrl: variantHref(url, "download"),
    rawUrl: variantHref(url, "raw"),
  };
}

/**
 * Where an attachment address the page cannot look up points, embedded or
 * as a link: the name in it is all there is to go by.
 */
export function plainAttachmentHref(
  href: string,
  use: "embed" | "link",
): string {
  const ref = parseAttachmentHref(href);
  if (ref === null) return href;
  const name = ref.name ?? "";
  const view =
    use === "embed" ? embedsFromView({ name }) : opensInBrowserTab({ name });
  return variantHref(href, view ? "view" : "download");
}

/**
 * Where an attachment anchor points: /view for types a tab renders inline,
 * so middle-click and ctrl-click show the file instead of downloading it
 * (T-201); /download for everything else, whose only inline behavior would
 * be a download anyway.
 */
export function attachmentAnchorHref(target: {
  url: string;
  content_type?: string;
}): string {
  return opensInBrowserTab(target)
    ? variantHref(target.url, "view")
    : target.url;
}

/**
 * encodeURIComponent leaves ( ) ' ! * alone; parentheses would terminate
 * a markdown `](…)` destination early, so encode them too.
 */
export function encodeFilenameSegment(filename: string): string {
  return encodeURIComponent(filename)
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
}

/** Markdown image marker for an uploaded attachment — embeds inline. */
export function attachmentImageMarker(filename: string, url: string): string {
  return `![${escapeLinkText(filename)}](${url})`;
}

/** Markdown link marker for a non-image attachment — renders as a rich link. */
export function attachmentLinkMarker(filename: string, url: string): string {
  return `[${escapeLinkText(filename)}](${url})`;
}

/**
 * A file name as the link text of a marker spells it. Besides the brackets,
 * a backslash would escape the closing one and a backtick could open a code
 * span across it; either way the marker would stop being a link.
 */
export function escapeLinkText(text: string): string {
  // \x60 is the backtick, spelled out so the regex holds no literal one.
  return text.replace(/[\\\x60[\]]/g, "\\$&");
}
