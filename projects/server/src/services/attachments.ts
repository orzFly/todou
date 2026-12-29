import { randomUUID } from "node:crypto";
import {
  type AgentContext,
  type Attachment,
  type AttachmentAlias,
  type AttachmentDetail,
  type AttachmentReference,
  type ChangeEvent,
  can,
  cardScoped,
  type DeletedAttachment,
  type DirectUploadRequest,
  type DirectUploadTicket,
  formatRef,
  type MemberRole,
  minRoleOf,
} from "@todou/shared";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  sql,
} from "drizzle-orm";
import type { UserRow } from "../auth/pat.ts";
import { uniqueViolation } from "../auth/provision.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  attachments,
  comments,
  issueEvents,
  issues,
  pendingUploads,
} from "../db/project-schema.ts";
import { draftAttachmentMarks, projects } from "../db/system-schema.ts";
import {
  AttachmentMovedError,
  ConflictError,
  DirectUploadIncompleteError,
  DirectUploadUnavailableError,
  DomainError,
  ForbiddenError,
  IssueMovedError,
  NotFoundError,
  ValidationFailedError,
} from "../errors.ts";
import { S3Storage } from "../storage/s3.ts";
import {
  type ProjectRow,
  projectForRead,
  requireCapability,
  routeInfoOf,
} from "./access.ts";
import { linkedAttachmentIds } from "./attachment-links.ts";
import {
  encodeNameSegment,
  nameKey,
  resolveCollision,
  sanitizeFilename,
  takenNames,
} from "./attachment-names.ts";
import { relabelSegment } from "./attachment-relabel.ts";
import { visibleProjects } from "./cross-references.ts";
import {
  type Dimensions,
  HEAD_BYTES,
  mayBeImage,
  measureImage,
  measureStored,
} from "./image-dimensions.ts";
import { insertEvents } from "./insights-store/write.ts";
import { formerSlugsOf } from "./projects.ts";
import { currentRefPrefix } from "./references.ts";
import { aliasAddressesOf, aliasOf } from "./relocation.ts";
import {
  assertIssueReadable,
  assertIssueWritable,
  gateColumns,
  mayFollowAlias,
  type TrashFields,
} from "./trash.ts";
import { getProjectUserRefs } from "./users.ts";

type AttachmentRow = typeof attachments.$inferSelect;

async function toAttachment(
  ctx: AppContext,
  slug: string,
  row: AttachmentRow,
): Promise<Attachment> {
  const refs = await getProjectUserRefs(ctx.router.system(), [
    { projectId: row.projectId, userId: row.uploaderId },
  ]);
  return {
    id: row.id,
    filename: row.filename,
    content_type: row.contentType,
    size: row.size,
    url: `/api/projects/${slug}/attachments/${row.id}/download/${encodeNameSegment(row.filename)}`,
    uploader: refs(row.projectId, row.uploaderId),
    created_at: row.createdAt.toISOString(),
    // Only the list endpoint pays for the address book; an upload's response
    // describes a file that has not been anywhere else yet.
    aliases: [],
    ...(row.width !== null && row.height !== null
      ? { dimensions: { width: row.width, height: row.height } }
      : {}),
  };
}

/**
 * `issueNumber` null uploads a draft before its card exists: the new-issue
 * page sends its files first, and `createIssue` attaches them to the card
 * whose body links them.
 */
export async function uploadAttachment(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  issueNumber: number | null,
  file: File,
  agentContext: AgentContext | null = null,
  draft = false,
): Promise<Attachment> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "attachment.upload",
  );
  assertCardOrDraft(issueNumber, draft);
  const db = await ctx.router.forProject(routeInfoOf(project));

  const maxBytes = ctx.config.storage.max_upload_mb * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new ValidationFailedError(
      `file exceeds the ${ctx.config.storage.max_upload_mb} MB upload limit`,
    );
  }

  const issue =
    issueNumber === null
      ? null
      : await writableIssue(db, project.id, issueNumber, actor, role);

  if (draft) await markDraftAttachments(ctx, project);
  const storageKey = newStorageKey();
  const bytes = new Uint8Array(await file.arrayBuffer());
  await ctx.storage.put(storageKey, bytes);

  const requested = sanitizeFilename(file.name);
  const contentType = file.type || "application/octet-stream";
  const dimensions = mayBeImage(contentType, requested)
    ? measureImage(bytes.subarray(0, HEAD_BYTES))
    : null;
  const row = await retryNaming(() =>
    db.transaction(async (tx) => {
      const attachment = await insertNamed(tx, requested, {
        projectId: project.id,
        issueId: issue?.id ?? null,
        uploaderId: actor.id,
        contentType,
        size: file.size,
        storageKey,
        draft,
        ...dimensions,
        measured: true,
      });
      if (!draft && issue !== null) {
        await announceInTx(tx, attachment, issue.id, actor.id, agentContext);
      }
      return attachment;
    }),
  );

  if (!draft && issue !== null) {
    publishAttachmentEvents(ctx, project.id, row.id, issue.id, issue.number);
  }
  return toAttachment(ctx, slug, row);
}

/** Only a draft may wait for its card; anything else is attached at once. */
function assertCardOrDraft(issueNumber: number | null, draft: boolean): void {
  if (issueNumber === null && !draft) {
    throw new ValidationFailedError(
      "issue_number is required unless draft is true",
    );
  }
}

/** The card an upload names, once the uploader may add to it. */
async function writableIssue(
  db: Db,
  projectId: number,
  issueNumber: number,
  actor: UserRow,
  role: MemberRole,
): Promise<TrashFields> {
  const issueRows = await db
    .select({
      ...gateColumns,
    })
    .from(issues)
    .where(
      and(eq(issues.projectId, projectId), eq(issues.number, issueNumber)),
    );
  const issue = issueRows[0];
  if (!issue) throw new NotFoundError("issue not found");
  assertIssueWritable(issue, actor, role);
  return issue;
}

/**
 * What makes a file part of the card: the `attachment_added` event and the
 * card's activity bump. An upload does this at once; a draft (T-568) only
 * when a text that links it is written, so a file whose comment never went
 * out never told anyone it existed.
 */
async function announceInTx(
  tx: Db,
  attachment: AttachmentRow,
  issueId: number,
  actorId: number,
  agentContext: AgentContext | null,
): Promise<void> {
  await insertEvents(tx, [
    {
      projectId: attachment.projectId,
      issueId,
      actorId,
      type: "attachment_added",
      agentContext,
      payload: {
        attachment: {
          id: attachment.id,
          filename: attachment.filename,
          size: attachment.size,
        },
      },
    },
  ]);
  await tx
    .update(issues)
    .set({ updatedAt: new Date() })
    .where(eq(issues.id, issueId));
}

/**
 * Tell the draft reaper this project may hold drafts (T-568). Called before
 * the draft's own write, never inside a project transaction: it takes the
 * system handle, which on PGlite waits on an open transaction's mutex.
 */
export async function markDraftAttachments(
  ctx: AppContext,
  project: ProjectRow,
): Promise<void> {
  await ctx.router
    .system()
    .insert(draftAttachmentMarks)
    .values({ projectId: project.id })
    .onConflictDoUpdate({
      target: draftAttachmentMarks.projectId,
      set: {
        generation: sql`${draftAttachmentMarks.generation} + 1`,
        markedAt: sql`now()`,
      },
    });
}

function newStorageKey(): string {
  const uuid = randomUUID();
  return `${uuid.slice(0, 2)}/${uuid.slice(2, 4)}/${uuid}`;
}

/** For objects no attachment reads: a failed delete leaks bytes, not data. */
async function deleteQuietly(ctx: AppContext, key: string): Promise<void> {
  try {
    await ctx.storage.delete(key);
  } catch (cause) {
    console.error(`unreferenced object ${key} was not deleted`, cause);
  }
}

/**
 * Insert the row under a name free on this card (T-269). A draft with no
 * card yet takes its name as it is; `prepareLooseDrafts` settles it when the
 * card is created.
 *
 * The colliding case needs the row's own id, which `generated always as
 * identity` will not hand out before the insert — so it lands under a
 * placeholder and one same-transaction update settles the name. The
 * placeholder is the row's storage key: `attachments_storage_key_idx` already
 * guarantees it collides with nothing, and it never leaves this transaction.
 */
async function insertNamed(
  tx: Db,
  requested: string,
  values: Omit<typeof attachments.$inferInsert, "filename">,
): Promise<AttachmentRow> {
  const taken =
    values.issueId == null
      ? new Set<string>()
      : await takenNames(tx, values.issueId);
  const free = !taken.has(nameKey(requested));
  const inserted = await tx
    .insert(attachments)
    .values({ ...values, filename: free ? requested : values.storageKey })
    .returning();
  const attachment = inserted[0];
  if (!attachment) throw new Error("attachment insert returned no row");
  if (free) return attachment;

  const renamed = await tx
    .update(attachments)
    .set({ filename: resolveCollision(taken, requested, attachment.id) })
    .where(eq(attachments.id, attachment.id))
    .returning();
  const settled = renamed[0];
  if (!settled) throw new Error("attachment rename returned no row");
  return settled;
}

/**
 * Reading the taken names and inserting are two statements, so a concurrent
 * upload of the same name on the same card can slip between them; the unique
 * index catches that and this retries the whole transaction, which reads the
 * winner's name on the way past. Both clients upload sequentially today, so
 * this is the index's escape hatch rather than a path anything walks.
 */
async function retryNaming<T>(attempt: () => Promise<T>): Promise<T> {
  for (let left = 5; ; left -= 1) {
    try {
      return await attempt();
    } catch (err) {
      if (uniqueViolation(err) !== "attachments_issue_filename_idx") throw err;
      if (left <= 1) {
        throw new ConflictError(
          "that filename is being written to this card concurrently; " +
            "retry the upload",
        );
      }
    }
  }
}

function publishAttachmentEvents(
  ctx: AppContext,
  projectId: number,
  attachmentId: number,
  issueId: number,
  issueNumber: number,
): void {
  for (const event of attachmentEvents(
    attachmentId,
    issueId,
    issueNumber,
    "created",
  )) {
    ctx.bus.publish(projectId, event);
  }
}

function attachmentEvents(
  attachmentId: number,
  issueId: number,
  issueNumber: number,
  action: "created" | "deleted",
): ChangeEvent[] {
  return [
    {
      entity: "attachment",
      id: attachmentId,
      action,
      issue_number: issueNumber,
    },
    // The `attachment_added` / `attachment_deleted` row; a timeline only
    // ever gains entries, whichever way the file went.
    {
      entity: "timeline",
      id: attachmentId,
      action: "created",
      issue_number: issueNumber,
    },
    // updated_at moved (T-101) → issue list ordering must refresh.
    {
      entity: "issue",
      id: issueId,
      action: "updated",
      issue_number: issueNumber,
      list_row: { kind: "activity" },
    },
  ];
}

const COMPLETE_GRACE_MS = 60 * 60 * 1000;

/**
 * The size columns of a file that reached the store without passing through
 * here. A failed read costs the file its size until `backfillDimensions` runs
 * at the next start, never the upload.
 */
async function measureUploaded(
  ctx: AppContext,
  file: { filename: string; contentType: string; declaredSize: number },
  key: string,
): Promise<Partial<Dimensions> & { measured: boolean }> {
  if (!mayBeImage(file.contentType, file.filename)) return { measured: true };
  try {
    const dimensions = await measureStored(ctx.storage, key, file.declaredSize);
    return { ...dimensions, measured: true };
  } catch (cause) {
    console.error(`size of uploaded image ${key} was not read`, cause);
    return { measured: false };
  }
}

export async function requestDirectUpload(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: DirectUploadRequest,
): Promise<DirectUploadTicket> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "attachment.upload",
  );
  const issueNumber = input.issue_number ?? null;
  assertCardOrDraft(issueNumber, input.draft === true);
  // The size gate precedes the backend gate: an oversize declaration means
  // no upload path will take the file, so clients probing this endpoint
  // first (the CLI does) learn that before shipping a single body byte —
  // a 409 here would instead send them into the multipart fallback.
  const maxBytes = ctx.config.storage.max_upload_mb * 1024 * 1024;
  if (input.size > maxBytes) {
    throw new ValidationFailedError(
      `file exceeds the ${ctx.config.storage.max_upload_mb} MB upload limit`,
    );
  }
  if (!(ctx.storage instanceof S3Storage)) {
    throw new DirectUploadUnavailableError();
  }
  const db = await ctx.router.forProject(routeInfoOf(project));
  const issue =
    issueNumber === null
      ? null
      : await writableIssue(db, project.id, issueNumber, actor, role);

  const storageKey = newStorageKey();
  const expiresAt = new Date(
    Date.now() + ctx.config.storage.s3.upload_expiry_seconds * 1000,
  );
  const inserted = await db
    .insert(pendingUploads)
    .values({
      projectId: project.id,
      issueId: issue?.id ?? null,
      uploaderId: actor.id,
      filename: sanitizeFilename(input.filename),
      contentType: input.content_type || "application/octet-stream",
      declaredSize: input.size,
      sha256: input.sha256 ?? null,
      storageKey,
      draft: input.draft === true,
      expiresAt,
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("pending upload insert returned no row");

  const { url, headers } = await ctx.storage.presignPut(
    storageKey,
    input.size,
    input.sha256,
  );
  return {
    upload_id: row.id,
    url,
    headers,
    expires_at: expiresAt.toISOString(),
  };
}

export async function completeDirectUpload(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  uploadId: number,
  agentContext: AgentContext | null = null,
): Promise<Attachment> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "attachment.upload",
  );
  if (!(ctx.storage instanceof S3Storage)) {
    throw new DirectUploadUnavailableError();
  }
  const db = await ctx.router.forProject(routeInfoOf(project));

  const rows = await db
    .select()
    .from(pendingUploads)
    .where(
      and(
        eq(pendingUploads.id, uploadId),
        eq(pendingUploads.projectId, project.id),
      ),
    );
  const pending = rows[0];
  // Somebody else's upload is as absent as their draft is: the ticket went to
  // the uploader alone, and nobody else has been told the id.
  if (!pending || pending.uploaderId !== actor.id) {
    throw new NotFoundError("upload not found");
  }

  // Read afresh, because a concurrent complete may have committed since
  // `pending` was: whichever complete won, its row says where the file is.
  const settled = async (): Promise<AttachmentRow | null> => {
    const current = (
      await db
        .select()
        .from(pendingUploads)
        .where(eq(pendingUploads.id, pending.id))
    )[0];
    if (!current?.completedAt) return null;
    const rows = await db
      .select()
      .from(attachments)
      .where(
        and(
          eq(
            attachments.storageKey,
            current.attachmentKey ?? current.storageKey,
          ),
          eq(attachments.projectId, project.id),
        ),
      );
    if (!rows[0]) throw new NotFoundError("attachment not found");
    return rows[0];
  };

  if (pending.completedAt) {
    // Replay after a lost response: the attachment already exists.
    const existing = await settled();
    if (existing) return toAttachment(ctx, slug, existing);
  }
  // `gcPendingUploads` deletes the object of an uncompleted row once it is
  // a day past expiry, and a complete that headed the object just before
  // that would register an attachment with no bytes behind it (T-569). An
  // hour of grace keeps a PUT that finished as its URL expired completable
  // while staying a day clear of the reaper.
  if (pending.expiresAt.getTime() + COMPLETE_GRACE_MS < Date.now()) {
    throw new DirectUploadIncompleteError("expired");
  }

  // A concurrent complete that won deletes the uploaded object right after
  // committing, so a missing object may mean done rather than never sent.
  const missing = async () => {
    const existing = await settled();
    if (existing) return toAttachment(ctx, slug, existing);
    throw new DirectUploadIncompleteError("missing");
  };
  const head = await ctx.storage.head(pending.storageKey);
  if (!head) return missing();
  if (head.size !== pending.declaredSize) {
    throw new DirectUploadIncompleteError("size_mismatch");
  }

  let issue: TrashFields | null = null;
  if (pending.issueId !== null) {
    const issueRows = await db
      .select({
        ...gateColumns,
      })
      .from(issues)
      .where(eq(issues.id, pending.issueId));
    const found = issueRows[0];
    if (!found) throw new NotFoundError("issue not found");
    assertIssueWritable(found, actor, role);
    issue = found;
  }

  // The ticket keeps accepting PUTs until it expires, long after this
  // returns, so the attachment gets bytes the ticket cannot reach (T-653).
  // The key is fresh per attempt: a complete that loses the claim below
  // deletes its own copy, never one the winner registered.
  const attachmentKey = newStorageKey();
  try {
    await ctx.storage.copy(pending.storageKey, attachmentKey);
  } catch (err) {
    if (err instanceof NotFoundError) return missing();
    throw err;
  }

  const measurement = await measureUploaded(ctx, pending, attachmentKey);

  if (pending.draft) await markDraftAttachments(ctx, project);
  let row: AttachmentRow | null = null;
  let failure: unknown = null;
  try {
    row = await retryNaming(() =>
      db.transaction(async (tx) => {
        // Claimed before the insert: a concurrent complete blocks on this
        // row until the winner commits, then matches nothing.
        const claimed = await tx
          .update(pendingUploads)
          .set({ completedAt: new Date(), attachmentKey })
          .where(
            and(
              eq(pendingUploads.id, pending.id),
              isNull(pendingUploads.completedAt),
            ),
          )
          .returning({ id: pendingUploads.id });
        if (claimed.length === 0) return null;
        const attachment = await insertNamed(tx, pending.filename, {
          projectId: project.id,
          issueId: pending.issueId,
          uploaderId: pending.uploaderId,
          contentType: pending.contentType,
          size: pending.declaredSize,
          storageKey: attachmentKey,
          draft: pending.draft,
          ...measurement,
        });
        if (!pending.draft && issue !== null) {
          await announceInTx(tx, attachment, issue.id, actor.id, agentContext);
        }
        return attachment;
      }),
    );
  } catch (err) {
    failure = err;
  }
  if (!row) {
    // Lost the claim, or the transaction failed — possibly after its commit
    // landed, which is why the copy is only ours to drop if no row names it.
    let existing: AttachmentRow | null = null;
    try {
      existing = await settled();
    } finally {
      if (existing?.storageKey !== attachmentKey) {
        await deleteQuietly(ctx, attachmentKey);
      }
    }
    if (existing) return toAttachment(ctx, slug, existing);
    throw failure ?? new Error("direct upload claim lost with no winner");
  }
  // A replay can put this back until the ticket expires; `gcPendingUploads`
  // collects it then.
  await deleteQuietly(ctx, pending.storageKey);

  if (!row.draft && issue !== null) {
    publishAttachmentEvents(ctx, project.id, row.id, issue.id, issue.number);
  }
  return toAttachment(ctx, slug, row);
}

export async function openAttachment(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  attachmentId: number,
  /** Which route asked, so a redirect can point at the same one. */
  via: {
    variant: "download" | "view" | "raw" | "detail";
    filename: string | null;
  } = {
    variant: "download",
    filename: null,
  },
): Promise<{
  row: AttachmentRow;
  /** The project's slug now, whichever spelling `slug` used. */
  slug: string;
  /** The card it hangs on; null for a draft that has no card yet. */
  issueNumber: number | null;
}> {
  // Attachment URLs are pasted into bodies and followed long afterwards, so
  // reading one is decided by where the file is now (T-242) — otherwise a
  // reader of the destination alone sees a broken image.
  const { project, role } = await projectForRead(ctx, actor, slug);
  const db = await ctx.router.forProject(routeInfoOf(project));
  // Joined to the issue rather than looked up by attachment id alone: the id
  // is the whole URL, so without the join a deleted card's attachments would
  // stay downloadable by anyone who ever saw one of those links (T-145).
  const rows = await db
    .select({
      row: attachments,
      ...gateColumns,
    })
    .from(attachments)
    .innerJoin(issues, eq(attachments.issueId, issues.id))
    .where(
      and(
        eq(attachments.id, attachmentId),
        eq(attachments.projectId, project.id),
      ),
    );
  const found = rows[0];
  if (!found) {
    const loose = await looseDraftOf(db, project.id, attachmentId);
    if (loose !== undefined) {
      if (role === null || loose.uploaderId !== actor.id) {
        throw new NotFoundError("attachment not found");
      }
      return { row: loose, slug: project.slug, issueNumber: null };
    }
    // Not here may mean this project held it before the card moved (T-231);
    // only a miss pays for the system-database lookup.
    const alias = await aliasOf(
      ctx.router.system(),
      "attachment",
      project.id,
      attachmentId,
    );
    if (alias !== null) {
      throw new AttachmentMovedError(
        project.id,
        attachmentId,
        via.variant,
        via.filename,
        mayFollowAlias(role, undefined, actor),
      );
    }
    throw new NotFoundError("attachment not found");
  }
  assertIssueReadable(found, actor, role, "attachment");
  // The uploader's alone until a text links it: nobody else has been told
  // the id, and a sequential id is no secret.
  if (found.row.draft && found.row.uploaderId !== actor.id) {
    throw new NotFoundError("attachment not found");
  }
  return { row: found.row, slug: project.slug, issueNumber: found.number };
}

/**
 * One file and the card it hangs on, under exactly `openAttachment`'s rules:
 * the shell page that frames an attachment (T-652) links back to that card,
 * and has to answer 404, 301 or 410 wherever the bytes would.
 */
export async function getAttachmentDetail(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  attachmentId: number,
): Promise<AttachmentDetail> {
  const { row, issueNumber } = await openAttachment(
    ctx,
    actor,
    slug,
    attachmentId,
    { variant: "detail", filename: null },
  );
  return { ...(await toAttachment(ctx, slug, row)), issue_number: issueNumber };
}

/** How a page on the user content site names a file of its card (T-873). */
export type CardAttachmentAddress =
  | { kind: "name"; name: string }
  | { kind: "id"; projectRef: string; id: number };

/**
 * A file on one card, under `openAttachment`'s rules, for the user content
 * site (T-873): the card's subdomain serves its own files and nothing else.
 * By name as the card's names are unique, or by any address `openAttachment`
 * answers on — an old slug, the project id, or where the file was before
 * the card moved — so long as the file is on this card now.
 *
 * Every refusal is the same NotFoundError: whatever the reader cannot have,
 * a page on the card has no business telling apart.
 */
export async function openCardAttachment(
  ctx: AppContext,
  actor: UserRow,
  card: { projectId: number; number: number },
  address: CardAttachmentAddress,
): Promise<AttachmentRow> {
  try {
    const row = await findCardAttachment(ctx, actor, card, address);
    if (row !== null) return row;
  } catch (err) {
    const refusal =
      (err instanceof DomainError && err.status < 500) ||
      err instanceof IssueMovedError ||
      err instanceof AttachmentMovedError;
    if (!refusal) throw err;
  }
  throw new NotFoundError("attachment not found");
}

async function findCardAttachment(
  ctx: AppContext,
  actor: UserRow,
  card: { projectId: number; number: number },
  address: CardAttachmentAddress,
): Promise<AttachmentRow | null> {
  const { project, role } = await projectForRead(
    ctx,
    actor,
    String(card.projectId),
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const issue = (
    await db
      .select(gateColumns)
      .from(issues)
      .where(
        and(eq(issues.projectId, project.id), eq(issues.number, card.number)),
      )
  )[0];
  if (issue === undefined) return null;
  assertIssueReadable(issue, actor, role);

  if (address.kind === "name") {
    const key = nameKey(address.name);
    const rows = await db
      .select()
      .from(attachments)
      .where(
        and(eq(attachments.issueId, issue.id), eq(attachments.draft, false)),
      )
      .orderBy(asc(attachments.id));
    return rows.find((row) => nameKey(row.filename) === key) ?? null;
  }

  let opened: Awaited<ReturnType<typeof openAttachment>>;
  try {
    opened = await openAttachment(ctx, actor, address.projectRef, address.id);
  } catch (err) {
    if (!(err instanceof AttachmentMovedError)) throw err;
    const now = await aliasOf(
      ctx.router.system(),
      "attachment",
      err.projectId,
      err.attachmentId,
    );
    if (now === null) return null;
    opened = await openAttachment(ctx, actor, String(now.projectId), now.id);
  }
  const { row, issueNumber } = opened;
  const here =
    row.projectId === card.projectId &&
    issueNumber === card.number &&
    !row.draft;
  return here ? row : null;
}

export async function listIssueAttachments(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  issueNumber: number,
): Promise<Attachment[]> {
  // The same rule as `openAttachment` above, one level up: the list belongs
  // to the card, so an old address answers to whoever can read where the card
  // is now (T-245). The three upload entries keep their own gate.
  const { project, role } = await projectForRead(ctx, actor, slug);
  const db = await ctx.router.forProject(routeInfoOf(project));
  const issueRows = await db
    .select({
      ...gateColumns,
    })
    .from(issues)
    .where(
      and(eq(issues.projectId, project.id), eq(issues.number, issueNumber)),
    );
  const issue = issueRows[0];
  if (!issue) throw new NotFoundError("issue not found");
  assertIssueReadable(issue, actor, role);
  // Ascending order is this endpoint's contract, not an accident of storage:
  // a name that collided is rewritten by an `update` right after its insert,
  // which used to hand those rows back last. `createdAt` leads because the
  // list renders that column — a row's position and its printed time have to
  // agree — and the id only settles ties within one clock tick.
  const rows = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.issueId, issue.id), eq(attachments.draft, false)))
    .orderBy(asc(attachments.createdAt), asc(attachments.id));
  const result: Attachment[] = [];
  for (const row of rows) {
    result.push(await toAttachment(ctx, slug, row));
  }
  await fillAliases(ctx, actor, project, result);
  return result;
}

/**
 * The other addresses each of these files still answers on (T-242), so a
 * body that named one before the card moved or the project was renamed can
 * still be resolved to the file it meant.
 */
async function fillAliases(
  ctx: AppContext,
  actor: UserRow,
  project: ProjectRow,
  list: Attachment[],
): Promise<void> {
  if (list.length === 0) return;
  const system = ctx.router.system();
  const ids = list.map((a) => a.id);
  const [moved, renames] = await Promise.all([
    aliasAddressesOf(system, "attachment", project.id, ids),
    formerSlugsOf(system, project),
  ]);
  // A project that never moved a card in and never changed its slug is the
  // norm, and it stops here — before the project rows and, above all, before
  // `visibleProjects`, which is the expensive one.
  if (moved.size === 0 && renames.length === 0) return;

  const slugsOf = await sourceSlugs(system, moved);
  const visible =
    moved.size === 0
      ? new Set<number>()
      : (await visibleProjects(ctx, actor)).ids;

  for (const attachment of list) {
    const found = new Map<string, AttachmentAlias>();
    const add = (slug: string, id: number) => {
      if (slug === project.slug && id === attachment.id) return;
      found.set(`${slug}/${id}`, { project: slug, id });
    };
    for (const slug of renames) add(slug, attachment.id);
    for (const from of moved.get(attachment.id) ?? []) {
      // Withheld on the same rule as `movesOf`: naming a project the reader
      // cannot read would tell them where this card came from.
      if (!visible.has(from.projectId)) continue;
      for (const slug of slugsOf.get(from.projectId) ?? []) add(slug, from.id);
    }
    attachment.aliases = [...found.values()].sort(
      (a, b) => a.project.localeCompare(b.project) || a.id - b.id,
    );
  }
}

/**
 * Every slug each source project answers on. The current one is not enough:
 * the source may have been renamed after the move, and what a body written
 * before that rename holds is the older spelling — which still resolves.
 */
async function sourceSlugs(
  system: Db,
  moved: Map<number, Array<{ projectId: number; id: number }>>,
): Promise<Map<number, string[]>> {
  const byProject = new Map<number, string[]>();
  const ids = [
    ...new Set(
      [...moved.values()].flatMap((list) => list.map((m) => m.projectId)),
    ),
  ];
  if (ids.length === 0) return byProject;
  const rows = await system
    .select()
    .from(projects)
    .where(inArray(projects.id, ids));
  for (const row of rows) {
    byProject.set(row.id, [row.slug, ...(await formerSlugsOf(system, row))]);
  }
  return byProject;
}

/**
 * A draft uploaded before its card existed (`issue_id` null). With no card to
 * gate it, it is its uploader's alone; it never moves with a card, so it has
 * no other address either.
 */
async function looseDraftOf(
  db: Db,
  projectId: number,
  attachmentId: number,
): Promise<AttachmentRow | undefined> {
  const rows = await db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.id, attachmentId),
        eq(attachments.projectId, projectId),
        isNull(attachments.issueId),
      ),
    );
  return rows[0];
}

/**
 * A file and the gate columns of the card it hangs on; `issue` is null for a
 * draft that has no card yet.
 */
async function loadForWrite(
  db: Db,
  projectId: number,
  attachmentId: number,
  actor: UserRow,
): Promise<{ row: AttachmentRow; issue: TrashFields | null }> {
  const rows = await db
    .select({ row: attachments, ...gateColumns })
    .from(attachments)
    .innerJoin(issues, eq(attachments.issueId, issues.id))
    .where(
      and(
        eq(attachments.id, attachmentId),
        eq(attachments.projectId, projectId),
      ),
    );
  const found = rows[0];
  if (found === undefined) {
    const loose = await looseDraftOf(db, projectId, attachmentId);
    if (loose === undefined || loose.uploaderId !== actor.id) {
      throw new NotFoundError("attachment not found");
    }
    return { row: loose, issue: null };
  }
  // Someone else's draft is as absent here as it is from the list.
  if (found.row.draft && found.row.uploaderId !== actor.id) {
    throw new NotFoundError("attachment not found");
  }
  const { row, ...issue } = found;
  return { row, issue };
}

/**
 * Delete one file (T-567): the row, an `attachment_deleted` event on its
 * card, and then the stored object.
 *
 * The object goes after the commit and outside it: deleting bytes cannot be
 * rolled back, so it waits until the row is certainly gone. If it fails the
 * object is unreachable — no row names it — and only the log says so.
 *
 * A draft leaves no event, the same way it arrived without one.
 */
export async function deleteAttachment(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  attachmentId: number,
  agentContext: AgentContext | null = null,
): Promise<void> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "attachment.delete",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const { row, issue } = await loadForWrite(
    db,
    project.id,
    attachmentId,
    actor,
  );
  // A card being copied to another project shares its objects with the
  // copy, so this refuses it with the 409 every other write gets.
  if (issue !== null) assertIssueWritable(issue, actor, role, "attachment");
  if (row.uploaderId !== actor.id && !can(role, "attachment.delete_any")) {
    throw new ForbiddenError(
      `only the uploader or a ${minRoleOf("attachment.delete_any")} may delete this file`,
    );
  }

  const announced = row.draft ? null : issue;
  const deleted = await db.transaction(async (tx) => {
    const gone = await tx
      .delete(attachments)
      // Only as it was read: a draft that a text sent in the meantime is the
      // card's now, not an unsent file to withdraw.
      .where(and(eq(attachments.id, row.id), eq(attachments.draft, row.draft)))
      .returning({ id: attachments.id });
    if (gone.length === 0) return false;
    if (announced === null) return true;
    await insertEvents(tx, [
      {
        projectId: project.id,
        issueId: announced.id,
        actorId: actor.id,
        type: "attachment_deleted",
        agentContext,
        payload: {
          attachment: { id: row.id, filename: row.filename, size: row.size },
        },
      },
    ]);
    await tx
      .update(issues)
      .set({ updatedAt: new Date() })
      .where(eq(issues.id, announced.id));
    return true;
  });
  // Lost a race with another delete, which already did everything below, or
  // with the text that sent this draft.
  if (!deleted) throw new NotFoundError("attachment not found");

  try {
    await ctx.storage.delete(row.storageKey);
  } catch (cause) {
    console.error(
      `attachment ${project.slug}#${row.id} deleted but its object ${row.storageKey} was not`,
      cause,
    );
  }
  if (announced === null) return;
  for (const event of attachmentEvents(
    row.id,
    announced.id,
    announced.number,
    "deleted",
  )) {
    ctx.bus.publish(project.id, event);
  }
}

/**
 * Every issue body and comment in this project that links the file, for the
 * delete confirmation to list (T-567). Cards in the trash are left out: their
 * text is not on anyone's screen, and listing it would show a reporter a
 * card they may not see.
 *
 * Links from other projects are not searched — a project's database holds
 * only its own text.
 */
export async function listAttachmentReferences(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  attachmentId: number,
): Promise<AttachmentReference[]> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "attachment.delete",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));
  const { issue } = await loadForWrite(db, project.id, attachmentId, actor);
  if (issue !== null) assertIssueReadable(issue, actor, role, "attachment");

  const owners = new Set([
    String(project.id),
    project.slug,
    ...(await formerSlugsOf(ctx.router.system(), project)),
  ]);
  // A cheap net for the precise parse below, which is what decides.
  const net = `%/attachments/${attachmentId}/%`;
  const live = and(
    eq(issues.projectId, project.id),
    isNull(issues.deletedAt),
    isNull(issues.movedAt),
    // Same reason the trash is left out (T-788).
    cardScoped(role) ? eq(issues.authorId, actor.id) : undefined,
  );
  const [bodies, commentRows] = await Promise.all([
    db
      .select({ number: issues.number, body: issues.body })
      .from(issues)
      .where(and(live, like(issues.body, net))),
    db
      .select({ number: issues.number, id: comments.id, body: comments.body })
      .from(comments)
      .innerJoin(issues, eq(comments.issueId, issues.id))
      .where(and(live, like(comments.body, net))),
  ]);
  const links = (text: string) =>
    linkedAttachmentIds(text, owners).has(attachmentId);

  const prefix = await currentRefPrefix(db, project.id);
  const result: AttachmentReference[] = [
    ...bodies
      .filter((b) => links(b.body))
      .map((b) => ({ number: b.number, comment: null })),
    ...commentRows
      .filter((c) => links(c.body))
      .map((c) => ({ number: c.number, comment: c.id })),
  ]
    .sort((a, b) => a.number - b.number || (a.comment ?? 0) - (b.comment ?? 0))
    .map((r) => ({
      issue_number: r.number,
      issue_ref: formatRef(prefix, r.number),
      comment_id: r.comment,
    }));
  return result;
}

/** The files deleted from one card, newest last, read off its events. */
export async function listDeletedAttachments(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  issueNumber: number,
): Promise<DeletedAttachment[]> {
  const { project, role } = await projectForRead(ctx, actor, slug);
  const db = await ctx.router.forProject(routeInfoOf(project));
  const issueRows = await db
    .select({ ...gateColumns })
    .from(issues)
    .where(
      and(eq(issues.projectId, project.id), eq(issues.number, issueNumber)),
    );
  const issue = issueRows[0];
  if (!issue) throw new NotFoundError("issue not found");
  assertIssueReadable(issue, actor, role);

  const rows = await db
    .select({
      actorId: issueEvents.actorId,
      payload: issueEvents.payload,
      createdAt: issueEvents.createdAt,
    })
    .from(issueEvents)
    .where(
      and(
        eq(issueEvents.issueId, issue.id),
        eq(issueEvents.type, "attachment_deleted"),
      ),
    )
    .orderBy(asc(issueEvents.createdAt), asc(issueEvents.id));
  const refs = await getProjectUserRefs(
    ctx.router.system(),
    rows.map((r) => ({ projectId: project.id, userId: r.actorId })),
  );
  const result: DeletedAttachment[] = [];
  for (const row of rows) {
    const attachment = (row.payload as { attachment?: unknown }).attachment as
      | { id?: unknown; filename?: unknown }
      | undefined;
    if (
      typeof attachment?.id !== "number" ||
      typeof attachment.filename !== "string"
    ) {
      continue;
    }
    result.push({
      id: attachment.id,
      filename: attachment.filename,
      deleted_by: refs(project.id, row.actorId),
      deleted_at: row.createdAt.toISOString(),
    });
  }
  return result;
}

/**
 * Turn the drafts `texts` link into attachments (T-568), inside the
 * transaction that writes the text, so the file and the words that show it
 * reach the card together. Only the writer's own drafts: they are the only
 * ones the writer has been shown, and an id typed by hand must not be able
 * to publish somebody else's unsent file.
 *
 * `texts` are as stored, which is after a former slug, or the project a card
 * was moved out of, has been resolved to where the file is now: a text can be
 * sent weeks after its files went up.
 *
 * Returns the change events to publish after commit.
 */
export async function commitDraftAttachments(
  tx: Db,
  project: ProjectRow,
  actorId: number,
  texts: readonly string[],
  agentContext: AgentContext | null,
): Promise<ChangeEvent[]> {
  const owners = new Set([String(project.id), project.slug]);
  const ids = new Set<number>();
  for (const text of texts) {
    for (const id of linkedAttachmentIds(text, owners)) ids.add(id);
  }
  if (ids.size === 0) return [];
  const committed = await tx
    .update(attachments)
    .set({ draft: false })
    .where(
      and(
        eq(attachments.projectId, project.id),
        eq(attachments.uploaderId, actorId),
        eq(attachments.draft, true),
        // A draft with no card stays one: only `createIssue` gives it a card,
        // through `attachLooseDrafts`, before it gets here.
        isNotNull(attachments.issueId),
        inArray(attachments.id, [...ids]),
      ),
    )
    .returning();
  const events: ChangeEvent[] = [];
  for (const row of committed) {
    const issueId = row.issueId;
    if (issueId === null) continue;
    await announceInTx(tx, row, issueId, actorId, agentContext);
    const [card] = await tx
      .select({ number: issues.number })
      .from(issues)
      .where(eq(issues.id, issueId));
    if (!card) continue;
    events.push(...attachmentEvents(row.id, issueId, card.number, "created"));
  }
  return events;
}

/** A draft uploaded before its card, under the name it takes on the card. */
export type LooseDraft = { id: number; filename: string };

/**
 * The drafts a new card's body links that were uploaded before the card
 * existed, and the body to store with them. Only the author's own, on the
 * same rule as `commitDraftAttachments`.
 *
 * Uploading left their names as sent, so they are made unique here (T-269).
 * The new card holds no other file yet, so only this batch can collide, and
 * the body follows each rename in the link text and the URL's last segment.
 */
export async function prepareLooseDrafts(
  tx: Db,
  project: ProjectRow,
  actorId: number,
  storedText: string,
): Promise<{ text: string; drafts: LooseDraft[] }> {
  const owners = new Set([String(project.id), project.slug]);
  const ids = linkedAttachmentIds(storedText, owners);
  if (ids.size === 0) return { text: storedText, drafts: [] };
  const rows = await tx
    .select({ id: attachments.id, filename: attachments.filename })
    .from(attachments)
    .where(
      and(
        eq(attachments.projectId, project.id),
        isNull(attachments.issueId),
        eq(attachments.uploaderId, actorId),
        eq(attachments.draft, true),
        inArray(attachments.id, [...ids]),
      ),
    )
    .orderBy(asc(attachments.id))
    // Held until `attachLooseDrafts` writes them, so the reaper cannot take
    // one in between.
    .for("update");

  const taken = new Set<string>();
  const drafts: LooseDraft[] = [];
  const renames = new Map<number, { before: string; after: string }>();
  for (const row of rows) {
    const filename = taken.has(nameKey(row.filename))
      ? resolveCollision(taken, row.filename, row.id)
      : row.filename;
    if (filename !== row.filename) {
      renames.set(row.id, { before: row.filename, after: filename });
    }
    taken.add(nameKey(filename));
    drafts.push({ id: row.id, filename });
  }
  if (renames.size === 0) return { text: storedText, drafts };
  const { text } = relabelSegment(storedText, {
    renames,
    known: new Set(drafts.map((d) => d.id)),
    owners,
  });
  return { text, drafts };
}

/**
 * Hang the drafts `prepareLooseDrafts` found on the new card, still drafts:
 * `commitDraftAttachments` then attaches them the way it does any other.
 */
export async function attachLooseDrafts(
  tx: Db,
  drafts: readonly LooseDraft[],
  issueId: number,
): Promise<void> {
  for (const draft of drafts) {
    await tx
      .update(attachments)
      .set({ issueId, filename: draft.filename })
      .where(and(eq(attachments.id, draft.id), isNull(attachments.issueId)));
  }
}
