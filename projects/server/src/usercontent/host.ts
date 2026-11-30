import type { Config } from "../config.ts";
import { type RequestLike, requestHost } from "../http/proxy.ts";

/**
 * Whether a request is for the user content site (T-873), and which card's
 * subdomain: null when it is not for the site at all, `"invalid"` for the
 * site's bare host or a host deeper than one label under it, else the label,
 * lowercased and not yet verified.
 *
 * Everything that is not null belongs to the site alone: none of todou's
 * routes, middleware or static files may answer on these hosts.
 */
export function usercontentHostOf(
  c: RequestLike,
  config: Config,
): string | null {
  const origin = config.http.usercontent_origin;
  if (origin === undefined) return null;
  const site = new URL(origin).hostname;
  let host: string;
  try {
    host = new URL(`http://${requestHost(c, config)}`).hostname;
  } catch {
    return null;
  }
  // `uc.example.` is the same name as `uc.example`, and has to be the site
  // just as surely.
  host = host.replace(/\.$/, "");
  if (host === site) return "invalid";
  if (!host.endsWith(`.${site}`)) return null;
  const label = host.slice(0, -(site.length + 1));
  return label.includes(".") ? "invalid" : label;
}
