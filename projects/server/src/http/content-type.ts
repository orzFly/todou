/**
 * The `content-type` an attachment route answers with, normalised from the
 * stored value.
 *
 * The output is rebuilt from validated pieces rather than spliced from the
 * input, which is what makes a hostile stored value harmless instead of merely
 * unlikely: `Headers.set` throws on a value carrying CRLF or any code point
 * above U+00FF, and that TypeError fell through to the generic error handler,
 * turning every streamed response for such a row into a permanent 500 — the
 * same shape as T-147's filename bug. Nothing here ever returns the stored
 * string, only a base type from the tables below plus a matched parameter.
 *
 * The tables are kept as data rather than a chain of `if`s, so adding a type
 * later is one line in one place.
 */

/** RFC 9110 token grammar, `type/subtype` only. */
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** The charset values we are willing to echo back into a header. */
const CHARSET_VALUE = /^[a-z0-9._-]+$/;

const OCTET_STREAM = "application/octet-stream";
const TEXT_PLAIN = "text/plain";

/**
 * Kept on both routes, alongside `image/*`, `audio/*` and `video/*`, which are
 * matched by prefix — a tab renders them from the bytes, which is why
 * `![](…/download/name.png)` keeps working. `nosniff` gates only `script` and
 * `style` destinations, so no image is affected by it.
 */
const KEPT_TYPES: Record<string, true> = {
  "application/pdf": true,
};

/**
 * Kept on `/view` because the CSP sandbox on that route is what makes them
 * safe, and downgraded to `text/plain` on `/download`, where nothing renders
 * them: a `script` destination ignores `content-disposition` entirely.
 *
 * This is the same set the web treats as tab-openable, which is not a
 * coincidence to preserve by accident — the attachment list points a link at
 * `/view` exactly when it expects a tab to render it.
 */
const VIEWABLE_TYPES: Record<string, true> = {
  "text/html": true,
  "application/xhtml+xml": true,
  "application/json": true,
  "application/xml": true,
  "text/xml": true,
};

/**
 * Served types a browser draws as a whole page of its own — forms, scripts,
 * anything — when one is opened top-level. `/view` hands their bytes only to
 * a frame or a script and sends a top-level visit to todou's own shell page
 * instead (T-652): a link is all an attacker can send, and a link opens a
 * document. XML is here because elements in the XHTML namespace render and
 * run inside it; SVG because a top-level SVG is a scripted document too.
 */
const FRAME_ONLY_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
  "image/svg+xml",
]);

/** Whether `served`, a value `servedContentType` produced, is frame-only. */
export function isFrameOnly(served: string): boolean {
  return FRAME_ONLY_TYPES.has(served.split(";")[0].trim().toLowerCase());
}

/** Whether `served`, a value `servedContentType` produced, is audio or video. */
export function isMediaType(served: string): boolean {
  return served.startsWith("audio/") || served.startsWith("video/");
}

/** Source-like `application/*` types; nothing wants them rendered as such. */
const TEXT_LIKE_APPLICATION: Record<string, true> = {
  "application/javascript": true,
  "application/x-javascript": true,
  "application/typescript": true,
  "application/ld+json": true,
  "application/x-ndjson": true,
  "application/yaml": true,
  "application/x-yaml": true,
  "application/toml": true,
  "application/sql": true,
  "application/x-sh": true,
};

/**
 * The type to serve `stored` as, for the variant the route asked for.
 *
 * `text/javascript` and `text/css` are `text/*` and so fall out of the general
 * rule as `text/plain` on both routes, rather than being special-cased.
 */
export function servedContentType(
  stored: string,
  variant: "download" | "view",
): string {
  const [rawBase, ...parameters] = stored.split(";");
  const base = rawBase.trim().toLowerCase();
  if (!MEDIA_TYPE.test(base)) {
    return OCTET_STREAM;
  }

  const type = mappedType(base, variant);
  // `charset` belongs to text and nothing else, so a type served as anything
  // else never carries one — a claim an uploader made about a ZIP is not
  // replayed as fact on every download of it.
  const charset = !type.startsWith("text/")
    ? null
    : // `text/plain` with no charset is decoded against a locale default
      // rather than UTF-8, which is what turns an attached Chinese log into
      // mojibake in a browser tab. Every text file this deployment produces
      // is UTF-8.
      (findCharset(parameters) ?? (type === TEXT_PLAIN ? "utf-8" : null));
  return charset === null ? type : `${type}; charset=${charset}`;
}

function mappedType(base: string, variant: "download" | "view"): string {
  if (
    base.startsWith("image/") ||
    base.startsWith("audio/") ||
    base.startsWith("video/") ||
    KEPT_TYPES[base]
  ) {
    return base;
  }
  if (VIEWABLE_TYPES[base]) {
    return variant === "view" ? base : TEXT_PLAIN;
  }
  if (base.startsWith("text/") || TEXT_LIKE_APPLICATION[base]) {
    return TEXT_PLAIN;
  }
  return OCTET_STREAM;
}

/**
 * The charset parameter carried through, or null. The name matches
 * case-insensitively and the value is lowercased; every other parameter is
 * dropped, as is a charset that does not look like one.
 */
function findCharset(parameters: string[]): string | null {
  for (const parameter of parameters) {
    const at = parameter.indexOf("=");
    if (at === -1) {
      continue;
    }
    if (parameter.slice(0, at).trim().toLowerCase() !== "charset") {
      continue;
    }
    const candidate = parameter
      .slice(at + 1)
      .trim()
      .toLowerCase();
    if (CHARSET_VALUE.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * What a generic upload is served as on the user content site, by extension.
 * The CLI sends `.js` and `.css` without a type, and a page there needs them
 * as script and style; outside this table a generic file stays generic.
 */
const USERCONTENT_EXTENSION_TYPES: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  xhtml: "application/xhtml+xml",
  xml: "application/xml",
  svg: "image/svg+xml",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  json: "application/json",
  map: "application/json",
  wasm: "application/wasm",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  pdf: "application/pdf",
};

/**
 * The type a file is served as on the user content site (T-873): what it is,
 * with none of the downgrades above. There a script is meant to run, and the
 * site gives each card an origin of its own, so nothing of todou's is
 * exposed by it. Rebuilt from validated pieces all the same, for the reason
 * at the top of this file.
 */
export function usercontentType(stored: string, filename: string): string {
  const [rawBase, ...parameters] = stored.split(";");
  const base = rawBase.trim().toLowerCase();
  const type =
    MEDIA_TYPE.test(base) && base !== OCTET_STREAM
      ? base
      : (USERCONTENT_EXTENSION_TYPES[extensionOf(filename)] ?? OCTET_STREAM);
  if (!type.startsWith("text/")) return type;
  // The same charset rule as `servedContentType`; a stored charset counts
  // only for the stored type it came with.
  const charset =
    (type === base ? findCharset(parameters) : null) ??
    (type === TEXT_PLAIN ? "utf-8" : null);
  return charset === null ? type : `${type}; charset=${charset}`;
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
}
