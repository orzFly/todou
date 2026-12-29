import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { PREFIX_PATTERN, SLUG_PATTERN } from "../ref-shapes.ts";
import { Id, Int4, Timestamp } from "./common.ts";
import { Login, UserRef } from "./user.ts";

/**
 * What both `getProjectByRef` and `requireProject` throw when the caller has
 * no role here, whether or not the project exists (T-280). A constant because
 * the CLI matches on it to tell "no such project, or none you can read" from
 * `issue not found`, and a message reworded on one side only would silently
 * stop that match from ever firing.
 */
export const PROJECT_NOT_FOUND = "project not found";

export const ProjectSlug = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(64)
    .regex(
      new RegExp(`^${SLUG_PATTERN}$`),
      "lowercase letters, digits, and dashes",
    ),
);

/**
 * What a `/api/projects/{…}` path segment may say: a slug, or a project id
 * written in digits (T-266). Stored links are anchored on the id, so every
 * route has to answer to one; an all-digit segment is unambiguous because
 * `ProjectSlugInput` forbids taking such a slug.
 *
 * The id form is a subset of the slug pattern, so the shape is the same one
 * `ProjectSlug` accepts. It has its own name because the two say different
 * things: this one is deliberately the wider of the pair.
 */
export const ProjectRef = ProjectSlug;

/**
 * The slug a project may be created or renamed to. Narrower than what routes
 * accept: an all-digit slug would make `/projects/1/` mean two things at
 * once, and the whole id-anchored link form rests on it meaning one.
 */
export const ProjectSlugInput = lazySchema(() =>
  ProjectSlug.refine((slug) => !/^\d+$/.test(slug), {
    error: "lowercase letters, digits, and dashes; not all digits",
  }),
);

/**
 * Internal issue reference prefix: null = `#N`, 'T' = `T-N`. Lives here
 * rather than in references.ts because project creation takes one too, and
 * references.ts already imports this file — the other direction would cycle.
 */
export const InternalRefPrefix = lazySchema(() =>
  z
    .string()
    .regex(
      new RegExp(`^${PREFIX_PATTERN}$`),
      "capital letter, then capitals/digits/_",
    )
    .nullable(),
);
export type InternalRefPrefix = z.infer<typeof InternalRefPrefix>;

/**
 * Descending authority, because pickers render this list in order.
 * `ROLE_RANK` in permissions.ts is the same order as numbers, and the two are
 * tied together by a test rather than by this comment.
 *
 * Spelled as a tuple beside the schema because drizzle's `text({ enum })`
 * needs the literals, and `z.enum(...).options` widens them to `string`.
 */
export const MEMBER_ROLES = [
  "admin",
  "writer",
  "reporter",
  "reader",
  "guest",
] as const;
export const MemberRole = lazySchema(() => z.enum(MEMBER_ROLES));
export type MemberRole = z.infer<typeof MemberRole>;

export const Project = lazySchema(() =>
  z.object({
    id: Id,
    slug: ProjectSlug,
    name: z.string(),
    description: z.string(),
    created_at: Timestamp,
    /**
     * Retired slugs that still route here, oldest first (T-156). Only the
     * single-project GET carries it; listing every project's history would be
     * a query per row for something no list view shows.
     */
    former_slugs: z.array(ProjectSlug).optional(),
    /**
     * The requesting user's role here (T-231). Optional: servers predating it
     * omit it. Lets a picker offer only the projects a card may be moved into
     * without a request per row — the server checks the role again anyway.
     */
    viewer_role: MemberRole.optional(),
    /**
     * The clear line (T-377): a blocker at this status or past it stops
     * blocking, and null falls back to the closed category. Optional for the
     * same reason as `former_slugs` — it lives in the project's own database,
     * so only the single-project GET and the PATCH that writes it carry it,
     * and a list of every project would be a query per row to fetch it.
     */
    block_clear_status_id: Id.nullable().optional(),
    /**
     * Whether a card here must be opened with a title (T-785). Optional for the
     * same reason as `block_clear_status_id`.
     */
    require_title: z.boolean().optional(),
    /**
     * The prefix its cards are written with now (`ALP` in `ALP-5`); null is
     * plain `#5`. On the single-project GET alone, for the same reason as
     * `block_clear_status_id`; a server predating it omits it (T-1091).
     */
    ref_prefix: InternalRefPrefix.optional(),
    /**
     * Versioned URL of the uploaded project icon; null = draw the fallback.
     * Optional for the same reason as `viewer_role`: a server predating it
     * omits the field, and a client reads that as "no icon".
     */
    icon_url: z.string().nullable().optional(),
    /**
     * Whether the requesting user holds a membership row here (T-909). False
     * only for an instance admin, who reaches every project without one; the
     * home sidebar and the project switcher list only the true ones. Optional:
     * servers predating it omit it, and a reader treats that as true.
     */
    viewer_is_member: z.boolean().optional(),
  }),
);
export type Project = z.infer<typeof Project>;

/** Just enough of a project to name and link it from another entity's view. */
export const ProjectBrief = lazySchema(() =>
  Project.pick({
    id: true,
    slug: true,
    name: true,
    icon_url: true,
  }),
);
export type ProjectBrief = z.infer<typeof ProjectBrief>;

export const ProjectCreateInput = lazySchema(() =>
  z.object({
    slug: ProjectSlugInput,
    name: z.string().min(1).max(200),
    description: z.string().max(4000).default(""),
    // Omitted and null both mean `#N`: no format history row is written, so
    // the project claims nothing in the cross-project prefix directory.
    ref_prefix: InternalRefPrefix.optional(),
    reclaim: z.boolean().optional(),
  }),
);
export type ProjectCreateInput = z.infer<typeof ProjectCreateInput>;

export const ProjectUpdateInput = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(4000).optional(),
    slug: ProjectSlugInput.optional(),
    /**
     * Take a slug another project used to hold. Required because reclaiming
     * silently would repoint that project's off-site links — including the
     * attachment URLs pasted verbatim into old comments, where a same-numbered
     * attachment in the new project is fetched instead of 404ing.
     */
    reclaim: z.boolean().optional(),
    /** Null clears the line and falls back to the closed category (T-377). */
    block_clear_status_id: Id.nullable().optional(),
    require_title: z.boolean().optional(),
  }),
);
export type ProjectUpdateInput = z.infer<typeof ProjectUpdateInput>;

/**
 * Set on a 2xx whose path named a retired slug (T-156), carrying the
 * project's current one. A 3xx would be the obvious spelling and is wrong
 * here: `fetch` follows redirects silently, so the caller would never learn
 * the new slug, and a redirect inside a batch sub-request reads as an error.
 */
export const CANONICAL_SLUG_HEADER = "x-todou-canonical-slug";

export const Member = lazySchema(() =>
  z.object({
    user: UserRef,
    role: MemberRole,
    created_at: Timestamp,
    /**
     * The role a machine's owner has here as a member, which is the ceiling on
     * the machine's own (`roleCovers`); null for a human. An owner who is an
     * instance admin is no exception: what they reach as one does not count
     * (T-1048).
     *
     * Optional for the same reason as `Project.viewer_role`: a server from
     * before this field omits it. A client reads missing as "ceiling unknown",
     * which is read-only — the safe direction to degrade in.
     */
    owner_role: MemberRole.nullable().optional(),
  }),
);
export type Member = z.infer<typeof Member>;

export const MemberAddInput = lazySchema(() =>
  z.object({
    login: Login,
    role: MemberRole,
  }),
);
export type MemberAddInput = z.infer<typeof MemberAddInput>;

export const MemberSetInput = lazySchema(() =>
  z.object({
    role: MemberRole,
  }),
);
export type MemberSetInput = z.infer<typeof MemberSetInput>;

export const StatusCategory = lazySchema(() => z.enum(["open", "closed"]));
export type StatusCategory = z.infer<typeof StatusCategory>;

const ColorHex = lazySchema(() => z.string().regex(/^#[0-9a-f]{6}$/i));

export const Status = lazySchema(() =>
  z.object({
    id: Id,
    name: z.string(),
    category: StatusCategory,
    color: ColorHex,
    position: z.number().int(),
    is_default: z.boolean(),
    /**
     * Pending specs and open questions on a card in this status remind its
     * reader once (T-1001): once the reader has read past them they stop
     * holding the card in the inbox and their badges go quiet. Only an open
     * status acts on it; a closed one keeps the value without using it.
     * Defaults so an older server's statuses still parse.
     */
    remind_once: z.boolean().default(false),
    /**
     * How far along the project's open statuses this one stands, from 0 at
     * the first to just under 1 at the last; null once closed (T-1222,
     * `withProgress`). Left out where a status is read without the others of
     * its project.
     */
    progress: z.number().min(0).lt(1).nullable().optional(),
  }),
);
export type Status = z.infer<typeof Status>;

export const StatusCreateInput = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(60),
    category: StatusCategory,
    color: ColorHex.default("#6b7280"),
    position: Int4.optional(),
    remind_once: z.boolean().optional(),
  }),
);
export type StatusCreateInput = z.infer<typeof StatusCreateInput>;

export const StatusUpdateInput = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(60).optional(),
    category: StatusCategory.optional(),
    color: ColorHex.optional(),
    position: Int4.optional(),
    is_default: z.boolean().optional(),
    remind_once: z.boolean().optional(),
  }),
);
export type StatusUpdateInput = z.infer<typeof StatusUpdateInput>;

/**
 * One drop on the Statuses page (T-712): the whole order, and where the
 * block clear line now sits, written together so a drop across the line is
 * one reevaluation of blocks rather than one per moved row.
 */
export const StatusOrderInput = lazySchema(() =>
  z.object({
    ids: z.array(Id).min(1),
    block_clear_status_id: Id.nullable().optional(),
  }),
);
export type StatusOrderInput = z.infer<typeof StatusOrderInput>;

export const StatusOrder = lazySchema(() =>
  z.object({
    statuses: z.array(Status),
    block_clear_status_id: Id.nullable(),
  }),
);
export type StatusOrder = z.infer<typeof StatusOrder>;

/**
 * Issues sitting in a status (T-712). Trashed ones are split out because
 * the issue list does not show them, yet they still keep a status from
 * being deleted.
 */
export const StatusUsage = lazySchema(() =>
  z.object({
    id: Id,
    issues: z.number().int().nonnegative(),
    trashed: z.number().int().nonnegative(),
  }),
);
export type StatusUsage = z.infer<typeof StatusUsage>;

/**
 * The status flow agents work in (see the todou-workflow skill). Shared because
 * two places must agree on it: the server seeds it into every new project,
 * and `todou status init` applies it to projects that predate it.
 *
 * Colors run gray (not started) → cyan/blue (active) → amber (awaiting
 * delivery) → violet (out) → green (done). Invalid, the other closed status,
 * is a dark slate: clear of green so a card closed without being done never
 * reads as finished, and darker than the not-started grays.
 *
 * Todo is pinned as the default rather than left to the first-by-position
 * fallback, which Backlog now sits ahead of.
 *
 * Shipped is the block clear line (T-711): the card that waits on a blocker
 * can start once the blocker is deployed, not only once the user has
 * verified it. Invalid sits past Done, so it clears too.
 *
 * Backlog reminds once (T-1001): a spec or question on a card that is being
 * left for later has been seen once it has been read, and should not hold
 * the card in the inbox until the card is picked up.
 */
export const CANONICAL_STATUSES: ReadonlyArray<{
  name: string;
  category: StatusCategory;
  color: string;
  is_default?: true;
  block_clear?: true;
  remind_once?: true;
}> = [
  { name: "Backlog", category: "open", color: "#9ca3af", remind_once: true },
  { name: "Todo", category: "open", color: "#6b7280", is_default: true },
  { name: "Next", category: "open", color: "#06b6d4" },
  { name: "In Progress", category: "open", color: "#3b82f6" },
  { name: "Ready to Ship", category: "open", color: "#f59e0b" },
  { name: "Shipped", category: "open", color: "#8b5cf6", block_clear: true },
  { name: "Done", category: "closed", color: "#22c55e" },
  { name: "Invalid", category: "closed", color: "#475569" },
];

/** The name a label is actually stored under: trimmed, spaces collapsed. */
export function canonicalizeLabelName(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

/**
 * A writable label name (T-136). Two rules, both of them the CLI's
 * addressing model made binding:
 *
 * - **No commas.** `--label 'a,b'` means two labels there, the way it does
 *   in gh, so a stored `a,b` could be created and then never selected,
 *   renamed or deleted from the CLI again.
 * - **Canonical whitespace.** The CLI trims each comma-separated piece, so
 *   `" bug "` would be just as unreachable. Collapsing runs of whitespace
 *   comes along for free and matches what the web already sent.
 *
 * Read schemas stay unconstrained on purpose: rows that predate this rule
 * must remain listable and renameable — the point is to stop new ones, not
 * to make an existing project unreadable.
 */
export const LabelName = lazySchema(() =>
  z
    .string()
    .transform(canonicalizeLabelName)
    .pipe(
      z
        .string()
        // Said in terms of what was sent, not of the canonical form the
        // checks actually run against — "too small" reads as nonsense to
        // someone who passed three spaces.
        .min(1, {
          error: "label names cannot be blank (whitespace is trimmed)",
        })
        .max(60, { error: "label names are at most 60 characters" })
        .refine((name) => !name.includes(","), {
          error: "label names cannot contain a comma — commas separate labels",
        }),
    ),
);

export const Label = lazySchema(() =>
  z.object({
    id: Id,
    name: z.string(),
    color: ColorHex,
  }),
);
export type Label = z.infer<typeof Label>;

/**
 * How many issues carry a label (T-713), out of the trash. Its own read
 * rather than fields on `Label`: every CLI command that resolves a label
 * name lists the catalog, and none of them needs a count.
 */
export const LabelUsage = lazySchema(() =>
  z.object({
    id: Id,
    open_issues: z.number().int().nonnegative(),
    issues: z.number().int().nonnegative(),
  }),
);
export type LabelUsage = z.infer<typeof LabelUsage>;

export const LabelCreateInput = lazySchema(() =>
  z.object({
    name: LabelName,
    color: ColorHex.default("#3b82f6"),
  }),
);
export type LabelCreateInput = z.infer<typeof LabelCreateInput>;

export const LabelUpdateInput = lazySchema(() =>
  z.object({
    name: LabelName.optional(),
    color: ColorHex.optional(),
  }),
);
export type LabelUpdateInput = z.infer<typeof LabelUpdateInput>;
