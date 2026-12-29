import {
  ACT_AS_HEADER,
  type AgentContext,
  type IdentityRefusal,
} from "@todou/shared";
import { createMiddleware } from "hono/factory";
import type { AppContext } from "../bootstrap.ts";
import type { Config } from "../config.ts";
import { DomainError, UnauthorizedError } from "../errors.ts";
import { peerTrust, type RequestLike } from "../http/proxy.ts";
import { resolveActAs } from "./act-as.ts";
import { admissionRefusal, forwardAdmissionPolicy } from "./admission.ts";
import { readLoginCookie, SESSION_COOKIE } from "./cookies.ts";
import { type PresentedToken, type UserRow, verifyPat } from "./pat.ts";
import { deriveLogin, provisionUser, upstreamName } from "./provision.ts";
import { validateSession } from "./session.ts";

export type AppEnv = {
  Variables: {
    appCtx: AppContext;
    user: UserRow;
    /**
     * Who holds the Bearer token when the request acts as an agent (T-693);
     * null otherwise. Only for code that must know whose credential keeps
     * the request alive (SSE) — everything else reads `user`.
     */
    bearer: UserRow | null;
    /**
     * The token that authenticated the request, act-as included; null for a
     * session or a forward identity (T-640). Whether it may manage
     * credentials is `requireAuthScope`'s question, never a handler's.
     */
    token: PresentedToken | null;
    /** Parsed x-todou-agent-context header; null when absent. */
    agentContext: AgentContext | null;
    /** Set by the upload-route body limiters; the API-wide one stands down. */
    bodyLimitScoped?: true;
    /**
     * Set by a route whose event stream is to be compressed, frame by frame.
     * For one that ends by itself: on the change feed every idle connection
     * would keep an encoder's memory for as long as it stays open.
     */
    compressEventStream?: true;
  };
};

/**
 * The names of all the headers `authMiddleware` resolves an identity from. A
 * request made on behalf of another is the same caller only with every one
 * of them copied: without the groups, say, it is refused admission. Forward
 * mode's are found by the `_header` their settings end in, so that a new one
 * is not left out.
 */
export function identityHeaders(config: Config): string[] {
  const { mode, forward } = config.auth;
  const forwarded = Object.entries(mode === "forward" ? forward : {})
    .filter(([setting]) => setting.endsWith("_header"))
    .map(([, name]) => name);
  return ["cookie", "authorization", ACT_AS_HEADER, ...forwarded].filter(
    (name): name is string => typeof name === "string" && name !== "",
  );
}

/**
 * Resolves the request identity: Bearer PAT first, then session cookie.
 * A malformed or invalid PAT is a hard 401 — it never falls through to the
 * cookie or to any implicit identity, in every auth mode.
 */
export function authMiddleware(ctx: AppContext) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const header = c.req.header("authorization");
    if (header !== undefined) {
      const [scheme, ...rest] = header.split(" ");
      const token = rest.join(" ").trim();
      if (scheme?.toLowerCase() !== "bearer" || token === "") {
        throw new UnauthorizedError("malformed authorization header");
      }
      const system = ctx.router.system();
      const verified = await verifyPat(system, token);
      if (!verified) throw new UnauthorizedError("invalid token");
      c.set("token", {
        id: verified.id,
        hash: verified.hash,
        scopes: verified.scopes,
      });
      const actAs = c.req.header(ACT_AS_HEADER);
      if (actAs === undefined) {
        c.set("user", verified.user);
        c.set("bearer", null);
      } else {
        c.set(
          "user",
          await resolveActAs(system, verified.user, verified.scopes, actAs),
        );
        c.set("bearer", verified.user);
      }
      return next();
    }

    // Refused rather than ignored: ignoring it would write as the human
    // while the caller believes it is writing as the agent.
    if (c.req.header(ACT_AS_HEADER) !== undefined) {
      throw new UnauthorizedError(
        `${ACT_AS_HEADER} requires token authentication`,
      );
    }
    c.set("bearer", null);
    c.set("token", null);

    if (ctx.config.auth.mode === "forward") {
      c.set("user", await forwardUser(c, ctx));
      return next();
    }

    const cookie = readLoginCookie(c, ctx.config, SESSION_COOKIE);
    if (cookie) {
      const user = await validateSession(ctx.router.system(), cookie);
      if (user) {
        c.set("user", user);
        return next();
      }
    }
    throw new UnauthorizedError();
  });
}

/**
 * Forward mode: the reverse proxy authenticated the human; every request is
 * resolved from the identity headers alone — no session, no cookie. The
 * durable subject key is auth.forward.subject_header when configured, else
 * the asserted username itself; either way renaming a login inside todou
 * never detaches the identity. The 401s stay distinguishable
 * on purpose — untrusted peer (points at http.trusted_proxies, observed
 * address only in the log), no peer address at all (no configuration can
 * help), identity header missing or unusable — because "which side is
 * misconfigured" is the first question a forward-auth deployment debugs.
 */
async function forwardUser(c: RequestLike, ctx: AppContext): Promise<UserRow> {
  const forward = ctx.config.auth.forward;
  // user_header presence is enforced by loadConfig in forward mode.
  const userHeader = forward.user_header as string;
  const trust = peerTrust(c, ctx.config);
  if (!trust.trusted) {
    if (trust.reason === "not-listed") {
      console.error(
        `forward auth: rejected peer ${trust.addr} — not in http.trusted_proxies`,
      );
      throw new UnauthorizedError(
        "request did not arrive from a trusted proxy (check http.trusted_proxies; the observed peer address is in the server log)",
      );
    }
    console.error(
      "forward auth: rejected a request with no peer address (no node socket in the adapter env)",
    );
    throw new UnauthorizedError(
      "this request has no peer address, so proxy trust cannot be decided at all; nothing in the configuration can change that (the server log has the detail)",
    );
  }
  const raw = c.req.header(userHeader);
  if (raw === undefined || raw.trim() === "") {
    throw new UnauthorizedError(
      `identity header ${userHeader} missing (the proxy must set it)`,
    );
  }
  // Non-null: the blank check above is the only way deriveLogin refuses.
  const login = deriveLogin(raw) as string;
  const subject = forwardSubject(c, forward, upstreamName(raw));
  const email = forward.email_header
    ? c.req.header(forward.email_header)
    : null;
  // Per request, like the identity itself, so an account the proxy stops
  // vouching for loses access on its next request.
  const refusal = admissionRefusal(forwardAdmissionPolicy(ctx.config), {
    email,
    groups: forward.groups_header ? c.req.header(forward.groups_header) : null,
  });
  if (refusal !== null) {
    console.error(
      `forward auth: admission refused ${JSON.stringify(login)}: ${refusal}`,
    );
    throw new DomainError(
      403,
      "admission_denied" satisfies IdentityRefusal,
      "this identity is not admitted by the auth.forward admission settings (the server log has the reason)",
    );
  }
  return provisionUser(
    ctx.router.system(),
    {
      provider: "forward",
      subject,
      upstreamName: raw,
      login,
      name: forward.name_header ? c.req.header(forward.name_header) : null,
      email,
      legacySubjects: forward.migrate_legacy_subjects
        ? [upstreamName(subject), upstreamName(raw)]
        : undefined,
    },
    { autoCreate: forward.auto_create },
  );
}

/**
 * The stable id is taken verbatim and compared exactly, like an oidc `sub`.
 * A missing one is a 401 rather than a fall-back to the username: falling
 * back would let one proxy misconfiguration reopen the reissued-username
 * hole subject_header exists to close.
 */
function forwardSubject(
  c: RequestLike,
  forward: Config["auth"]["forward"],
  username: string,
): string {
  if (!forward.subject_header) return username;
  const subject = c.req.header(forward.subject_header);
  if (subject === undefined || subject === "") {
    throw new UnauthorizedError(
      `identity header ${forward.subject_header} missing (the proxy must set it)`,
    );
  }
  return subject;
}
