import { NETWORK_PASS, NETWORK_PASS_COOKIE } from "@todou/shared";
import type { Context } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { cookieSecure } from "../auth/cookies.ts";
import type { AppEnv } from "../auth/middleware.ts";

/**
 * Whether todou's own page asked for this load with its network on, as the
 * reader told it to (T-1086): `pass`, from the address, is also in a cookie,
 * which no framed page can write.
 *
 * Neither the headers of a request nor the sign-in it carries tell the two
 * apart in every browser.
 *
 * The cookie goes with the answer, before the page in it runs, so a pass
 * holds for one load: a page let out with one learns it from its own address.
 */
export function spendNetworkPass(c: Context<AppEnv>, pass: string): boolean {
  if (!NETWORK_PASS.test(pass)) return false;
  const name = NETWORK_PASS_COOKIE + pass;
  const prefixes = cookieSecure(c, c.get("appCtx").config)
    ? (["host"] as const)
    : (["host", undefined] as const);
  for (const prefix of prefixes) {
    if (getCookie(c, name, prefix) === undefined) continue;
    deleteCookie(c, name, { prefix, path: "/" });
    return true;
  }
  return false;
}
