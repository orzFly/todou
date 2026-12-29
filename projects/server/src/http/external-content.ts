import { OPAQUE_SANDBOX, USERCONTENT_SANDBOX } from "@todou/shared";
import type { Config } from "../config.ts";
import { type RequestLike, requestHost, requestProto } from "./proxy.ts";

/**
 * Where an attachment that is a document of its own runs (T-652, T-873):
 * sandboxed to an opaque origin on todou's address, or on its card's origin
 * on the user content site, under todou's pages at `parent`. `own` is where
 * the document itself is on todou, from `ownAddresses`.
 */
export type FrameSite =
  | { kind: "todou"; own: readonly string[] }
  | { kind: "usercontent"; parent: string };

/**
 * `path` at each origin a browser may have asked this server by, as
 * `Connection-Allowlist` spells an address: `*` in it stands for any rest.
 */
export function ownAddresses(
  c: RequestLike,
  config: Config,
  path: string,
): string[] {
  const { public_origin } = config.http;
  const origins = new Set([
    ...(public_origin === undefined ? [] : [new URL(public_origin).origin]),
    `${requestProto(c, config)}://${requestHost(c, config)}`,
  ]);
  return [...origins].map((origin) => origin + path);
}

/** The part of the policy that holds whether or not the page may connect. */
export function framePolicy(site: FrameSite): string {
  return site.kind === "todou"
    ? // `frame-ancestors` is added by the security-headers middleware, as for
      // every route of todou's that sets a policy of its own.
      `sandbox ${OPAQUE_SANDBOX.join(" ")}`
    : `sandbox ${USERCONTENT_SANDBOX.join(" ")}; frame-ancestors 'self' ${site.parent}`;
}

/**
 * The headers an HTML, XML or SVG attachment answers with (T-1021): it runs,
 * and reaches nothing its author does not already hold here, until the reader
 * opens its network (`external`).
 *
 * One of three layers, each stopping what the others cannot. The CSP stops
 * what the page loads and sends. It has no say over the frame navigating
 * itself away, which the `frame-src` of the todou page around it does
 * (`shellPolicy`). Neither covers `preconnect`, WebRTC and DNS prefetch, nor
 * the connection Chromium opens for a frame before it asks either policy;
 * `Connection-Allowlist` does, in Chromium alone, and where it is ignored
 * those stay open (docs/deploy.md lists them).
 *
 * `Connection-Allowlist` also decides whether the page may load itself again
 * (T-1082). On todou it leaves the page its own address and nothing else of
 * todou's; the user content site holds only the files of the page's card.
 *
 * `trusted` are the origins the operator vouches for, spelled as bare origins
 * in both headers: `Connection-Allowlist` lets nothing through for
 * `https://img.example/*`.
 */
export function frameHeaders({
  site,
  external,
  trusted,
}: {
  site: FrameSite;
  external: boolean;
  trusted: readonly string[];
}): Record<string, string> {
  // A frame's own address names the project and the card on the user content
  // site; no request of the page's carries it out.
  const referrer = { "referrer-policy": "no-referrer" };
  if (external) {
    return { "content-security-policy": framePolicy(site), ...referrer };
  }
  const own = site.kind === "usercontent" ? ["'self'"] : [];
  const only = site.kind === "usercontent" ? "'self'" : "'none'";
  const sources = (...inline: string[]) =>
    [...own, ...inline, "data:", "blob:", ...trusted].join(" ");
  return {
    "content-security-policy": [
      framePolicy(site),
      `default-src ${sources()}`,
      `script-src ${sources("'unsafe-inline'", "'unsafe-eval'")}`,
      `style-src ${sources("'unsafe-inline'")}`,
      `form-action ${only}`,
      `base-uri ${only}`,
      // Safari lets a PDF past this, and past `default-src` on iOS 27.3; there
      // the `sandbox` above is all that stops one (T-1244).
      "object-src 'none'",
    ].join("; "),
    "connection-allowlist": `(${[
      ...(site.kind === "usercontent" ? ["response-origin"] : []),
      ...[...(site.kind === "todou" ? site.own : []), ...trusted].map(
        (address) => JSON.stringify(address),
      ),
    ].join(" ")})`,
    "x-dns-prefetch-control": "off",
    ...referrer,
  };
}
