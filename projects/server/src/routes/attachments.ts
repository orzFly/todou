import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  Attachment,
  AttachmentDetail,
  AttachmentReference,
  DeletedAttachment,
  DirectUploadRequest,
  DirectUploadTicket,
  minRoleOf,
  ProjectRef,
} from "@todou/shared";
import type { Context } from "hono";
import type { AppEnv } from "../auth/middleware.ts";
import { ValidationFailedError } from "../errors.ts";
import { streamCredentialOf } from "../events/stream-credential.ts";
import { streamBlob } from "../http/blob-stream.ts";
import { contentDisposition } from "../http/content-disposition.ts";
import {
  isFrameOnly,
  isMediaType,
  servedContentType,
} from "../http/content-type.ts";
import { frameHeaders, ownAddresses } from "../http/external-content.ts";
import { requestProto } from "../http/proxy.ts";
import {
  askedByFramedPage,
  frameReloadResponse,
  reloadFromAround,
} from "../middleware/frame-reload.ts";
import { encodeNameSegment } from "../services/attachment-names.ts";
import {
  completeDirectUpload,
  deleteAttachment,
  getAttachmentDetail,
  listAttachmentReferences,
  listDeletedAttachments,
  listIssueAttachments,
  openAttachment,
  requestDirectUpload,
  uploadAttachment,
} from "../services/attachments.ts";
import type { DirectUrl } from "../storage/types.ts";
import { labelFor } from "../usercontent/label.ts";
import { mintTicket } from "../usercontent/sessions.ts";
import { movedResponses } from "./moved-responses.ts";

type AttachmentRow = Awaited<ReturnType<typeof openAttachment>>["row"];

/**
 * How long a browser keeps a file the fs backend streams (T-933), with no
 * setting of its own: the default `presign_align_seconds`, so an fs
 * deployment keeps images as long as an s3 one does out of the box.
 */
const FS_CACHE_SECONDS = 28_800;

/**
 * Shared by the six blob routes. The 404 is declared because it is a
 * deliberate answer rather than the ambient one: on an address whose file
 * has moved, a reader who can read neither project gets it instead of the
 * 410, which would confirm the address existed. The 206 and 416 answer a
 * `Range` request on whichever of them streams the file itself (T-806), and
 * the 304 a conditional one (T-933).
 */
const blobResponses = {
  206: {
    description:
      "The requested byte range. One range only: several ranges, or an " +
      "If-Range other than the current ETag, get the whole file as 200",
  },
  304: {
    description:
      "If-None-Match named the current ETag: the copy the client keeps is " +
      "still the file",
  },
  416: {
    description:
      "The range starts past the end of the file; Content-Range carries " +
      "the size",
  },
  301: { description: "The card moved; the attachment lives elsewhere now" },
  410: { description: "Moved to a project the reader cannot see" },
  404: { description: "No such address, or neither project is readable" },
};

const uploadRoute = createRoute({
  method: "post",
  path: "/{slug}/attachments",
  summary: `Upload a file to an issue (${minRoleOf("attachment.upload")}, multipart)`,
  request: {
    params: z.object({ slug: ProjectRef }),
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({
            file: z
              .custom<File>((v: unknown) => v instanceof File, "file required")
              .openapi({ type: "string", format: "binary" }),
            issue_number: z.coerce
              .number()
              .int()
              .positive()
              .optional()
              .openapi({
                description:
                  "Required unless `draft` is `true`. A draft sent without " +
                  "it is claimed only by the first issue its uploader " +
                  "creates whose body links it; a comment or an edit that " +
                  "links it leaves it a draft.",
              }),
            // A form field is a string; `z.coerce.boolean` would read
            // "false" as true.
            draft: z
              .enum(["true", "false"])
              .optional()
              .openapi({
                description:
                  "`true` holds the file back as a draft (T-568): it stays " +
                  "out of the list and the timeline, and only its uploader " +
                  "can download it, until an issue body or comment the " +
                  "uploader writes links it (without `issue_number`, only " +
                  "a new issue's body). Unlinked drafts are deleted " +
                  "after a day. Editors that upload before the text is sent " +
                  "use this; a plain upload is attached at once.",
              }),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description:
        "Uploaded. `filename` is authoritative and may differ from the name " +
        "sent: filenames are unique within an issue, so a name already taken " +
        "there comes back with the new attachment's id appended " +
        "(`foo.png` → `foo-813.png`). Build markdown from the returned " +
        "`filename` and `url`, never from the local name. 409 `conflict` " +
        "means a concurrent upload kept claiming the same name; retry.",
      content: { "application/json": { schema: Attachment } },
    },
  },
});

const listRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments",
  summary: "List an issue's attachments (member)",
  request: {
    params: z.object({ slug: ProjectRef }),
    query: z.object({ issue_number: z.coerce.number().int().positive() }),
  },
  responses: {
    200: {
      description: "Attachments",
      content: { "application/json": { schema: z.array(Attachment) } },
    },
    ...movedResponses,
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/{slug}/attachments/{id}",
  summary: `Delete an attachment (its uploader at ${minRoleOf("attachment.delete")}, anyone's at ${minRoleOf("attachment.delete_any")})`,
  description:
    "Not reversible: the stored file is deleted with the row. Links to it in " +
    "issue bodies and comments stay as they were and stop resolving; " +
    "`GET …/references` lists them beforehand. Records `attachment_deleted` " +
    "on the card. 409 while the card is being moved to another project.",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
    }),
  },
  responses: { 204: { description: "Deleted" } },
});

const referencesRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/references",
  summary: `List the issue bodies and comments that link an attachment (${minRoleOf("attachment.delete")})`,
  description:
    "This project's text only, and none on cards in the trash. `comment_id` " +
    "null means the issue body.",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
    }),
  },
  responses: {
    200: {
      description: "References, by issue number",
      content: {
        "application/json": { schema: z.array(AttachmentReference) },
      },
    },
  },
});

const deletedListRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/deleted",
  summary: "List the files deleted from an issue (member)",
  request: {
    params: z.object({ slug: ProjectRef }),
    query: z.object({ issue_number: z.coerce.number().int().positive() }),
  },
  responses: {
    200: {
      description: "Deleted files, oldest first",
      content: {
        "application/json": { schema: z.array(DeletedAttachment) },
      },
    },
    ...movedResponses,
  },
});

const detailRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}",
  summary: "Read one attachment and the issue it is on (member)",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
    }),
  },
  responses: {
    200: {
      description:
        "The attachment. `issue_number` is null for a draft that no issue " +
        "has claimed yet.",
      content: { "application/json": { schema: AttachmentDetail } },
    },
    301: blobResponses[301],
    410: blobResponses[410],
    404: blobResponses[404],
  },
});

const directUploadRoute = createRoute({
  method: "post",
  path: "/{slug}/attachments/direct-uploads",
  summary: `Request a presigned direct upload (${minRoleOf("attachment.upload")}, s3 backend only)`,
  request: {
    params: z.object({ slug: ProjectRef }),
    body: {
      content: { "application/json": { schema: DirectUploadRequest } },
    },
  },
  responses: {
    201: {
      description: "Upload ticket",
      content: { "application/json": { schema: DirectUploadTicket } },
    },
  },
});

const directUploadCompleteRoute = createRoute({
  method: "post",
  path: "/{slug}/attachments/direct-uploads/{upload_id}/complete",
  summary: `Register a finished direct upload (${minRoleOf("attachment.upload")}, s3 backend only)`,
  request: {
    params: z.object({
      slug: ProjectRef,
      upload_id: z.coerce.number().int().positive(),
    }),
  },
  responses: {
    201: {
      description:
        "Registered. The ticket's `filename` was a declaration; the stored " +
        "name is settled here and returned, under the same uniqueness rule " +
        "as the multipart upload.",
      content: { "application/json": { schema: Attachment } },
    },
  },
});

const downloadRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/download",
  summary: "Download an attachment (member)",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
    }),
  },
  responses: {
    200: { description: "File stream" },
    302: { description: "Redirect to a presigned URL (s3 backend)" },
    ...blobResponses,
  },
});

// The trailing name is cosmetic — a readable URL and a sensible save-as
// default for clients that ignore content-disposition. Lookup is by id.
const downloadNamedRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/download/{name}",
  summary: "Download an attachment; the name segment is ignored (member)",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
      name: z.string(),
    }),
  },
  responses: {
    200: { description: "File stream" },
    302: { description: "Redirect to a presigned URL (s3 backend)" },
    ...blobResponses,
  },
});

/** T-652 and T-873; the rules themselves are in `viewAttachment` below. */
const viewShellRedirect = {
  description:
    "An HTML, XML or SVG file requested neither by a frame nor by a " +
    "script: `Location` is the web page `/projects/{slug}/attachments/{id}`, " +
    "which shows it in a sandboxed frame under todou's own bar. Where the " +
    "deployment has a user content site (`usercontent_origin` in " +
    "`/api/version`), a frame asking for such a file on a card is sent " +
    "there instead: `Location` is the card's own subdomain on that site, " +
    "with a one-time ticket. Responses for these types carry " +
    "`Cache-Control: no-store` and `Vary: Sec-Fetch-Dest`. On the s3 " +
    "backend any other type is redirected to a presigned URL that serves " +
    "it inline.",
};

// Any other spelling is ignored rather than refused: an address that asks for
// something this route does not do still names the file.
const viewQuery = z.object({
  external: z
    .string()
    .optional()
    .openapi({
      description:
        "`1` serves an HTML, XML or SVG file without the headers that keep " +
        "it off the network. Taken only from a page of todou's own " +
        "(`Sec-Fetch-Site: same-origin`). A framed page that asks for it " +
        "itself gets the page described under 401 instead; from anywhere " +
        "else, and with any other value, it is ignored. Other types never " +
        "read it.",
    }),
});

const viewRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/view",
  summary:
    "Render an attachment inline; HTML, XML and SVG only inside a frame " +
    "(member)",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
    }),
    query: viewQuery,
  },
  responses: {
    200: { description: "Inline file stream" },
    302: viewShellRedirect,
    ...blobResponses,
    401: frameReloadResponse,
  },
});

const viewNamedRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/view/{name}",
  summary:
    "Render an attachment inline; HTML, XML and SVG only inside a frame; " +
    "the name segment is ignored (member)",
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
      name: z.string(),
    }),
    query: viewQuery,
  },
  responses: {
    200: { description: "Inline file stream" },
    302: viewShellRedirect,
    ...blobResponses,
    401: frameReloadResponse,
  },
});

const rawDescription =
  "Streamed by the server with the same headers as a streamed download. On " +
  "the s3 backend with `browser_cors` on, a 302 to a presigned URL that " +
  "carries no content-disposition: a URL no image, download or tab asks " +
  "for, so a browser never answers this read from a copy it keeps without " +
  "CORS headers.";

const rawResponses = {
  200: { description: "File stream" },
  302: {
    description:
      "Redirect to a presigned URL (s3 backend with `browser_cors` on)",
  },
  ...blobResponses,
};

const rawRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/raw",
  summary: "Read an attachment's bytes, for a page's script (member)",
  description: rawDescription,
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
    }),
  },
  responses: rawResponses,
});

const rawNamedRoute = createRoute({
  method: "get",
  path: "/{slug}/attachments/{id}/raw/{name}",
  summary:
    "Read an attachment's bytes, for a page's script; the name segment is " +
    "ignored (member)",
  description: rawDescription,
  request: {
    params: z.object({
      slug: ProjectRef,
      id: z.coerce.number().int().positive(),
      name: z.string(),
    }),
  },
  responses: rawResponses,
});

/**
 * Whether a frame-only attachment's bytes may answer this request (T-652):
 * only a frame, which todou's own pages alone may hold (`frame-ancestors
 * 'self'`), or a script's fetch, which renders nothing — the bulk download
 * reads `/view` that way. `Sec-Fetch-Dest` is set by the browser and no page
 * can forge it, and a link — all an attacker can send — always opens a
 * `document`.
 *
 * Browsers send it to trustworthy origins only, so over HTTPS its absence
 * means an old browser or not a browser at all, and the shell page is the
 * safe answer. Over plain HTTP no browser sends it and a frame cannot be told
 * from a tab; that deployment's network can already rewrite every page.
 */
function framedOrFetched(c: Context<AppEnv>): boolean {
  const dest = c.req.header("sec-fetch-dest");
  if (dest === undefined) {
    return requestProto(c, c.get("appCtx").config) !== "https";
  }
  return dest === "iframe" || dest === "frame" || dest === "empty";
}

/**
 * Whether todou's own page made this request (T-1021), as `external=1` needs:
 * the reader says so there, and a framed page may not say it for them by
 * navigating itself to the address. A sandboxed page's requests are
 * `cross-site` whatever they ask for, and no page can forge the header.
 *
 * Browsers send it to trustworthy origins only. Over plain HTTP the login
 * cookie decides instead: `SameSite` keeps it off a sandboxed page's
 * requests, so one never gets as far as here. A forward login has no cookie
 * to withhold, and there the parameter does nothing.
 */
function askedByTodou(c: Context<AppEnv>): boolean {
  const site = c.req.header("sec-fetch-site");
  if (site !== undefined) return site === "same-origin";
  const { config } = c.get("appCtx");
  return requestProto(c, config) !== "https" && config.auth.mode !== "forward";
}

export function attachmentRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(uploadRoute, async (c) => {
    const { slug } = c.req.valid("param");
    const form = c.req.valid("form");
    if (!(form.file instanceof File)) {
      throw new ValidationFailedError("file part is required");
    }
    const attachment = await uploadAttachment(
      c.get("appCtx"),
      c.get("user"),
      slug,
      form.issue_number ?? null,
      form.file,
      c.get("agentContext"),
      form.draft === "true",
    );
    return c.json(attachment, 201);
  });

  app.openapi(deletedListRoute, async (c) => {
    const { slug } = c.req.valid("param");
    const { issue_number } = c.req.valid("query");
    const list = await listDeletedAttachments(
      c.get("appCtx"),
      c.get("user"),
      slug,
      issue_number,
    );
    return c.json(list, 200);
  });

  // After `deleted`, which would otherwise be read as an id and fail it.
  app.openapi(detailRoute, async (c) => {
    const { slug, id } = c.req.valid("param");
    const detail = await getAttachmentDetail(
      c.get("appCtx"),
      c.get("user"),
      slug,
      id,
    );
    return c.json(detail, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    const { slug, id } = c.req.valid("param");
    await deleteAttachment(
      c.get("appCtx"),
      c.get("user"),
      slug,
      id,
      c.get("agentContext"),
    );
    return c.body(null, 204);
  });

  app.openapi(referencesRoute, async (c) => {
    const { slug, id } = c.req.valid("param");
    const list = await listAttachmentReferences(
      c.get("appCtx"),
      c.get("user"),
      slug,
      id,
    );
    return c.json(list, 200);
  });

  app.openapi(listRoute, async (c) => {
    const { slug } = c.req.valid("param");
    const { issue_number } = c.req.valid("query");
    const list = await listIssueAttachments(
      c.get("appCtx"),
      c.get("user"),
      slug,
      issue_number,
    );
    return c.json(list, 200);
  });

  app.openapi(directUploadRoute, async (c) => {
    const { slug } = c.req.valid("param");
    const ticket = await requestDirectUpload(
      c.get("appCtx"),
      c.get("user"),
      slug,
      c.req.valid("json"),
    );
    return c.json(ticket, 201);
  });

  app.openapi(directUploadCompleteRoute, async (c) => {
    const { slug, upload_id } = c.req.valid("param");
    const attachment = await completeDirectUpload(
      c.get("appCtx"),
      c.get("user"),
      slug,
      upload_id,
      c.get("agentContext"),
    );
    return c.json(attachment, 201);
  });

  const streamAttachment = async (
    c: Context<AppEnv>,
    row: AttachmentRow,
    disposition: "attachment" | "inline",
    { cacheable, external }: { cacheable: boolean; external?: boolean },
  ) => {
    const { config } = c.get("appCtx");
    const { storage, external_content } = config;
    // On s3 only /raw and a frame's HTML, XML or SVG are streamed; the first
    // is kept exactly as long as that deployment's redirects, and like them
    // not at all at 0.
    const maxAge =
      storage.backend === "s3"
        ? storage.s3.presign_align_seconds
        : FS_CACHE_SECONDS;
    const served = servedContentType(
      row.contentType,
      disposition === "inline" ? "view" : "download",
    );
    return streamBlob(
      c,
      row,
      {
        "content-type": served,
        "content-disposition": contentDisposition(disposition, row.filename),
        // Attachments are user-supplied and share the API's origin. A
        // cross-site subresource load carries no session cookie (SameSite=Lax)
        // and so already ends in a 401; CORP turns "you get nothing useful"
        // into "the load never happens", which is worth having the day an
        // unauthenticated path exists.
        "cross-origin-resource-policy": "same-origin",
        // On both branches, not just the view: a `script` or `style`
        // destination ignores content-disposition, so the download route needs
        // the type binding as much as the view route does.
        "x-content-type-options": "nosniff",
        // The CSP sandbox (no allow-same-origin) gives the document an opaque
        // origin even when this URL is opened as a top-level tab, so its
        // scripts can run but cannot use the viewer's cookies against the API.
        // The web client's <iframe sandbox> is the first fence; this one holds
        // when the URL is visited directly. Only the view branch needs it —
        // nothing renders from a download.
        //
        // Audio and video get a policy of their own (T-937): under the
        // sandbox, Chromium's player for a tab never loads. A tab plays them
        // in the browser's own media document, which runs nothing of the
        // file's; the policy lets the document load its own media and nothing
        // else, so it still holds should some browser ever build a page out
        // of these bytes instead.
        ...(disposition !== "inline"
          ? {}
          : isFrameOnly(served)
            ? frameHeaders({
                site: {
                  kind: "todou",
                  // As asked, by a former slug or an id too. The name after
                  // it is cosmetic, so all of these are the one file.
                  own: ownAddresses(
                    c,
                    config,
                    `/api/projects/${c.req.param("slug")}/attachments/${c.req.param("id")}/view*`,
                  ),
                },
                external: external ?? false,
                trusted: external_content.trusted_origins,
              })
            : {
                "content-security-policy": isMediaType(served)
                  ? "default-src 'none'; media-src 'self'"
                  : "sandbox allow-scripts",
              }),
      },
      cacheable ? { maxAge } : undefined,
    );
  };

  // Where the backend offers presigned URLs, a download and a view (T-934)
  // go to the store; filename and type semantics travel as response-*
  // presign parameters. HTML, XML and SVG views never do: they need the CSP
  // sandbox, a response header no redirect can carry. `/raw` is a script's
  // read, which following a redirect to the store would make depend on the
  // bucket's CORS policy, so it goes there only when the operator says that
  // policy is in place.
  const redirectToStore = (c: Context<AppEnv>, direct: DirectUrl) => {
    // Carried on the 302 like every other blob response, though the store's
    // own response is what the browser finally uses, and the store replays
    // only a fixed set of response-* overrides that does not include this
    // header. The part that cannot be closed in code is the operational
    // requirement in docs/deploy.md.
    c.header("cross-origin-resource-policy", "same-origin");
    if (direct.cacheableUntil === null) {
      // A fresh target per request; a cached 302 would outlive it.
      c.header("cache-control", "no-store");
    } else {
      // private: the answer follows this session's permission check.
      const left = Math.floor(
        (direct.cacheableUntil.getTime() - Date.now()) / 1000,
      );
      c.header("cache-control", `private, max-age=${Math.max(0, left)}`);
    }
    return c.redirect(direct.url, 302);
  };

  const downloadAttachment = async (
    c: Context<AppEnv>,
    slug: string,
    id: number,
    name: string | null = null,
  ) => {
    const ctx = c.get("appCtx");
    const { row } = await openAttachment(ctx, c.get("user"), slug, id, {
      variant: "download",
      filename: name,
    });
    const direct = await ctx.storage.urlFor(row.storageKey, {
      filename: row.filename,
      contentType: servedContentType(row.contentType, "download"),
    });
    if (direct !== null) return redirectToStore(c, direct);
    return streamAttachment(c, row, "attachment", { cacheable: true });
  };

  const rawAttachment = async (
    c: Context<AppEnv>,
    slug: string,
    id: number,
    name: string | null = null,
  ) => {
    const ctx = c.get("appCtx");
    const { row } = await openAttachment(ctx, c.get("user"), slug, id, {
      variant: "raw",
      filename: name,
    });
    if (ctx.config.storage.s3.browser_cors) {
      // No filename, so no disposition: a URL of its own, which no <img>,
      // download or tab ever fetches. A store that sends `Vary: Origin` only
      // to requests carrying Origin would otherwise have the copy such a
      // fetch left in the browser's cache, CORS headers missing, handed to
      // this read.
      const direct = await ctx.storage.urlFor(row.storageKey, {
        contentType: servedContentType(row.contentType, "download"),
      });
      if (direct !== null) return redirectToStore(c, direct);
    }
    return streamAttachment(c, row, "attachment", { cacheable: true });
  };

  const viewAttachment = async (
    c: Context<AppEnv>,
    slug: string,
    id: number,
    {
      name = null,
      external: asked,
    }: { name?: string | null; external: boolean },
  ) => {
    const ctx = c.get("appCtx");
    // Permissions, drafts, deleted cards and moves answer first, so nobody
    // learns from a redirect that a file they cannot read exists.
    const {
      row,
      slug: current,
      issueNumber,
    } = await openAttachment(ctx, c.get("user"), slug, id, {
      variant: "view",
      filename: name,
    });
    const served = servedContentType(row.contentType, "view");
    if (!isFrameOnly(served)) {
      const direct = await ctx.storage.urlFor(row.storageKey, {
        filename: row.filename,
        contentType: served,
        disposition: "inline",
      });
      if (direct !== null) return redirectToStore(c, direct);
      return streamAttachment(c, row, "inline", { cacheable: true });
    }
    // One URL now answers two ways by a request header. Without these, the
    // bytes a frame loaded — or a prefetch did — could be replayed from the
    // cache to a later top-level visit, skipping the check below entirely.
    c.header("cache-control", "no-store");
    c.header("vary", "Sec-Fetch-Dest, Sec-Fetch-Site", { append: true });
    const external = asked && askedByTodou(c);
    if (!framedOrFetched(c)) {
      return c.redirect(`/projects/${current}/attachments/${row.id}`, 302);
    }
    // A frame is handed on to the card's own origin on the user content site
    // (T-873), where the file runs with scripts, storage and the files beside
    // it. A draft has no card's origin to run on, and stays here, opaque.
    const usercontent = ctx.config.http.usercontent_origin;
    const dest = c.req.header("sec-fetch-dest");
    if (
      usercontent !== undefined &&
      (dest === "iframe" || dest === "frame") &&
      issueNumber !== null &&
      !row.draft
    ) {
      const card = { projectId: row.projectId, number: issueNumber };
      const ticket = await mintTicket(ctx, streamCredentialOf(c), {
        ...card,
        userId: c.get("user").id,
        landingPath: `/${encodeNameSegment(row.filename)}`,
      });
      const label = await labelFor(ctx, { ...card, slug: current, external });
      const site = new URL(usercontent);
      return c.redirect(
        `${site.protocol}//${label}.${site.host}/td-cgi/auth?ticket=${ticket}`,
        302,
      );
    }
    // A page whose network is on and that reloads itself: signed in without a
    // cookie, it gets this far, and would come back with its network off.
    if (asked && !external && askedByFramedPage(c)) {
      return reloadFromAround(c, 200);
    }
    // `no-store` above, so no ETag either: there is no kept copy to validate.
    return streamAttachment(c, row, "inline", { cacheable: false, external });
  };

  app.openapi(downloadRoute, (c) => {
    const { slug, id } = c.req.valid("param");
    return downloadAttachment(c, slug, id);
  });

  app.openapi(downloadNamedRoute, (c) => {
    const { slug, id, name } = c.req.valid("param");
    return downloadAttachment(c, slug, id, name);
  });

  app.openapi(viewRoute, (c) => {
    const { slug, id } = c.req.valid("param");
    const { external } = c.req.valid("query");
    return viewAttachment(c, slug, id, { external: external === "1" });
  });

  app.openapi(viewNamedRoute, (c) => {
    const { slug, id, name } = c.req.valid("param");
    const { external } = c.req.valid("query");
    return viewAttachment(c, slug, id, { name, external: external === "1" });
  });

  app.openapi(rawRoute, (c) => {
    const { slug, id } = c.req.valid("param");
    return rawAttachment(c, slug, id);
  });

  app.openapi(rawNamedRoute, (c) => {
    const { slug, id, name } = c.req.valid("param");
    return rawAttachment(c, slug, id, name);
  });

  return app;
}
