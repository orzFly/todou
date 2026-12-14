import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";
import { MovedTo } from "./move.ts";
import { InternalRefPrefix, ProjectSlug } from "./project.ts";

// A trailing digit would make the prefix/number boundary ambiguous
// ("GH2" + "123" reads the same as "GH" + "2123").
export const AutolinkPrefix = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9_#/+-]+$/, "letters, digits, and _ # / + -")
    .refine((p) => !/\d$/.test(p), "prefix must not end with a digit"),
);
export type AutolinkPrefix = z.infer<typeof AutolinkPrefix>;

export const AutolinkUrlTemplate = lazySchema(() =>
  z
    .string()
    .max(500)
    .refine((u) => /^https?:\/\//.test(u), "must be an http(s) URL")
    .refine(
      (u) => u.split("<num>").length === 2,
      "must contain exactly one <num> placeholder",
    ),
);
export type AutolinkUrlTemplate = z.infer<typeof AutolinkUrlTemplate>;

export const Autolink = lazySchema(() =>
  z.object({
    id: Id,
    prefix: z.string(),
    url_template: z.string(),
  }),
);
export type Autolink = z.infer<typeof Autolink>;

export const RefFormatChange = lazySchema(() =>
  z.object({
    prefix: z.string().nullable(),
    effective_from: Timestamp,
  }),
);
export type RefFormatChange = z.infer<typeof RefFormatChange>;

export const ReferenceConfig = lazySchema(() =>
  z.object({
    format: z.object({
      prefix: z.string().nullable(),
      /** Ascending by effective_from; empty = `#N` since project creation. */
      history: z.array(RefFormatChange),
    }),
    autolinks: z.array(Autolink),
  }),
);
export type ReferenceConfig = z.infer<typeof ReferenceConfig>;

const PrefixInterval = () => ({ from: Timestamp, to: Timestamp.nullable() });

/**
 * `to` stays nullable although this server now sends only `to: null`, each
 * entry being a prefix someone holds right now (T-512). A 0.5.x server a
 * client may still be talking to during a rolling upgrade sends closed ones,
 * and `SlugClaimEntry` spreads the same interval and genuinely closes its own.
 */
export const PrefixClaimEntry = lazySchema(() =>
  z.object({
    prefix: z.string(),
    slug: ProjectSlug,
    ...PrefixInterval(),
  }),
);
export type PrefixClaimEntry = z.infer<typeof PrefixClaimEntry>;

/** A window several projects held at once — no slug, so no holder is leaked. */
export const ContestedInterval = lazySchema(() =>
  z.object({
    prefix: z.string(),
    ...PrefixInterval(),
  }),
);
export type ContestedInterval = z.infer<typeof ContestedInterval>;

/** One project's hold on a slug (T-156); `to` null = still its current slug. */
export const SlugClaimEntry = lazySchema(() =>
  z.object({
    slug: z.string(),
    canonical: ProjectSlug,
    ...PrefixInterval(),
  }),
);
export type SlugClaimEntry = z.infer<typeof SlugClaimEntry>;

/**
 * What a client needs to resolve a bare `PREFIX-N` (T-150), trimmed to the
 * viewer's readable projects.
 */
export const ReferenceDirectory = lazySchema(() =>
  z.object({
    entries: z.array(PrefixClaimEntry),
    contested: z.array(ContestedInterval),
    // Optional so a client talking to a pre-T-156 server degrades to "no
    // renames ever happened" instead of failing the whole directory.
    slug_entries: z.array(SlugClaimEntry).optional(),
  }),
);
export type ReferenceDirectory = z.infer<typeof ReferenceDirectory>;

/**
 * One `PREFIX-N` resolved the way the resolve pass resolves the same token
 * (T-288), for a client that cannot: the prefix directory it is given is
 * trimmed to what it may read, and a prefix belongs to whoever holds it
 * deployment-wide.
 */
export const ResolvedRef = lazySchema(() =>
  z.object({
    /**
     * The address the ref spells, and the one to send requests to — so a
     * prefixed ref meets the same 301 on a read and the same 409 on a write
     * as the id form of the very same address would.
     *
     * The project is its id, never its slug: the holder may be a project the
     * caller cannot read, whose name is therefore not theirs to learn, while
     * the id is what stored links have carried in the clear since T-266.
     */
    names: z.object({ project_ref: z.string().regex(/^\d+$/), number: Id }),
    /** Where the card is now; readable to the caller by construction. */
    at: MovedTo,
  }),
);
export type ResolvedRef = z.infer<typeof ResolvedRef>;

export const RefFormatSetInput = lazySchema(() =>
  z.strictObject({
    prefix: InternalRefPrefix,
  }),
);
export type RefFormatSetInput = z.infer<typeof RefFormatSetInput>;

export const AutolinkCreateInput = lazySchema(() =>
  z.strictObject({
    prefix: AutolinkPrefix,
    url_template: AutolinkUrlTemplate,
  }),
);
export type AutolinkCreateInput = z.infer<typeof AutolinkCreateInput>;

/** Config carrying no customisation — old servers and fresh projects. */
export const DEFAULT_REFERENCE_CONFIG: ReferenceConfig = {
  format: { prefix: null, history: [] },
  autolinks: [],
};

/** The written form of an internal ref token: `#` or `T-`. */
export function refToken(prefix: string | null): string {
  return prefix === null ? "#" : `${prefix}-`;
}

/** Spell an issue number in a project's reference format. */
export function formatRef(prefix: string | null, number: number): string {
  return `${refToken(prefix)}${number}`;
}

/** One card on either side of an issue's references (T-553). */
export const IssueReferenceEntry = lazySchema(() =>
  z.object({
    /** The other card's current address, followed through any moves. */
    project_id: Id,
    number: Id,
    /**
     * The comment the link is written in; null = the body. For `linked_from`
     * that is the other card's comment, for `links_to` this card's.
     */
    comment_id: Id.nullable(),
    /** `links_to` only: further places in this card linking the same card. */
    more: z.number().int().min(0),
    /** When the link was first written. */
    created_at: Timestamp,
  }),
);
export type IssueReferenceEntry = z.infer<typeof IssueReferenceEntry>;

export const IssueReferences = lazySchema(() =>
  z.object({
    linked_from: z.array(IssueReferenceEntry),
    links_to: z.array(IssueReferenceEntry),
  }),
);
export type IssueReferences = z.infer<typeof IssueReferences>;
