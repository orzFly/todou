import { parseInternalHref, USERCONTENT_SANDBOX } from "@todou/shared";

/** Scripts on an opaque origin: no cookies, no storage, nothing of todou's. */
const OPAQUE = "allow-scripts";

/**
 * The `sandbox` an HTML frame gets, decided with the address it loads
 * (T-873) — nowhere else may decide it.
 *
 * The user content site's tokens add `allow-same-origin`, which is safe only
 * for a document that really runs on that site: todou's own attachment
 * `/view`, which the server hands on to the card's subdomain. Any other
 * address — a staged file's `blob:` URL above all, whose origin is todou's
 * own — would run as todou with it, so it keeps the opaque sandbox. A `/view`
 * the server answers itself after all (a draft) is still opaque: its
 * response's CSP sandbox meets this one, and the browser keeps what both
 * allow.
 */
export function frameSandbox(src: string, usercontent: boolean): string {
  if (!usercontent) return OPAQUE;
  const target = parseInternalHref(src);
  if (target?.kind !== "attachment" || target.variant !== "view") return OPAQUE;
  return USERCONTENT_SANDBOX.join(" ");
}
