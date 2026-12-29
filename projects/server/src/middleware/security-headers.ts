import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../auth/middleware.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Config } from "../config.ts";

/** Inline `<script>` bodies only; a `src` script is covered by 'self'. */
const INLINE_SCRIPT = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(INLINE_SCRIPT)].map(
    ([, body]) =>
      `'sha256-${createHash("sha256")
        .update(body ?? "")
        .digest("base64")}'`,
  );
}

/**
 * The shell's own policy. The script directives are the second line behind
 * the markdown and mermaid sanitizers; 'wasm-unsafe-eval' is shiki's Oniguruma
 * build.
 *
 * The rest keeps a card from making the reader's browser call a host its
 * author picked (T-1021). Outside images are withheld in the web client,
 * which can let one in when the reader says so and a policy fixed at page
 * load cannot; everything else that loads is held here, to todou, the store
 * its files are on, and the user content site. With the image proxy on, an
 * image that slips past the client is stopped here as well, since those let
 * in come from the proxy.
 *
 * `frame-src` is also the only thing that stops an embedded page from sending
 * its own frame elsewhere, which its own policy has no say in.
 */
export function shellPolicy({
  scriptHashes,
  store,
  config,
}: {
  scriptHashes: readonly string[];
  /** `StorageBackend.browserSource()`. */
  store: string | null;
  config: Pick<Config, "http" | "external_content">;
}): string {
  const { image_proxy: proxy, trusted_origins } = config.external_content;
  const files = store === null ? [] : [store];
  const directive = (name: string, ...sources: string[]) =>
    [name, ...sources].join(" ");
  return [
    directive("default-src", "'self'"),
    directive("script-src", "'self'", "'wasm-unsafe-eval'", ...scriptHashes),
    // Mermaid drawings, code highlighting and the editor write style elements
    // and attributes of their own.
    directive("style-src", "'self'", "'unsafe-inline'"),
    // A mail body is framed as `srcdoc`, which runs under this policy too,
    // and may carry its images and fonts inline.
    directive("font-src", "'self'", "data:"),
    directive(
      "img-src",
      "'self'",
      "data:",
      "blob:",
      ...files,
      ...(proxy.origin === undefined
        ? ["http:", "https:"]
        : [proxy.origin, ...trusted_origins]),
    ),
    // `blob:` here and below is a file still waiting in the composer.
    directive("media-src", "'self'", "data:", "blob:", ...files),
    directive("connect-src", "'self'", "data:", "blob:", ...files),
    directive(
      "frame-src",
      "'self'",
      "blob:",
      ...files,
      ...usercontentHosts(config.http.usercontent_origin),
    ),
    "worker-src 'self'",
    // The `<embed>` an iPhone gets a PDF in (T-1244). `frame-src` but for the
    // user content site, which is handed no PDF. What else an address here
    // may answer with is held by its type and its own policy, as in a frame.
    directive("object-src", "'self'", "blob:", ...files),
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Every card's subdomain; the bare host serves no file. */
function usercontentHosts(origin: string | undefined): string[] {
  if (origin === undefined) return [];
  const { protocol, host } = new URL(origin);
  return [`${protocol}//*.${host}`];
}

function readShellHashes(staticDir: string | undefined): string[] {
  if (staticDir === undefined) return [];
  try {
    return inlineScriptHashes(
      readFileSync(join(staticDir, "index.html"), "utf8"),
    );
  } catch {
    return [];
  }
}

/**
 * Nothing todou serves is meant to be framed by another site (T-633): a
 * one-click page such as /cli-auth's Authorize must not sit under someone
 * else's decoy button. The one exception is a route that already set its
 * own policy — the attachment view, a sandbox the web app frames itself —
 * which keeps that policy and may be framed by todou's own pages only.
 */
export function securityHeaders(ctx: Pick<AppContext, "config" | "storage">) {
  // Hashed once: a redeploy replaces index.html and restarts the server.
  const shell = shellPolicy({
    scriptHashes: readShellHashes(ctx.config.http.static_dir),
    store: ctx.storage.browserSource(),
    config: ctx.config,
  });
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();
    const headers = c.res.headers;
    headers.set("X-Content-Type-Options", "nosniff");
    const own = headers.get("Content-Security-Policy");
    if (own !== null) {
      headers.set("Content-Security-Policy", `${own}; frame-ancestors 'self'`);
      headers.set("X-Frame-Options", "SAMEORIGIN");
      return;
    }
    const html = headers.get("Content-Type")?.startsWith("text/html") ?? false;
    headers.set(
      "Content-Security-Policy",
      html ? shell : "frame-ancestors 'none'",
    );
    // The links in a card name hosts of its author's. Firefox looks each one
    // up as a page on plain HTTP opens, and Chromium as the pointer crosses
    // it, which the owner of the name can see (T-1021).
    if (html) headers.set("X-DNS-Prefetch-Control", "off");
    headers.set("X-Frame-Options", "DENY");
  });
}
