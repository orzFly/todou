import { randomInt } from "node:crypto";
import type {
  Invite,
  InviteCreated,
  InviteCreateInput,
  InviteJoined,
  InviteOpened,
  InvitePreview,
} from "@todou/shared";
import {
  and,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  isNotNull,
  isNull,
  not,
  or,
  sql,
} from "drizzle-orm";
import { hashToken, type UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  projectInvites,
  projectInviteUses,
  projectMembers,
  projects,
  users,
} from "../db/system-schema.ts";
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
} from "../errors.ts";
import { type ProjectRow, requireCapability } from "./access.ts";
import { joinAsMember } from "./members.ts";
import { getProjectUserRefs } from "./users.ts";

/**
 * Links that bring a signed-in person into a project (T-674). What one gives
 * and refuses is promised under "Invite links" in docs/threat-model.md.
 *
 * Making and revoking one announces itself as a `member` event, for the reason
 * `access-denials.ts` gives.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** What an admin reads off a link they sent to find it in the list. */
const PREFIX_LENGTH = 6;
const TOKEN_LENGTH = 32;

/**
 * Letters and digits alone. A chat that turns addresses into links may leave
 * out a last `-` or `_`, which base64url ends in now and then.
 */
const TOKEN_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const generateToken = () =>
  Array.from(
    { length: TOKEN_LENGTH },
    () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)],
  ).join("");

/** One answer for a link that stopped working and for one that never was. */
const noSuchInvite = () => new NotFoundError("invite not found");

/**
 * Whether a link works, for everybody who asks: the list, the page before a
 * sign-in, the page after it and the joining itself.
 *
 * That its maker is still an active admin is read here at each use. Revoking
 * their links wherever they can lose that (a demotion, a removal, an account
 * disabled, instance admin taken away) would leave a link alive at whichever
 * place forgot to.
 */
const works = (db: Db, now: Date) =>
  and(
    isNull(projectInvites.revokedAt),
    gt(projectInvites.expiresAt, now),
    or(
      not(projectInvites.singleUse),
      not(
        exists(
          db
            .select({ one: sql`1` })
            .from(projectInviteUses)
            .where(
              and(
                eq(projectInviteUses.inviteId, projectInvites.id),
                isNotNull(projectInviteUses.joinedAt),
              ),
            ),
        ),
      ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(users)
        .leftJoin(
          projectMembers,
          and(
            eq(projectMembers.userId, users.id),
            eq(projectMembers.projectId, projectInvites.projectId),
          ),
        )
        .where(
          and(
            eq(users.id, projectInvites.createdBy),
            isNull(users.disabledAt),
            or(users.isInstanceAdmin, eq(projectMembers.role, "admin")),
          ),
        ),
    ),
  );

const joinedCount = (db: Db) =>
  sql<number>`${db
    .select({ n: sql`count(*)::int` })
    .from(projectInviteUses)
    .where(
      and(
        eq(projectInviteUses.inviteId, projectInvites.id),
        isNotNull(projectInviteUses.joinedAt),
      ),
    )}`.mapWith(Number);

export async function listInvites(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
): Promise<Invite[]> {
  const { project } = await requireCapability(ctx, actor, slug, "invite.list");
  const system = ctx.router.system();
  const rows = await system
    .select({ ...getTableColumns(projectInvites), joined: joinedCount(system) })
    .from(projectInvites)
    .where(
      and(eq(projectInvites.projectId, project.id), works(system, new Date())),
    )
    .orderBy(desc(projectInvites.id));
  return toInvites(system, project.id, rows);
}

/** Field by field, so that no column reaches an answer by being there. */
async function toInvites(
  db: Db,
  projectId: number,
  rows: (typeof projectInvites.$inferSelect & { joined: number })[],
): Promise<Invite[]> {
  const refs = await getProjectUserRefs(
    db,
    rows.map((row) => ({ projectId, userId: row.createdBy })),
  );
  return rows.map((row) => ({
    id: row.id,
    prefix: row.prefix,
    role: row.role,
    single_use: row.singleUse,
    joined: row.joined,
    created_by: refs(projectId, row.createdBy),
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
  }));
}

export async function createInvite(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  input: InviteCreateInput,
): Promise<InviteCreated> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "invite.manage",
  );
  // Everybody is the administrator there, so a link made by a passer-by would
  // still work once the deployment had moved to a mode that knows who is who.
  if (ctx.config.auth.mode === "single") {
    throw new DomainError(
      400,
      "wrong_auth_mode",
      'invite links need auth.mode "oidc" or "forward", but the server runs "single"',
    );
  }
  const system = ctx.router.system();
  const token = generateToken();
  // The foreign key makes this wait for a removal that holds the project's
  // row (`writeMembership`), so there is no link the removal did not see that
  // was made before it was done.
  const [row] = await system
    .insert(projectInvites)
    .values({
      projectId: project.id,
      tokenHash: hashToken(token),
      prefix: token.slice(0, PREFIX_LENGTH),
      role: input.role,
      singleUse: input.single_use,
      createdBy: actor.id,
      expiresAt: new Date(Date.now() + input.expires_in_days * DAY_MS),
    })
    .returning();
  if (!row) throw new Error("invite insert returned no row");
  announce(ctx, project, actor);
  const [invite] = await toInvites(system, project.id, [{ ...row, joined: 0 }]);
  return { ...(invite as Invite), token };
}

export async function revokeInvite(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  id: number,
): Promise<void> {
  const { project } = await requireCapability(
    ctx,
    actor,
    slug,
    "invite.manage",
  );
  const system = ctx.router.system();
  const now = new Date();
  const revoked = await system
    .update(projectInvites)
    .set({ revokedAt: now })
    .where(
      and(
        eq(projectInvites.id, id),
        eq(projectInvites.projectId, project.id),
        works(system, now),
      ),
    )
    .returning({ id: projectInvites.id });
  if (revoked.length === 0) throw noSuchInvite();
  announce(ctx, project, actor);
}

/**
 * Names the admin who did it, because a `member` event has to name an
 * account: every page of theirs and of the other admins reads the list again.
 */
function announce(ctx: AppContext, project: ProjectRow, actor: UserRow): void {
  ctx.bus.publish(project.id, {
    entity: "member",
    id: actor.id,
    action: "updated",
  });
}

const previewColumns = {
  project_name: projects.name,
  invited_by: users.displayName,
  role: projectInvites.role,
};

/**
 * What a link says to somebody who is not signed in: one read by its hash,
 * and no trace of it.
 */
export async function previewInvite(
  ctx: AppContext,
  token: string,
): Promise<InvitePreview> {
  const system = ctx.router.system();
  const [row] = await system
    .select(previewColumns)
    .from(projectInvites)
    .innerJoin(projects, eq(projects.id, projectInvites.projectId))
    .innerJoin(users, eq(users.id, projectInvites.createdBy))
    .where(
      and(
        eq(projectInvites.tokenHash, hashToken(token)),
        works(system, new Date()),
      ),
    );
  if (!row) throw noSuchInvite();
  return row;
}

/** A link as it stands to one person. */
type Standing = {
  inviteId: number;
  project: ProjectRow;
  preview: InvitePreview;
  isMember: boolean;
  /** The link works, and this person was not removed while it was there. */
  usable: boolean;
};

async function standingOf(
  db: Db,
  token: string,
  userId: number,
): Promise<Standing | null> {
  const [row] = await db
    .select({
      inviteId: projectInvites.id,
      project: projects,
      preview: previewColumns,
      isMember: sql<boolean>`${isNotNull(projectMembers.userId)}`,
      usable: sql<boolean>`${and(works(db, new Date()), isNull(projectInviteUses.userId))}`,
    })
    .from(projectInvites)
    .innerJoin(projects, eq(projects.id, projectInvites.projectId))
    .innerJoin(users, eq(users.id, projectInvites.createdBy))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projectInvites.projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .leftJoin(
      projectInviteUses,
      and(
        eq(projectInviteUses.inviteId, projectInvites.id),
        eq(projectInviteUses.userId, userId),
      ),
    )
    .where(eq(projectInvites.tokenHash, hashToken(token)));
  return row ?? null;
}

/**
 * Only a person joins by a link (T-674): an agent follows its owner into a
 * project and never goes ahead of them. An act-as request's user is the agent.
 */
function requirePerson(actor: UserRow): void {
  if (actor.kind !== "human") {
    throw new ForbiddenError("an agent cannot use an invite link");
  }
}

export async function openInvite(
  ctx: AppContext,
  actor: UserRow,
  token: string,
): Promise<InviteOpened> {
  requirePerson(actor);
  const standing = await standingOf(ctx.router.system(), token, actor.id);
  if (standing?.isMember) {
    const { slug, name } = standing.project;
    return { invite: null, member: { slug, name } };
  }
  if (!standing?.usable) throw noSuchInvite();
  return { invite: standing.preview, member: null };
}

export async function joinByInvite(
  ctx: AppContext,
  actor: UserRow,
  token: string,
): Promise<InviteJoined> {
  requirePerson(actor);
  const joinable = (standing: Standing | null): Standing => {
    if (standing?.isMember) throw new ConflictError("already a member");
    if (!standing?.usable) throw noSuchInvite();
    return standing;
  };
  const { project, preview } = joinable(
    await standingOf(ctx.router.system(), token, actor.id),
  );
  await joinAsMember(ctx, project, actor.id, preview.role, async (tx) => {
    // Asked again now that nobody else can be joining: of two people pressing
    // Join on a link for one, the second is refused here.
    const { inviteId } = joinable(await standingOf(tx, token, actor.id));
    await tx
      .insert(projectInviteUses)
      .values({ inviteId, userId: actor.id, joinedAt: new Date() });
  });
  return { slug: project.slug };
}
