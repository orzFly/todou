import {
  OPAQUE_SANDBOX,
  parseInternalHref,
  USERCONTENT_SANDBOX,
} from "@todou/shared";

const OPAQUE = OPAQUE_SANDBOX.join(" ");

/**
 * The `sandbox` an HTML frame gets, decided with the address it loads
 * (T-873) — nowhere else may decide it.
 *
 * The user content site's tokens add `allow-same-origin`, which is safe only
 * for a document that really runs on that site: todou's own attachment
 * `/view`, which the server hands on to the card's subdomain. Any other
 * address on todou's own origin — the page a file not sent yet is framed at
 * (`previewFrameSrc`) — would run as todou with it, so it keeps the opaque
 * sandbox. A `/view` the server answers itself after all (a draft) is still
 * opaque: its response's CSP sandbox meets this one, and the browser keeps
 * what both allow.
 *
 * An object URL is a mail's part, which gets nothing, scripts included, as
 * the message it came with gets nothing (T-1078).
 */
export function frameSandbox(src: string, usercontent: boolean): string {
  if (src.startsWith("blob:")) return "";
  if (!usercontent) return OPAQUE;
  const target = parseInternalHref(src);
  if (target?.kind !== "attachment" || target.variant !== "view") return OPAQUE;
  return USERCONTENT_SANDBOX.join(" ");
}
