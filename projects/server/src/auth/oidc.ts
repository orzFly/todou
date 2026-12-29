import { isSameSitePath, RefusedSignIn } from "@todou/shared";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as oidc from "openid-client";
import type { AppContext } from "../bootstrap.ts";
import {
  CLIENT_AUTH_METHODS,
  type Config,
  type OidcClientSettings,
  type OidcProvider,
} from "../config.ts";
import {
  CrossOriginRequestError,
  DomainError,
  SessionRequiredError,
} from "../errors.ts";
import { fetchSiteRefused } from "../middleware/cross-origin.ts";
import { linkIdentity, listIdentities } from "../services/identities.ts";
import {
  admissionActive,
  admissionRefusal,
  oidcAdmissionPolicy,
} from "./admission.ts";
import {
  clearLoginCookie,
  cookieSecure,
  readLoginCookie,
  SESSION_COOKIE,
  startSession,
  writeLoginCookie,
} from "./cookies.ts";
import { hashToken } from "./pat.ts";
import { findOidcProvider } from "./providers.ts";
import { deriveLogin, ProvisionError, provisionUser } from "./provision.ts";
import { validateSession } from "./session.ts";

/** state + PKCE verifier + resume path, alive only for the IdP round-trip. */
const TRANSIENT_COOKIE = "todou_oidc";
const TRANSIENT_MAX_AGE_S = 300;

/**
 * Who the IdP said the person was whose sign-in was just refused for want of
 * an account. The login page states it as a fact about this browser's own
 * sign-in, so it stays with the browser and out of the page's address. Signing
 * it there would not do: a signature is as good in any other browser.
 */
const REFUSED_COOKIE = "todou_oidc_refused";
// Time to find out whom to send it to. After that, signing in once more
// brings it back.
const REFUSED_MAX_AGE_S = 60 * 60;

/**
 * Left by an oidc logout so the next login makes the IdP ask for credentials
 * again (T-636). Logging out ends only todou's session, and /login sends the
 * browser straight back to the IdP, whose own session would otherwise sign
 * whoever sits down next straight in as the account that just left. Long-lived
 * on purpose: that IdP session can outlast any short window, and the marker
 * only goes once a login actually completes.
 */
const REAUTH_COOKIE = "todou_oidc_reauth";
// Narrow, so it does not ride every request for as long as it lives. That
// rules out a `__Host-` name; one planted by a sibling host only costs an
// extra prompt at the IdP.
const REAUTH_PATH = "/api/auth";
// The cap browsers put on a cookie's lifetime anyway.
const REAUTH_MAX_AGE_S = 400 * 24 * 60 * 60;

const SIGN_IN_SETTINGS = "/settings/sign-in";

export type OidcErrorCode =
  | "state_mismatch"
  | "exchange_failed"
  | "claim_missing"
  | "admission_denied"
  | "provision_denied"
  | "account_disabled"
  | "provider_unavailable"
  | "session_changed"
  | "identity_taken"
  | "already_linked";

/** Only same-site paths may be resumed after login (mirrors the web rule). */
export function safeRedirect(value: unknown): string {
  return isSameSitePath(value) ? value : "/";
}

const discoveries = new WeakMap<OidcProvider, Promise<oidc.Configuration>>();

/** The endpoints this server dials itself — the ones a deployer may rebase
 *  onto an internal address. `authorization_endpoint` is the browser's, and
 *  `issuer` is an identity compared against the ID token's `iss`. */
const INTERNAL_ENDPOINT_KEYS = [
  "token_endpoint",
  "userinfo_endpoint",
  "jwks_uri",
] as const;

/**
 * Exported to be tested on its own: the stub issuer speaks only plaintext
 * http, so the combination this exists for — an https issuer reached over a
 * plaintext internal address — has no end-to-end case.
 */
export function applyInternalEndpoints(
  as: oidc.ServerMetadata,
  cfg: OidcClientSettings,
): oidc.ServerMetadata {
  const overrides: Partial<
    Record<(typeof INTERNAL_ENDPOINT_KEYS)[number], string>
  > = {};
  for (const key of INTERNAL_ENDPOINT_KEYS) {
    const exact = cfg[key];
    if (exact !== undefined) {
      overrides[key] = exact;
      continue;
    }
    // An endpoint discovery never published stays unpublished: inventing one
    // would claim a capability the IdP did not.
    const published = as[key];
    if (cfg.internal_origin === undefined || published === undefined) continue;
    const rebased = new URL(cfg.internal_origin);
    const original = new URL(published);
    rebased.pathname = original.pathname;
    rebased.search = original.search;
    overrides[key] = rebased.toString();
  }
  return { ...as, ...overrides };
}

/** Whether any address this config will dial is plaintext http. */
export function needsInsecureTransport(as: oidc.ServerMetadata): boolean {
  return [
    as.issuer,
    // Counted too: buildAuthorizationUrl consults the same switch.
    as.authorization_endpoint,
    ...INTERNAL_ENDPOINT_KEYS.map((key) => as[key]),
  ].some((value) => value?.startsWith("http://") === true);
}

/** Neither is handed the secret: with no argument they read `client_secret`
 *  off the client metadata at request time, and that metadata is already
 *  todou's to give. Passing it would keep a second copy of the secret.
 *
 *  The price is that openid-client memoises both secret-less forms into one
 *  WeakMap keyed by the client metadata object, so the first method to reach
 *  a given client answers for the other one too. Safe here because a
 *  Configuration pins one client object to one config and one server
 *  metadata, which negotiate the same method every request — but driving
 *  both methods through a single client object will not work. */
const CLIENT_AUTH_IMPLS: Record<
  (typeof CLIENT_AUTH_METHODS)[number],
  oidc.ClientAuth
> = {
  client_secret_post: oidc.ClientSecretPost(),
  client_secret_basic: oidc.ClientSecretBasic(),
};

/**
 * Picks the client authentication method per request, because `ClientAuth`
 * is handed the server metadata it has to negotiate against — so nothing
 * here has to wait for discovery or rebuild a Configuration.
 *
 * A declaration naming none of the methods todou implements does not veto:
 * this card exists because those declarations disagree with what the IdP
 * accepts, in both directions, and an IdP that declares only
 * `private_key_jwt` while accepting post logs in today.
 */
export function clientAuthFor(cfg: OidcClientSettings): oidc.ClientAuth {
  return (as, client, body, headers) => {
    const declared = as.token_endpoint_auth_methods_supported ?? [];
    const method =
      cfg.token_endpoint_auth_method ??
      // Not `CLIENT_AUTH_METHODS.includes(x)`: `as const` narrows that
      // argument to the two literals, and `declared` is a string[].
      CLIENT_AUTH_METHODS.find((candidate) => declared.includes(candidate)) ??
      CLIENT_AUTH_METHODS[0];
    CLIENT_AUTH_IMPLS[method](as, client, body, headers);
  };
}

/**
 * Discovery is lazy and cached per provider: doing it at boot would chain
 * todou's startup to every IdP being up, and self-hosted boxes routinely
 * start both together — and with two IdPs, one being down must not keep
 * the other's users out. A failure clears the cache so the next attempt
 * retries.
 */
function getIdp(provider: OidcProvider): Promise<oidc.Configuration> {
  let discovered = discoveries.get(provider);
  if (!discovered) {
    const cfg = provider.settings;
    discovered = oidc
      .discovery(
        new URL(cfg.issuer),
        cfg.client_id,
        { client_secret: cfg.client_secret },
        clientAuthFor(cfg),
        // An http:// issuer is the deployer's explicit choice (intranet
        // IdPs, the test stub); openid-client refuses it by default.
        cfg.issuer.startsWith("http://")
          ? { execute: [oidc.allowInsecureRequests] }
          : undefined,
      )
      // Before the .catch, so an IdP publishing an address that will not
      // parse lands in the existing oidc_unavailable path.
      .then((fromDiscovery) => {
        const overridden =
          cfg.internal_origin !== undefined ||
          INTERNAL_ENDPOINT_KEYS.some((key) => cfg[key] !== undefined);
        if (!overridden) return fromDiscovery;
        const patched = applyInternalEndpoints(
          fromDiscovery.serverMetadata(),
          cfg,
        );
        const rebuilt = new oidc.Configuration(
          patched,
          cfg.client_id,
          { client_secret: cfg.client_secret },
          clientAuthFor(cfg),
        );
        // A constructed Configuration always starts out TLS-only, whatever
        // discovery was told, so the allowance is re-applied here.
        if (needsInsecureTransport(patched)) {
          oidc.allowInsecureRequests(rebuilt);
        }
        return rebuilt;
      })
      .catch((cause) => {
        discoveries.delete(provider);
        throw new DomainError(
          503,
          "oidc_unavailable",
          `oidc issuer discovery failed for provider "${provider.id}": ${String(cause)}`,
        );
      });
    discoveries.set(provider, discovered);
  }
  return discovered;
}

type TransientPayload = {
  state: string;
  verifier: string;
  redirect: string;
  provider: string;
  intent: "login" | "link";
  /** Link only: hashToken of the session cookie the link started from. */
  session?: string;
};

function encodeTransient(payload: TransientPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function decodeTransient(value: string): TransientPayload | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<TransientPayload>;
    if (
      typeof parsed.state === "string" &&
      typeof parsed.verifier === "string" &&
      typeof parsed.redirect === "string" &&
      typeof parsed.provider === "string" &&
      (parsed.intent === "login" ||
        (parsed.intent === "link" && typeof parsed.session === "string"))
    ) {
      return parsed as TransientPayload;
    }
  } catch {
    // Fall through: a mangled cookie reads as "no flow in progress".
  }
  return null;
}

// biome-ignore lint/suspicious/noExplicitAny: works for every route env
type AnyContext = Context<any>;

function rememberRefusal(
  c: AnyContext,
  config: Config,
  refused: RefusedSignIn,
): void {
  writeLoginCookie(
    c,
    config,
    REFUSED_COOKIE,
    Buffer.from(JSON.stringify(refused)).toString("base64url"),
    { maxAge: REFUSED_MAX_AGE_S },
  );
}

/** What this browser's own last sign-in was refused as, for the login page. */
export function refusedSignIn(
  c: AnyContext,
  config: Config,
): RefusedSignIn | undefined {
  const value = readLoginCookie(c, config, REFUSED_COOKIE);
  if (value === undefined) return undefined;
  try {
    return RefusedSignIn.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
  } catch {
    // A mangled cookie reads as no refusal.
    return undefined;
  }
}

/** `path?query` with the unset entries left out, and no "?" when none is
 *  left. A resume path of "/" is the default and goes unsaid. */
function pageUrl(
  path: string,
  params: Record<string, string | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (key === "redirect" && value === "/") continue;
    query.set(key, value);
  }
  const search = query.toString();
  return search === "" ? path : `${path}?${search}`;
}

/** `GET /api/auth/login` with no provider: the one there is, or the page
 *  that lets the person choose. */
export function oidcLoginChoice(
  c: AnyContext,
  ctx: AppContext,
): Promise<Response> | Response {
  const [only, ...others] = ctx.config.oidcProviders;
  if (only && others.length === 0) return oidcLoginRedirect(c, ctx, only.id);
  return c.redirect(
    pageUrl("/login", { redirect: safeRedirect(c.req.query("redirect")) }),
    302,
  );
}

export async function oidcLoginRedirect(
  c: AnyContext,
  ctx: AppContext,
  providerId: string,
): Promise<Response> {
  const redirect = safeRedirect(c.req.query("redirect"));
  const provider = findOidcProvider(ctx.config, providerId);
  if (!provider) return c.redirect(pageUrl("/login", { redirect }), 302);
  const idp = await discover(provider);
  if (!idp) {
    return c.redirect(
      pageUrl("/login", {
        error: "provider_unavailable" satisfies OidcErrorCode,
        provider: provider.id,
        redirect,
      }),
      302,
    );
  }
  return startAuthorization(c, ctx, provider, idp, {
    intent: "login",
    redirect,
    // Not select_account: the account that logged out must not be one click
    // away. A login form still lets the next person pick any account.
    promptLogin: getCookie(c, REAUTH_COOKIE) !== undefined,
  });
}

/**
 * Starts linking another provider's identity to the signed-in account.
 * Only a browser session may: a leaked PAT that could link its holder's
 * IdP identity would come out of it with a full web session.
 */
export async function oidcLinkRedirect(
  c: AnyContext,
  ctx: AppContext,
  providerId: string,
): Promise<Response> {
  if (c.req.header("authorization") !== undefined) {
    throw new SessionRequiredError();
  }
  // A GET, so the global guard lets it through; another site must still not
  // be able to send somebody off to link an identity.
  if (fetchSiteRefused(c.req.header("sec-fetch-site"))) {
    throw new CrossOriginRequestError();
  }
  const db = ctx.router.system();
  const cookie = readLoginCookie(c, ctx.config, SESSION_COOKIE);
  const user = cookie ? await validateSession(db, cookie) : null;
  if (!cookie || !user) {
    return c.redirect(pageUrl("/login", { redirect: SIGN_IN_SETTINGS }), 302);
  }
  const provider = findOidcProvider(ctx.config, providerId);
  if (!provider) return c.redirect(SIGN_IN_SETTINGS, 302);
  const linkFailure = (code: OidcErrorCode) =>
    c.redirect(
      pageUrl(SIGN_IN_SETTINGS, { error: code, provider: provider.id }),
      302,
    );
  const held = await listIdentities(db, user.id);
  if (held.some((identity) => identity.provider === provider.id)) {
    return linkFailure("already_linked");
  }
  const idp = await discover(provider);
  if (!idp) return linkFailure("provider_unavailable");
  return startAuthorization(c, ctx, provider, idp, {
    intent: "link",
    redirect: SIGN_IN_SETTINGS,
    session: hashToken(cookie),
    // Credentials typed at that IdP now, not an IdP session of unknown
    // provenance left in this browser.
    promptLogin: true,
  });
}

/** null when the IdP cannot be reached; the cause goes to the log. */
async function discover(
  provider: OidcProvider,
): Promise<oidc.Configuration | null> {
  try {
    return await getIdp(provider);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    return null;
  }
}

async function startAuthorization(
  c: AnyContext,
  ctx: AppContext,
  provider: OidcProvider,
  idp: oidc.Configuration,
  flow: {
    intent: TransientPayload["intent"];
    redirect: string;
    session?: string;
    promptLogin: boolean;
  },
): Promise<Response> {
  const verifier = oidc.randomPKCECodeVerifier();
  const challenge = await oidc.calculatePKCECodeChallenge(verifier);
  const state = oidc.randomState();

  const authUrl = oidc.buildAuthorizationUrl(idp, {
    redirect_uri: callbackUri(ctx.config, provider),
    scope: provider.settings.scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(flow.promptLogin ? { prompt: "login" } : {}),
  });

  writeLoginCookie(
    c,
    ctx.config,
    TRANSIENT_COOKIE,
    encodeTransient({
      state,
      verifier,
      redirect: flow.redirect,
      provider: provider.id,
      intent: flow.intent,
      ...(flow.session === undefined ? {} : { session: flow.session }),
    }),
    { maxAge: TRANSIENT_MAX_AGE_S },
  );
  return c.redirect(authUrl.toString(), 302);
}

/**
 * The redirect URI of one provider. The path names the provider, so a code
 * one IdP issued cannot be carried to another's token endpoint (the mix-up
 * attack RFC 9700 answers with a redirect URI per IdP). `pathProviderId` is
 * null for a path that is no provider's callback.
 */
export async function oidcCallback(
  c: AnyContext,
  ctx: AppContext,
  pathProviderId: string | null,
): Promise<Response> {
  const transientRaw = readLoginCookie(c, ctx.config, TRANSIENT_COOKIE);
  clearLoginCookie(c, ctx.config, TRANSIENT_COOKIE);
  const transient = transientRaw ? decodeTransient(transientRaw) : null;

  const fail = (code: OidcErrorCode) => {
    if (transient?.intent === "link") {
      return c.redirect(
        pageUrl(SIGN_IN_SETTINGS, {
          error: code,
          provider: transient.provider,
        }),
        302,
      );
    }
    const named = transient
      ? transient.provider
      : pathProviderId !== null &&
          findOidcProvider(ctx.config, pathProviderId) !== undefined
        ? pathProviderId
        : undefined;
    return c.redirect(
      pageUrl("/login", {
        error: code,
        provider: named,
        // The cookie is unsigned, so what it carries is checked like any
        // input.
        redirect: transient ? safeRedirect(transient.redirect) : undefined,
      }),
      302,
    );
  };

  if (!transient || transient.provider !== pathProviderId) {
    return fail("state_mismatch");
  }
  // Gone from the config since the flow started.
  const provider = findOidcProvider(ctx.config, transient.provider);
  if (!provider) return fail("state_mismatch");

  // The grant call verifies state/code against this URL's query; rebuild it
  // on the public origin so it matches the redirect_uri the flow started with.
  const publicUrl = new URL(callbackUri(ctx.config, provider));
  publicUrl.search = new URL(c.req.url).search;

  // Checked here rather than diagnosed out of the grant error: the
  // distinction matters for humans (stale bookmark vs broken IdP).
  if (publicUrl.searchParams.get("state") !== transient.state) {
    return fail("state_mismatch");
  }

  // Before the code is spent: the account to link is the one whose session
  // started the flow. The cookie carrying that hash is unsigned, and over
  // plain http a sibling host could plant one, but the session value is
  // httpOnly, so nobody else can compute the hash of this browser's session.
  const db = ctx.router.system();
  let linkTo: { id: number } | null = null;
  if (transient.intent === "link") {
    const session = readLoginCookie(c, ctx.config, SESSION_COOKIE);
    const user =
      session && hashToken(session) === transient.session
        ? await validateSession(db, session)
        : null;
    if (!user) return fail("session_changed");
    linkTo = user;
  }

  let tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;
  try {
    const idp = await getIdp(provider);
    tokens = await oidc.authorizationCodeGrant(idp, publicUrl, {
      pkceCodeVerifier: transient.verifier,
      expectedState: transient.state,
    });
  } catch (cause) {
    console.error(
      `oidc code exchange failed for provider "${provider.id}":`,
      String(cause),
    );
    return fail("exchange_failed");
  }

  const claims = tokens.claims();
  if (!claims?.sub) return fail("claim_missing");

  // Some IdPs keep profile claims off the ID token; userinfo has them all.
  // Fetched at most once, and only when a claim the callback needs is absent.
  const subject = claims.sub;
  let userinfo: Promise<oidc.UserInfoResponse> | undefined;
  const fromUserinfo = () => {
    userinfo ??= getIdp(provider).then((idp) =>
      oidc.fetchUserInfo(idp, tokens.access_token, subject),
    );
    return userinfo;
  };

  const loginClaim = provider.settings.login_claim;
  let rawLogin = claims[loginClaim];
  if (typeof rawLogin !== "string" || rawLogin === "") {
    try {
      rawLogin = (await fromUserinfo())[loginClaim];
    } catch (cause) {
      console.error("oidc userinfo fetch failed:", String(cause));
      // A link keys on `sub` alone; the name is only shown.
      if (linkTo === null) return fail("claim_missing");
      rawLogin = undefined;
    }
  }
  const upstreamName =
    typeof rawLogin === "string" && rawLogin !== "" ? rawLogin : null;
  const login = upstreamName === null ? null : deriveLogin(upstreamName);
  if (linkTo === null && login === null) return fail("claim_missing");

  // Before provisioning, so a refused identity never gets an account, and
  // on every login, so an existing account that stops qualifying stops
  // signing in. A link checks it too: an identity it refuses could be
  // linked but never used.
  const policy = oidcAdmissionPolicy(provider.settings);
  if (admissionActive(policy)) {
    // A claim nobody could produce reads as absent, which refuses.
    const claim = async (name: string, needed: boolean): Promise<unknown> => {
      if (!needed || claims[name] !== undefined) return claims[name];
      try {
        return (await fromUserinfo())[name];
      } catch (cause) {
        console.error("oidc userinfo fetch failed:", String(cause));
        return undefined;
      }
    };
    const refusal = admissionRefusal(policy, {
      email: await claim("email", policy.allowedEmailDomains.length > 0),
      emailVerified: await claim("email_verified", policy.requireEmailVerified),
      groups: await claim(
        provider.settings.groups_claim,
        policy.allowedGroups.length > 0,
      ),
    });
    if (refusal !== null) {
      console.error(
        `oidc admission (provider "${provider.id}") refused subject ${JSON.stringify(subject)}: ${refusal}`,
      );
      return fail("admission_denied");
    }
  }

  if (linkTo !== null) {
    const outcome = await linkIdentity(db, {
      userId: linkTo.id,
      provider: provider.id,
      subject,
      upstreamName,
    });
    if (outcome !== "linked") return fail(outcome);
    return c.redirect(SIGN_IN_SETTINGS, 302);
  }

  // Only narrows: a login without one has already failed above.
  if (login === null) return fail("claim_missing");

  let user: Awaited<ReturnType<typeof provisionUser>>;
  try {
    user = await provisionUser(
      db,
      {
        provider: provider.id,
        subject,
        upstreamName,
        login,
        name: typeof claims.name === "string" ? claims.name : null,
        email: typeof claims.email === "string" ? claims.email : null,
      },
      { autoCreate: provider.settings.auto_create },
    );
  } catch (cause) {
    if (cause instanceof ProvisionError) {
      // The subject is exactly what an admin needs for `todou-server user
      // bind-subject` — hand it to the person standing at the closed door.
      // A disabled account is already bound, so there it would only mislead.
      if (cause.reason === "provision_denied") {
        rememberRefusal(c, ctx.config, { provider: provider.id, subject });
      }
      return fail(cause.reason);
    }
    throw cause;
  }

  await startSession(c, ctx.config, db, user.id);
  deleteCookie(c, REAUTH_COOKIE, { path: REAUTH_PATH });
  clearLoginCookie(c, ctx.config, REFUSED_COOKIE);
  return c.redirect(safeRedirect(transient.redirect), 302);
}

export function markReauthRequired(c: AnyContext, config: Config): void {
  setCookie(c, REAUTH_COOKIE, "1", {
    httpOnly: true,
    sameSite: "Lax",
    secure: cookieSecure(c, config),
    path: REAUTH_PATH,
    maxAge: REAUTH_MAX_AGE_S,
  });
}

/** Never read off the request: loadConfig refuses oidc mode without
 *  http.public_origin (T-644). */
function callbackUri(config: Config, provider: OidcProvider): string {
  return `${config.http.public_origin as string}${provider.callbackPath}`;
}
