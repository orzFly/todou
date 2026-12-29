import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Config } from "../config.ts";
import type { Db } from "../db/driver.ts";
import { type RequestLike, requestProto } from "../http/proxy.ts";
import { createSession, destroySession } from "./session.ts";

/**
 * Who is signed in, the oidc flow under way in this browser, and the sign-in
 * it was last refused.
 */
type LoginCookie = "todou_session" | "todou_oidc" | "todou_oidc_refused";

export const SESSION_COOKIE = "todou_session" satisfies LoginCookie;

// biome-ignore lint/suspicious/noExplicitAny: works for every route env
type AnyContext = Context<any>;

function httpsOrigin(config: Config): boolean {
  return config.http.public_origin?.startsWith("https://") === true;
}

/**
 * An https public_origin is enough on its own: a proxy that sends no
 * X-Forwarded-Proto, or that trusted_proxies does not list, looks like plain
 * http from here, and nothing else would show that the flag had gone.
 */
export function cookieSecure(c: RequestLike, config: Config): boolean {
  return (
    config.auth.cookie_secure ??
    (httpsOrigin(config) || requestProto(c, config) === "https")
  );
}

export function cookieWarnings(config: Config): string[] {
  const { mode, cookie_secure } = config.auth;
  // Forward mode sets no session cookie.
  if (mode === "forward" || cookie_secure !== false || !httpsOrigin(config)) {
    return [];
  }
  return [
    "auth.cookie_secure is false while http.public_origin is https: the session cookie also travels over plain http, and another host on the same domain can replace it — remove the setting unless people sign in at a plain http address",
  ];
}

/**
 * A page on a sibling host can set a cookie for the whole domain, and the
 * request does not say who set it. Browsers refuse that for a `__Host-` name,
 * so that name is the only one read wherever it can be used. It needs Secure,
 * which leaves plain http with the bare name.
 */
function prefixOf(c: RequestLike, config: Config): "host" | undefined {
  return cookieSecure(c, config) ? "host" : undefined;
}

export function readLoginCookie(
  c: AnyContext,
  config: Config,
  name: LoginCookie,
): string | undefined {
  return getCookie(c, name, prefixOf(c, config));
}

export function writeLoginCookie(
  c: AnyContext,
  config: Config,
  name: LoginCookie,
  value: string,
  lifetime: { expires: Date } | { maxAge: number },
): void {
  setCookie(c, name, value, {
    prefix: prefixOf(c, config),
    httpOnly: true,
    // Lax, not Strict: it still rides top-level navigations, which the oidc
    // callback redirect is.
    sameSite: "Lax",
    path: "/",
    secure: cookieSecure(c, config),
    ...lifetime,
  });
}

export function clearLoginCookie(
  c: AnyContext,
  config: Config,
  name: LoginCookie,
): void {
  // With the prefix hono adds Secure, which a browser wants on the deletion
  // of a `__Host-` cookie too.
  deleteCookie(c, name, { prefix: prefixOf(c, config), path: "/" });
}

/** Signs this browser in as `userId`. */
export async function startSession(
  c: AnyContext,
  config: Config,
  db: Db,
  userId: number,
): Promise<void> {
  const session = await createSession(db, userId);
  writeLoginCookie(c, config, SESSION_COOKIE, session.value, {
    expires: session.expiresAt,
  });
  if (prefixOf(c, config) === undefined) return;
  // A session from before the prefix (T-635) is no longer read, but its row
  // is still good, and its cookie may have been issued without Secure.
  const unprefixed = getCookie(c, SESSION_COOKIE);
  if (unprefixed === undefined) return;
  await destroySession(db, unprefixed);
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
}
