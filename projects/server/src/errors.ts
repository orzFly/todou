type ErrorStatus =
  | 301
  | 400
  | 401
  | 403
  | 404
  | 409
  | 410
  | 413
  | 415
  | 422
  | 429
  | 502
  | 503;

export class DomainError extends Error {
  readonly status: ErrorStatus;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    status: ErrorStatus,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** A body that does not parse at all, as opposed to one failing its schema. */
export class BadRequestError extends DomainError {
  constructor(message = "bad request") {
    super(400, "bad_request", message);
  }
}

/**
 * A route about the token a request was sent with, reached by a request whose
 * identity is not a token's — a session, a forward identity, or act-as, where
 * the request is the agent's and the token is not (T-640).
 */
export class NoTokenError extends DomainError {
  constructor(message: string) {
    super(400, "no_token", message);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = "authentication required") {
    super(401, "unauthorized", message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = "insufficient permissions") {
    super(403, "forbidden", message);
  }
}

/**
 * The caller may do this, but the token they sent was not given the scope
 * for it (T-640). A code of its own: "forbidden" would send the reader to
 * check roles, when the fix is a scope on the token.
 */
export class ScopeRequiredError extends DomainError {
  constructor(scope: "auth") {
    super(
      403,
      "scope_required",
      "this token lacks the auth scope, which managing credentials needs: tokens, CLI logins, sign-ins, invite links and instance admin",
      { scope },
    );
  }
}

/**
 * A browser-borne state change that did not come from this deployment's own
 * pages (T-620). A code of its own: "forbidden" would send the reader to
 * check roles, which have nothing to do with it.
 */
export class CrossOriginRequestError extends DomainError {
  constructor() {
    super(
      403,
      "cross_origin_request",
      "cross-origin request refused: a state-changing request from a browser " +
        "must come from this deployment's own pages; scripts and tools " +
        "authenticate with a Bearer token instead",
    );
  }
}

/**
 * Linking or unlinking a sign-in from a token: a leaked PAT that could link
 * its holder's IdP identity would turn into a full browser session.
 */
export class SessionRequiredError extends DomainError {
  constructor() {
    super(
      403,
      "session_required",
      "linking or unlinking a sign-in needs a browser session; a token cannot do it",
    );
  }
}

/** Unlinking would leave the account no way to sign in. */
export class LastSignInError extends DomainError {
  constructor() {
    super(
      409,
      "last_sign_in",
      "this is the account's last sign-in on a provider this server is configured for",
    );
  }
}

/**
 * Binding a subject another account holds (T-909). Never moved over from the
 * web: one click would take that account's way in, so the admin removes it
 * there first and both steps stay visible.
 */
export class IdentityTakenError extends DomainError {
  constructor(provider: string, subject: string, holder: string) {
    super(
      409,
      "identity_taken",
      `${provider} subject "${subject}" already belongs to "${holder}"; remove it there first`,
      { holder },
    );
  }
}

/**
 * Only instance admins may create projects on this deployment (T-660). A code
 * of its own: "forbidden" would send the reader to check a project's roles,
 * when the rule is the deployment's.
 */
export class ProjectCreationRestrictedError extends DomainError {
  constructor() {
    super(
      403,
      "project_creation_restricted",
      "only instance admins can create projects",
    );
  }
}

/**
 * The account answering for this request already has as many projects as its
 * limit allows (T-660). `owner` is set when an agent asked: the count is its
 * owner's, and the message has to say whose.
 */
export class ProjectLimitReachedError extends DomainError {
  constructor(limit: number, used: number, owner?: string) {
    const projects = used === 1 ? "1 project" : `${used} projects`;
    super(
      403,
      "project_limit_reached",
      owner === undefined
        ? `project limit reached: you have ${projects} and the limit is ${limit}`
        : `project limit reached: ${owner} and their agents have ${projects} and the limit is ${limit}`,
      { limit, used },
    );
  }
}

export class NotFoundError extends DomainError {
  constructor(message = "not found") {
    super(404, "not_found", message);
  }
}

export class ConflictError extends DomainError {
  constructor(message = "conflict", details?: unknown) {
    super(409, "conflict", message, details);
  }
}

/**
 * Taking a slug a project used to hold needs an explicit `reclaim` (T-156).
 * Raised only to someone who can read that project — to anyone else the
 * slug is simply taken (T-662) — and the details still name the slug alone.
 */
export class SlugReservedError extends DomainError {
  constructor(slug: string) {
    super(
      409,
      "slug_reserved",
      `slug "${slug}" still routes to the project that used it — ` +
        "pass reclaim to take it over",
      { slug },
    );
  }
}

/**
 * An `if_match` expectation on a metadata write did not hold (T-282). The
 * details carry every failed key with the value actually stored, so the
 * caller can retry without a second GET; nothing was written.
 *
 * 409 rather than 412 because `ErrorStatus` has no 412 and "what you think is
 * there is not what is there" is a conflict either way. A code of its own
 * rather than `ConflictError`, whose code is fixed at `"conflict"`: the caller
 * has to tell a lost race — where retrying is the right move — apart from a
 * frozen card, where it is not.
 */
export class MetadataPreconditionError extends DomainError {
  constructor(
    failed: Array<{ namespace: string; key: string; current: string | null }>,
  ) {
    super(
      409,
      "metadata_precondition",
      `if_match did not hold for ${failed
        .map((f) => `${f.namespace}/${f.key}`)
        .join(", ")}`,
      { failed },
    );
  }
}

export class ValidationFailedError extends DomainError {
  constructor(message = "validation failed", details?: unknown) {
    super(422, "validation_failed", message, details);
  }
}

/** An upload whose content type is not on the route's allowlist. */
export class UnsupportedMediaTypeError extends DomainError {
  constructor(message = "unsupported media type") {
    super(415, "unsupported_media_type", message);
  }
}

export class PayloadTooLargeError extends DomainError {
  constructor(message = "request body too large") {
    super(413, "payload_too_large", message);
  }
}

/** `details.retry_after` is in seconds, matching the Retry-After header. */
export class RateLimitedError extends DomainError {
  constructor(message: string, retryAfter: number) {
    super(429, "rate_limited", message, { retry_after: retryAfter });
  }
}

export class UpstreamError extends DomainError {
  constructor(message = "upstream storage request failed", details?: unknown) {
    super(502, "upstream_storage", message, details);
  }
}

/** The store holds the object under a coding it cannot be read back from. */
export class EncodedObjectError extends UpstreamError {
  constructor(encoding: string) {
    super("storage get returned an encoded object", {
      op: "get",
      upstream: `content-encoding: ${encoding}`,
    });
  }
}

export class CliDistNotConfiguredError extends DomainError {
  constructor() {
    super(
      404,
      "cli_dist_not_configured",
      "this deployment carries no CLI artifacts",
    );
  }
}

/** Writing to a card that is in the trash (T-145) — restore it first. */
export class IssueDeletedError extends DomainError {
  constructor() {
    super(
      409,
      "issue_deleted",
      "this issue is in the trash — restore it before changing it",
    );
  }
}

/** Writing to a card while it is being copied to another project (T-231). */
export class IssueMovingError extends DomainError {
  constructor() {
    super(
      409,
      "issue_moving",
      "this issue is moving to another project — try again in a moment",
    );
  }
}

/**
 * Declaring that a card blocks itself (T-377). A code of its own rather than
 * `ValidationFailedError`'s: this is the one cycle refused at the write, so a
 * caller building a chain has to be able to tell it from a malformed body.
 */
export class BlockSelfError extends DomainError {
  constructor() {
    super(422, "block_self", "an issue cannot block itself");
  }
}

/**
 * The far end of a new block edge is in the trash or mid-move (T-377) — the
 * same `referenceable` gate a new reference passes, reported rather than
 * silently dropped because this one was asked for outright.
 */
export class IssueNotReferenceableError extends DomainError {
  constructor() {
    super(
      409,
      "issue_not_referenceable",
      "that issue is in the trash or moving to another project",
    );
  }
}

/**
 * The card moved somewhere the reader has no role, so the response admits
 * that much and no more: never the destination project, never its number.
 */
export class GoneError extends DomainError {
  constructor(body: { moved: true; title?: string }) {
    super(410, "gone", "this issue moved to a project you cannot read", body);
  }
}

/**
 * Markers, not errors: "the thing you asked for moved, work out where it
 * went". They carry only what locating it needs and deliberately do NOT
 * extend DomainError — the destination, the reader's role there and the
 * tombstone's title all take queries, and a throw site deep inside a gate
 * is the wrong place to run them. `respondRelocation` does it once, in the
 * error handler.
 */
export class IssueMovedError extends Error {
  readonly issue: { id: number; projectId: number; number: number };
  readonly forWrite: boolean;
  /**
   * The asker has a role in the project the URL named. False means a 410 is
   * off the table however the destination turns out: it would confirm to a
   * stranger of both projects that this address once held something.
   */
  readonly sourceReadable: boolean;

  constructor(
    issue: { id: number; projectId: number; number: number },
    forWrite: boolean,
    sourceReadable: boolean,
  ) {
    super("issue moved");
    this.issue = issue;
    this.forWrite = forWrite;
    this.sourceReadable = sourceReadable;
  }
}

export class CommentMovedError extends Error {
  readonly projectId: number;
  readonly commentId: number;
  /** Null only for a bare comment address with no parent card in its URL. */
  readonly issueNumber: number | null;
  /** See `IssueMovedError.sourceReadable`. */
  readonly sourceReadable: boolean;

  constructor(
    projectId: number,
    commentId: number,
    sourceReadable: boolean,
    issueNumber: number | null,
  ) {
    super("comment moved");
    this.projectId = projectId;
    this.commentId = commentId;
    this.issueNumber = issueNumber;
    this.sourceReadable = sourceReadable;
  }
}

export class AttachmentMovedError extends Error {
  readonly projectId: number;
  readonly attachmentId: number;
  /**
   * Preserved so the redirect lands on the same route the reader used;
   * `detail` is the metadata route, whose address has no suffix.
   */
  readonly variant: "download" | "view" | "raw" | "detail";
  readonly filename: string | null;
  /** See `IssueMovedError.sourceReadable`. */
  readonly sourceReadable: boolean;

  constructor(
    projectId: number,
    attachmentId: number,
    variant: "download" | "view" | "raw" | "detail",
    filename: string | null,
    sourceReadable: boolean,
  ) {
    super("attachment moved");
    this.projectId = projectId;
    this.attachmentId = attachmentId;
    this.variant = variant;
    this.filename = filename;
    this.sourceReadable = sourceReadable;
  }
}

export type RelocationMarker =
  | IssueMovedError
  | CommentMovedError
  | AttachmentMovedError;

export class DirectUploadUnavailableError extends DomainError {
  constructor() {
    super(
      409,
      "direct_upload_unavailable",
      "direct upload is not available on this storage backend",
    );
  }
}

export class DirectUploadIncompleteError extends DomainError {
  constructor(reason: "missing" | "size_mismatch" | "expired") {
    super(
      409,
      "direct_upload_incomplete",
      reason === "missing"
        ? "uploaded object not found in storage"
        : reason === "size_mismatch"
          ? "uploaded object size does not match the declared size"
          : "the upload ticket expired; request a new one",
      { reason },
    );
  }
}
