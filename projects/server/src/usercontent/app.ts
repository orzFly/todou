import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../auth/middleware.ts";
import type { AppContext } from "../bootstrap.ts";
import { NotFoundError } from "../errors.ts";
import { streamBlob } from "../http/blob-stream.ts";
import { contentDisposition } from "../http/content-disposition.ts";
import { usercontentType } from "../http/content-type.ts";
import {
  type FrameSite,
  frameHeaders,
  framePolicy,
} from "../http/external-content.ts";
import { withHtmlCharset } from "../http/html-charset.ts";
import { compressMiddleware } from "../middleware/compress.ts";
import { encodeNameSegment } from "../services/attachment-names.ts";
import {
  type CardAttachmentAddress,
  openCardAttachment,
} from "../services/attachments.ts";
import { usercontentHostOf } from "./host.ts";
import { parseLabel } from "./label.ts";
import {
  redeemTicket,
  SESSION_TTL_MS,
  sessionUser,
  type UsercontentCard,
} from "./sessions.ts";

/**
 * The user content site (T-873, design 4.5–4.8): each card's files on a
 * subdomain of their own, where a page may run scripts on its own origin,
 * keep cookies and storage, and load the files beside it — and nothing else.
 *
 * Nothing of todou's API, pages or static files answers here; `createApp`
 * hands every request for these hosts to this app before anything else runs.
 */

const COOKIE = "todou-uc";
const AUTH_PATH = "/td-cgi/auth";

/** A project segment as the API spells one (`ProjectRef`); an id is digits. */
const PROJECT_SEGMENT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ID_SEGMENT = /^[1-9]\d{0,8}$/;

/** What an address on a card's subdomain asks for. */
type Address =
  | { kind: "page" }
  | { kind: "auth" }
  | { kind: "file"; file: CardAttachmentAddress };

function addressOf(pathname: string): Address | null {
  if (pathname === "/") return { kind: "page" };
  if (pathname === AUTH_PATH) return { kind: "auth" };
  let segments: string[];
  try {
    segments = pathname.slice(1).split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments.length === 1) {
    const name = segments[0] as string;
    return name === "" ? null : { kind: "file", file: { kind: "name", name } };
  }
  // `/projects/<p>/attachments/<id>` and the same under `/api`, each with an
  // optional `/view` or `/download` and then a name, which is cosmetic as it
  // is on todou.
  const rest = segments[0] === "api" ? segments.slice(1) : segments;
  const [projects, projectRef, attachments, id, variant, name, ...extra] = rest;
  const shaped =
    projects === "projects" &&
    attachments === "attachments" &&
    PROJECT_SEGMENT.test(projectRef ?? "") &&
    ID_SEGMENT.test(id ?? "") &&
    (variant === undefined || variant === "view" || variant === "download") &&
    (name === undefined || variant !== undefined) &&
    extra.length === 0;
  if (!shaped) return null;
  return {
    kind: "file",
    file: { kind: "id", projectRef: projectRef as string, id: Number(id) },
  };
}

/** Where a top-level visit to a file's address goes instead (design 4.7). */
function shellAddress(
  publicOrigin: string,
  card: UsercontentCard,
  file: CardAttachmentAddress,
): string {
  if (file.kind === "id") {
    return `${publicOrigin}/projects/${file.projectRef}/attachments/${file.id}`;
  }
  return `${publicOrigin}/projects/${card.projectId}/issues/${card.number}/attachments/${encodeNameSegment(file.name)}`;
}

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function page(body: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>todou</title>",
    "<style>:root{color-scheme:light dark;font:14px/1.5 system-ui,sans-serif}body{margin:16px}</style>",
    body,
    "</html>",
  ].join("\n");
}

/**
 * Goes on to `path` as a page of this host. A redirect would arrive as the
 * request of the site that started it. The `#` comes along, as it does there.
 */
function goOn(path: string): string {
  const to = JSON.stringify(path).replaceAll("<", "\\u003c");
  return `<!doctype html>\n<title>todou</title>\n<script>location.replace(${to} + location.hash)</script>\n`;
}

/** Shown in place of a framed document that cannot be had. */
function frameFailureText(status: number): string | null {
  if (status === 401) return "Couldn't open this file.";
  // The shell page's `MissingFile` title, word for word. The full stop is
  // not a drift: that title ends with nothing, this one-line page is a
  // sentence and ends with one.
  if (status === 404) {
    return "This file does not exist, or you do not have access to it.";
  }
  return null;
}

export function usercontentApp(ctx: AppContext) {
  const config = ctx.config;
  const publicOrigin = config.http.public_origin;
  if (publicOrigin === undefined) {
    // loadConfig refuses this already; the app cannot exist without it.
    throw new Error("http.usercontent_origin requires http.public_origin");
  }
  const site: FrameSite = { kind: "usercontent", parent: publicOrigin };
  const trusted = config.external_content.trusted_origins;
  const fenced = frameHeaders({ site, external: false, trusted });
  const opened = frameHeaders({ site, external: true, trusted });
  // The pages this app writes itself carry no script and load nothing.
  const pagePolicy = `${framePolicy(site)}; default-src 'none'; style-src 'unsafe-inline'`;
  // All but the one that goes on to a file by itself (`goOn`).
  const goOnPolicy = `${framePolicy(site)}; default-src 'none'; script-src 'unsafe-inline'`;

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("appCtx", ctx);
    await next();
  });
  app.use(
    "*",
    createMiddleware<AppEnv>(async (c, next) => {
      await next();
      const headers = c.res.headers;
      // Every answer that did not say otherwise is fenced, the scripts a page
      // loads included: a worker runs under the policy of its own response.
      if (!headers.has("content-security-policy")) {
        for (const [name, value] of Object.entries(fenced)) {
          headers.set(name, value);
        }
      }
      // The same answer as todou's own attachments: no other site loads a
      // card's files, and only by what they declare.
      headers.set("cross-origin-resource-policy", "same-origin");
      headers.set("x-content-type-options", "nosniff");
      // One address answers a frame, a script and a tab differently, and
      // by a cookie besides: nothing here may be replayed from a cache.
      headers.set("cache-control", "no-store");
    }),
  );
  if (config.http.compression) app.use("*", compressMiddleware());

  /** A one-line page for a framed document, a bare status for the rest. */
  const failure = (c: Context<AppEnv>, status: 401 | 403 | 404 | 405) => {
    const dest = c.req.header("sec-fetch-dest");
    const text = frameFailureText(status);
    if (text !== null && (dest === "iframe" || dest === "frame")) {
      c.header("content-security-policy", pagePolicy);
      return c.html(page(`<p>${escapeHtml(text)}</p>`), status);
    }
    return c.body(null, status);
  };

  app.onError((err, c) => {
    if (err instanceof NotFoundError) return failure(c, 404);
    console.error("usercontent: unhandled error", err);
    return c.body(null, 500);
  });

  app.all("*", async (c) => {
    const label = usercontentHostOf(c, config);
    const card =
      label === null || label === "invalid"
        ? null
        : await parseLabel(ctx, label);
    if (card === null) return c.body(null, 404);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("allow", "GET, HEAD");
      return c.body(null, 405);
    }

    const address = addressOf(new URL(c.req.url).pathname);
    if (address?.kind === "page") {
      // Anyone may read this much: the label's signature already says the
      // address was made by todou, and the card is not looked up.
      const cardUrl = `${publicOrigin}/projects/${card.projectId}/issues/${card.number}`;
      c.header("content-security-policy", pagePolicy);
      return c.html(
        page(
          [
            `<p>This address serves the files attached to a card on ${escapeHtml(new URL(publicOrigin).hostname)}.</p>`,
            `<p><a href="${escapeHtml(cardUrl)}">Open the card</a></p>`,
          ].join("\n"),
        ),
      );
    }

    const site = c.req.header("sec-fetch-site");
    const dest = c.req.header("sec-fetch-dest");
    // Only another card — or todou itself, misconfigured onto the same
    // site — is same-site. Refused whatever cookie it carries.
    if (site === "same-site") return failure(c, 403);
    // A service worker could answer for every file of the card, and go on
    // answering after one is deleted, for as long as the browser keeps it.
    if (dest === "serviceworker") return failure(c, 403);
    if (address === null) return failure(c, 404);

    // A tab never shows a file here: one at the top level could pass for
    // any site. It goes to todou's shell page, under todou's own bar, and
    // todou does the finding and the checking — the cookie is partitioned
    // under todou and is not sent here anyway.
    if (dest === undefined || dest === "document") {
      if (address.kind !== "file") return failure(c, 404);
      return c.redirect(shellAddress(publicOrigin, card, address.file), 302);
    }
    const framed = dest === "iframe" || dest === "frame";
    // Nobody but the card's own pages loads its files as subresources. And on
    // the host whose files have their network on, nobody else frames one
    // either (T-1086): todou's page gets in by a ticket, and the answer to
    // one goes on from here.
    if (site !== "same-origin" && address.kind !== "auth") {
      if (!framed || card.external) return failure(c, 403);
    }

    const previous = getCookie(c, COOKIE, "host") ?? null;
    if (address.kind === "auth") {
      if (!framed) return failure(c, 403);
      const redeemed = await redeemTicket(
        ctx,
        c.req.query("ticket") ?? "",
        card,
        previous,
      );
      if (redeemed === null) return failure(c, 401);
      setCookie(c, COOKIE, redeemed.token, {
        prefix: "host",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "None",
        partitioned: true,
        maxAge: SESSION_TTL_MS / 1000,
      });
      if (!card.external) return c.redirect(redeemed.landingPath, 302);
      c.header("content-security-policy", goOnPolicy);
      return c.html(goOn(redeemed.landingPath));
    }

    const user =
      previous === null ? null : await sessionUser(ctx, previous, card);
    if (user === null) return failure(c, 401);
    const row = await openCardAttachment(ctx, user, card, address.file);
    // Every spelling answers alike, `/download` included: a page that wants
    // a file saved says so with `<a download>`.
    return streamBlob(c, row, {
      "content-type": await withHtmlCharset(
        ctx,
        row,
        usercontentType(row.contentType, row.filename),
      ),
      "content-disposition": contentDisposition("inline", row.filename),
      ...(card.external ? opened : fenced),
    });
  });

  return app;
}
