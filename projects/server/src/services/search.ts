import { setImmediate as turn } from "node:timers/promises";
import {
  canonicalValue,
  parseQuery,
  type QueryFilter,
  queryFilters,
  queryTerms,
  specialValue,
} from "@orz/query";
import type {
  AgentContext,
  SearchDiagnostic,
  SearchDomain,
  SearchField,
  SearchItem,
  SearchKind,
  SearchPage,
  SearchQualifier,
  SearchQuery,
  SearchSnippet,
  Status,
} from "@todou/shared";
import {
  HARNESS_IDS,
  MetadataKey,
  MetadataNamespace,
  SEARCH_DOMAINS,
  SEARCH_IS_VALUES,
  SEARCH_MAX_FILTERS,
  SEARCH_MAX_TERMS,
  SEARCH_SCHEMA,
  SEARCH_STATE_VALUES,
  searchIsDomains,
} from "@todou/shared";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  like,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import type { Db } from "../db/driver.ts";
import {
  comments,
  issueAssignees,
  issueEvents,
  issueLabels,
  issueMetadata,
  issues,
  labels,
  specVersionFiles,
  specVersions,
  statuses,
} from "../db/project-schema.ts";
import { projectMembers, users } from "../db/system-schema.ts";
import { ValidationFailedError } from "../errors.ts";
import { requireCapability, routeInfoOf } from "./access.ts";
import { previewOf, previewSourceColumn } from "./body-preview.ts";
import { issueFilterConditions } from "./issues.ts";
import { toStatuses } from "./statuses.ts";
import { getProjectUserRefs } from "./users.ts";

/**
 * How many rows one domain contributes before ranking (T-141).
 *
 * Ranking and snippets happen here rather than in SQL, so a query matching
 * half the project would otherwise pull half the project into memory to
 * produce fifty rows. It also bounds the slow path: a one- or two-character
 * CJK pattern is below the trigram index's reach and plans as a sequential
 * scan, and this is what keeps that scan from also being unbounded — every
 * project database is served by a single connection, so a search that runs
 * long blocks every other request for that project, not just its own.
 */
const CANDIDATES_PER_DOMAIN = 200;

/**
 * How many spec versions are read for their text at a time, newest first
 * (T-1174). A text has to be unpacked to be looked at, some twenty
 * milliseconds for this many, and other requests are answered in between.
 */
const VERSIONS_AT_ONCE = 40;

/** Code points of context kept on each side of the first hit. */
const SNIPPET_CONTEXT = 60;

/** A term as a LIKE pattern; the wildcards belong to us, not to the user. */
function likePattern(term: string): string {
  return `%${term.replaceAll(/[%_\\]/g, (m) => `\\${m}`)}%`;
}

function escapeRegExp(term: string): string {
  return term.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Letters or digits in a row, enough for the trigram index to answer by. */
const TRIGRAM = /[\p{L}\p{N}]{3}/u;
const ASCII = /^[\u0020-\u007e]*$/;

/**
 * One term looked for in one text, blind to case.
 *
 * ILIKE lowers the whole text by Unicode's rules before it looks, which takes
 * longer than unpacking the text and reading it together (T-1174). Chinese has
 * no case to be blind to, and a term of ASCII is found as well by lowering
 * ASCII alone. A collation of its own keeps the statement off the index,
 * though, so where there is one and it can answer, it gets the plain form.
 */
function termMatches(column: AnyPgColumn, term: string, indexed: boolean): SQL {
  const pattern = likePattern(term);
  if (term.toLowerCase() === term.toUpperCase()) return like(column, pattern);
  if (ASCII.test(term) && !(indexed && TRIGRAM.test(term))) {
    return sql`${column} collate "C" ilike ${pattern}`;
  }
  return ilike(column, pattern);
}

/**
 * Every term must appear somewhere in the unit, but each may land in any of
 * the columns given — an issue whose title carries one word and whose body
 * carries another is a hit for both. Undefined when there are no terms at
 * all: a query of qualifiers alone constrains rows without reading text.
 */
function allTermsMatch(
  terms: string[],
  columns: AnyPgColumn[],
  indexed = true,
): SQL | undefined {
  const perTerm = terms.map((term) => {
    const anyColumn = or(
      ...columns.map((column) => termMatches(column, term, indexed)),
    );
    if (!anyColumn) throw new Error("search needs at least one column");
    return anyColumn;
  });
  return and(...perTerm);
}

/** Where every term hits inside one text, as UTF-16 offsets. */
function matchRanges(text: string, terms: string[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    // A regex with `i`, not `text.toLowerCase().indexOf(...)`: lowercasing
    // is not length-preserving for every code point (İ becomes two units),
    // which would slide every offset after it and highlight the wrong run.
    const re = new RegExp(escapeRegExp(term), "gi");
    for (const m of text.matchAll(re)) {
      ranges.push([m.index, m.index + m[0].length]);
    }
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/**
 * A one-line window around the first hit, with every hit inside it marked.
 *
 * Whitespace is folded before anything is measured so that a snippet cut
 * from a markdown body is a line rather than a paragraph, and so the offsets
 * handed to the client index the very string it renders. Folding can only
 * add matches (a term never spans a collapsed run unless the user quoted one
 * — then there is simply nothing to highlight, and the window falls back to
 * the head of the text).
 */
export function buildSnippet(
  raw: string,
  terms: string[],
  context = SNIPPET_CONTEXT,
): SearchSnippet {
  const text = raw.replace(/\s+/g, " ").trim();
  const ranges = matchRanges(text, terms);
  const points = Array.from(text);
  if (points.length <= context * 2 + 1) return { text, ranges };

  // Code-point arithmetic, so a window boundary never lands between the two
  // halves of a surrogate pair; the offsets are converted back at the end.
  const utf16At = (cp: number): number =>
    points.slice(0, cp).reduce((n, p) => n + p.length, 0);
  const cpAt = (utf16: number): number => {
    let n = 0;
    let cp = 0;
    while (n < utf16 && cp < points.length) {
      n += (points[cp] as string).length;
      cp += 1;
    }
    return cp;
  };

  const first = ranges[0];
  const anchorStart = first ? cpAt(first[0]) : 0;
  const anchorEnd = first ? cpAt(first[1]) : 0;
  const startCp = Math.max(0, anchorStart - context);
  const endCp = Math.min(points.length, anchorEnd + context);
  const start = utf16At(startCp);
  const end = utf16At(endCp);

  const head = startCp > 0 ? "…" : "";
  const tail = endCp < points.length ? "…" : "";
  const shift = head.length - start;
  return {
    text: head + text.slice(start, end) + tail,
    // Clamped rather than dropped: a hit straddling the window edge is still
    // partly visible, and half a highlight beats none.
    ranges: ranges
      .filter(([s, e]) => e > start && s < end)
      .map(([s, e]): [number, number] => [
        Math.max(s, start) + shift,
        Math.min(e, end) + shift,
      ]),
  };
}

/** Domain precedence: a title hit outranks a body hit outranks a comment. */
const WEIGHT: Record<SearchKind | "issue-title", number> = {
  "issue-title": 3,
  issue: 2,
  comment: 1,
  spec: 0,
};

/**
 * A hit before ranking. Who wrote it and what it says travel unresolved
 * beside it: logins, a card's `opened` event and the snippet are worked out
 * for the page alone, after the cut, rather than for every candidate ranked.
 */
type Candidate = Omit<SearchItem, "author" | "agent_context" | "snippet"> & {
  weight: number;
  /** What the snippet is cut from, or the spec file to read it from. */
  text: string | { fileId: number };
  authorId: number;
  writer:
    | { from: "row"; agentContext: AgentContext | null }
    | { from: "opened"; issueId: number };
};

/**
 * What the qualifiers in `q` add to the query: conditions on the card, which
 * every domain shares, and conditions on the row carrying the hit, which each
 * domain has its own version of.
 */
type QualifierPlan = {
  issue: SQL[];
  comments: SQL[];
  specs: SQL[];
  bodies: SQL[];
  domains: Set<SearchDomain>;
  diagnostics: SearchDiagnostic[];
};

/**
 * Every accepted spelling of an `is:` value, the candidates a misspelt one is
 * corrected to. Within each pair sharing a prefix (`comment`/`comments`) the
 * singular comes first, so it is the one suggested.
 */
const IS_SPELLINGS: readonly string[] = (() => {
  const spec = SEARCH_SCHEMA.qualifiers.is.value;
  return [
    ...SEARCH_IS_VALUES,
    ...Object.keys(spec.kind === "enum" ? (spec.aliases ?? {}) : {}),
  ];
})();

/**
 * The candidate sharing the longest prefix with what was typed, at least two
 * characters, case-insensitively — or null.
 *
 * Not an edit distance. Status and label names are short, a prefix rule is
 * deterministic and states its own answer, and the one edit-distance
 * implementation we have lives in the CLI package where the server cannot
 * reach it; moving it to shared to spell "Nxt" as "Next" is a refactor this
 * card has no business doing.
 */
function didYouMean(
  input: string,
  candidates: Iterable<string>,
): string | null {
  const typed = input.toLowerCase();
  let best: string | null = null;
  let bestLength = 1;
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    let n = 0;
    while (n < typed.length && n < lower.length && typed[n] === lower[n])
      n += 1;
    if (n > bestLength) {
      bestLength = n;
      best = candidate;
    }
  }
  return best;
}

/** A condition over a set of row ids, and one that cannot match when it is empty. */
const anyOf = (column: AnyPgColumn, ids: number[]): SQL =>
  ids.length === 0 ? sql`false` : inArray(column, ids);

/** `-` inverts the whole expression, values and all. */
type SearchFilter = QueryFilter<SearchQualifier>;

/** Whether a value stands for itself (`@me`, `none`) rather than naming a row. */
const isSpecial = (key: SearchQualifier, value: string): boolean =>
  specialValue(SEARCH_SCHEMA.qualifiers[key].value, value) !== null;

const applyNegation = (filter: SearchFilter, condition: SQL): SQL =>
  filter.negated ? not(condition) : condition;

/**
 * What one `harness:`/`session:` expression asks of one `agent_context`
 * column, as a plain equality on `agent_context ->> key` so the expression
 * index from migration 0012 can answer it — a query of qualifiers alone has
 * no trigram index to fall back on.
 *
 * `session_id: ""` is "no session at all", the same reading `timeline.ts`
 * spells with `nullif(…, '')`. Here the normalization is implicit and the
 * `nullif` would only cost the index: the values reaching this point are
 * never empty, and an empty column value can therefore never equal one.
 */
function agentContextCondition(
  column: AnyPgColumn,
  key: "harness" | "session",
  values: string[],
): SQL {
  const field =
    key === "harness"
      ? sql`${column} ->> 'agent'`
      : sql`${column} ->> 'session_id'`;
  const alternatives: SQL[] = [];
  const named = values.filter((v) => v !== "" && !isSpecial(key, v));
  // `harness:none` is the writes that carry no agent context at all — the
  // web UI, a person at a terminal, a client that does not report one.
  if (values.some((v) => isSpecial(key, v))) {
    alternatives.push(sql`${field} is null`);
  }
  for (const value of named) alternatives.push(sql`${field} = ${value}`);
  return or(...alternatives) ?? sql`false`;
}

/**
 * `not` over a comparison that is NULL for a row with no agent context.
 * Plain `not` would drop those rows, so `-harness:codex` would also hide
 * everything a person typed by hand — the opposite of what it says.
 */
const negateAgentContext = (condition: SQL): SQL =>
  sql`not coalesce(${condition}, false)`;

/**
 * `harness:`/`session:` narrow *the text that matched*, not the card, so each
 * domain answers from its own column. An issue body has none, and falls back
 * to the card's `opened` event — who opened it. That is an `exists` rather
 * than a join because nothing guarantees a card has exactly one such event
 * (very old rows and relocated cards may have none); a missing event reads as
 * "no match" and can never fan a card out into duplicate hits.
 */
function agentContextByDomain(
  plan: QualifierPlan,
  filter: SearchFilter,
  key: "harness" | "session",
): void {
  const values = filter.values;
  const on = (column: AnyPgColumn): SQL => {
    const condition = agentContextCondition(column, key, values);
    return filter.negated ? negateAgentContext(condition) : condition;
  };
  plan.comments.push(on(comments.agentContext));
  plan.specs.push(on(specVersions.agentContext));
  const opened = and(
    eq(issueEvents.issueId, issues.id),
    eq(issueEvents.type, "opened"),
    agentContextCondition(issueEvents.agentContext, key, values),
  );
  // `exists` is already total, so this one negation needs no closing over.
  plan.bodies.push(
    applyNegation(
      filter,
      sql`exists (select 1 from ${issueEvents} where ${opened})`,
    ),
  );
}

/**
 * One `metadata:` value read as a condition (T-282):
 *
 *   orch              the namespace holds any key at all
 *   orch/phase        that key exists, whatever its value
 *   orch/phase=spec   that key holds exactly this value
 *
 * `/` and `=` are outside the namespace and key character sets, so the splits
 * are unambiguous, and only the first `=` splits — a value may contain more.
 * A trailing `=` asks for the empty string, which is a value like any other
 * and not the same as the key being absent.
 */
type MetadataCondition = {
  namespace: string;
  key: string | null;
  value: string | null;
  /** Whether the parts are spellable as a stored namespace and key. */
  wellFormed: boolean;
};

function parseMetadataCondition(raw: string): MetadataCondition {
  const slash = raw.indexOf("/");
  const namespace = slash === -1 ? raw : raw.slice(0, slash);
  const rest = slash === -1 ? null : raw.slice(slash + 1);
  const equals = rest === null ? -1 : rest.indexOf("=");
  const key =
    rest === null ? null : equals === -1 ? rest : rest.slice(0, equals);
  const value = rest === null || equals === -1 ? null : rest.slice(equals + 1);
  return {
    namespace,
    key,
    value,
    wellFormed:
      MetadataNamespace.safeParse(namespace).success &&
      (key === null || MetadataKey.safeParse(key).success),
  };
}

/**
 * That condition as a correlated `EXISTS`, which is what makes `metadata:` a
 * filter on the card rather than text to be searched — and what lets
 * `-metadata:…` mean the clean "cards without this".
 *
 * The lookup goes through `(project_id, namespace, key)`; the value is
 * compared back in the heap, deliberately, because a 4096-byte value does not
 * fit in a btree entry.
 */
function metadataCondition(asked: MetadataCondition): SQL {
  const parts: SQL[] = [
    sql`${issueMetadata.issueId} = ${issues.id}`,
    sql`${issueMetadata.namespace} = ${asked.namespace}`,
  ];
  if (asked.key !== null) parts.push(sql`${issueMetadata.key} = ${asked.key}`);
  if (asked.value !== null) {
    parts.push(sql`${issueMetadata.value} = ${asked.value}`);
  }
  return sql`exists (select 1 from ${issueMetadata} where ${and(...parts)})`;
}

/** Logins of this project's members, for `assignee:`. */
async function projectMemberLogins(
  ctx: AppContext,
  projectId: number,
): Promise<Array<{ id: number; login: string }>> {
  return await ctx.router
    .system()
    .select({ id: users.id, login: users.login })
    .from(projectMembers)
    .innerJoin(users, eq(projectMembers.userId, users.id))
    .where(eq(projectMembers.projectId, projectId));
}

/**
 * Qualifiers into SQL. Every expression stands alone and they are ANDed;
 * within one expression the comma-separated values are ORed. A value that
 * names nothing becomes `false` plus a diagnostic rather than an error, so
 * the page still renders and still says which word to fix.
 */
async function planQualifiers(
  ctx: AppContext,
  actor: UserRow,
  projectId: number,
  db: Db,
  filters: SearchFilter[],
  statusRows: Array<typeof statuses.$inferSelect>,
  requested: Set<SearchDomain>,
): Promise<QualifierPlan> {
  const plan: QualifierPlan = {
    issue: [],
    comments: [],
    specs: [],
    bodies: [],
    domains: requested,
    diagnostics: [],
  };
  const fail = (
    key: string,
    value: string,
    message: string,
    suggestion: string | null = null,
  ) => {
    plan.diagnostics.push({
      severity: "error",
      key,
      value,
      message,
      suggestion,
    });
  };

  const is = searchIsDomains(filters);
  for (const value of is.unknown) {
    fail(
      "is",
      value,
      `"${value}" is not searchable (${SEARCH_IS_VALUES.join(", ")})`,
      didYouMean(value, IS_SPELLINGS),
    );
  }

  const labelRows = filters.some((f) => f.key === "label")
    ? await db
        .select({ id: labels.id, name: labels.name })
        .from(labels)
        .where(eq(labels.projectId, projectId))
    : [];
  const memberRows = filters.some((f) => f.key === "assignee")
    ? await projectMemberLogins(ctx, projectId)
    : [];

  for (const filter of filters) {
    // An empty value list is a half-typed query, not an error: `label:` on
    // its way to `label:kind:bug` must not blank the results in between.
    if (filter.values.length === 0) continue;

    switch (filter.key) {
      // `is:` is folded once, by shared, so the chips on the results page
      // cannot disagree with what the query actually selects.
      case "is":
        break;

      case "state": {
        const categories = new Set<string>();
        for (const value of filter.values) {
          const canonical = canonicalValue(
            SEARCH_SCHEMA.qualifiers.state.value,
            value,
          );
          if (canonical === null) {
            fail(
              "state",
              value,
              `"${value}" is not a state (${SEARCH_STATE_VALUES.join(", ")})`,
              didYouMean(value, SEARCH_STATE_VALUES),
            );
            continue;
          }
          categories.add(canonical);
        }
        const ids = statusRows
          .filter((s) => categories.has(s.category))
          .map((s) => s.id);
        plan.issue.push(applyNegation(filter, anyOf(issues.statusId, ids)));
        break;
      }

      case "status": {
        const ids: number[] = [];
        for (const value of filter.values) {
          const hit = statusRows.filter(
            (s) => s.name.toLowerCase() === value.toLowerCase(),
          );
          if (hit.length === 0) {
            fail(
              "status",
              value,
              `no status named "${value}" in this project`,
              didYouMean(
                value,
                statusRows.map((s) => s.name),
              ),
            );
            continue;
          }
          ids.push(...hit.map((s) => s.id));
        }
        plan.issue.push(applyNegation(filter, anyOf(issues.statusId, ids)));
        break;
      }

      case "label": {
        const ids: number[] = [];
        for (const value of filter.values) {
          const hit = labelRows.filter(
            (l) => l.name.toLowerCase() === value.toLowerCase(),
          );
          if (hit.length === 0) {
            fail(
              "label",
              value,
              `no label named "${value}" in this project`,
              didYouMean(
                value,
                labelRows.map((l) => l.name),
              ),
            );
            continue;
          }
          ids.push(...hit.map((l) => l.id));
        }
        const tagged =
          ids.length === 0
            ? []
            : await db
                .select({ issueId: issueLabels.issueId })
                .from(issueLabels)
                .where(inArray(issueLabels.labelId, ids));
        plan.issue.push(
          applyNegation(
            filter,
            anyOf(issues.id, [...new Set(tagged.map((t) => t.issueId))]),
          ),
        );
        break;
      }

      case "assignee": {
        const ids: number[] = [];
        for (const value of filter.values) {
          if (isSpecial("assignee", value)) {
            ids.push(actor.id);
            continue;
          }
          const hit = memberRows.filter(
            (m) => m.login.toLowerCase() === value.toLowerCase(),
          );
          if (hit.length === 0) {
            fail(
              "assignee",
              value,
              `no member named "${value}" in this project`,
              didYouMean(
                value,
                memberRows.map((m) => m.login),
              ),
            );
            continue;
          }
          ids.push(...hit.map((m) => m.id));
        }
        const assigned =
          ids.length === 0
            ? []
            : await db
                .select({ issueId: issueAssignees.issueId })
                .from(issueAssignees)
                .where(inArray(issueAssignees.userId, ids));
        plan.issue.push(
          applyNegation(
            filter,
            anyOf(issues.id, [...new Set(assigned.map((a) => a.issueId))]),
          ),
        );
        break;
      }

      case "harness": {
        for (const value of filter.values) {
          if (isSpecial("harness", value)) continue;
          if ((HARNESS_IDS as readonly string[]).includes(value)) continue;
          // A note, not an error: any client may report any string, so an
          // unfamiliar one is matched as written and only flagged.
          plan.diagnostics.push({
            severity: "note",
            key: "harness",
            value,
            message: `"${value}" is not a harness todou knows (${HARNESS_IDS.join(", ")}); matching it literally`,
            suggestion: didYouMean(value, HARNESS_IDS),
          });
        }
        agentContextByDomain(plan, filter, "harness");
        break;
      }

      case "session":
        agentContextByDomain(plan, filter, "session");
        break;

      case "metadata": {
        const alternatives: SQL[] = [];
        for (const value of filter.values) {
          const asked = parseMetadataCondition(value);
          if (!asked.wellFormed) {
            // A note rather than an error, the way every `free` qualifier
            // treats a value it cannot check. Nothing stored can carry a
            // namespace or key outside the character set, so matching it
            // literally and matching nothing are the same answer here.
            plan.diagnostics.push({
              severity: "note",
              key: "metadata",
              value,
              message: `"${value}" is not a metadata condition (<namespace>[/<key>[=<value>]]); matching it literally`,
              suggestion: null,
            });
          }
          alternatives.push(metadataCondition(asked));
        }
        plan.issue.push(applyNegation(filter, or(...alternatives) as SQL));
        break;
      }
    }
  }

  if (is.domains !== null) {
    const selected = is.domains;
    const both = new Set(selected.filter((d) => requested.has(d)));
    if (both.size === 0 && selected.length > 0 && requested.size > 0) {
      plan.diagnostics.push({
        severity: "note",
        key: "is",
        value: null,
        message: "is: and in= select no domain in common",
        suggestion: null,
      });
    }
    plan.domains = both;
  }
  return plan;
}

/**
 * The page's hits with their snippets cut and their writers resolved: at most
 * one read of spec files, one of `opened` events and one batch of user refs,
 * whatever the page size.
 *
 * A card's agent context is its first `opened` event's, by id. `harness:`
 * tests the same events with `exists`, so the row shows whoever the filter
 * took the card's writer to be. A card with no such event (very old rows,
 * relocated cards) has none, which is also how the filter reads it.
 */
async function attributeHits(
  ctx: AppContext,
  db: Db,
  projectId: number,
  page: Candidate[],
  terms: string[],
): Promise<SearchItem[]> {
  if (page.length === 0) return [];

  const files = page.flatMap((hit) =>
    typeof hit.text === "string" ? [] : [hit.text.fileId],
  );
  const bodies = new Map<number, string>();
  if (files.length > 0) {
    for (const file of await db
      .select({ id: specVersionFiles.id, body: specVersionFiles.body })
      .from(specVersionFiles)
      .where(inArray(specVersionFiles.id, files))) {
      bodies.set(file.id, file.body);
    }
  }

  const cards = [
    ...new Set(
      page.flatMap((hit) =>
        hit.writer.from === "opened" ? [hit.writer.issueId] : [],
      ),
    ),
  ];
  const opened = new Map<number, AgentContext | null>();
  if (cards.length > 0) {
    const events = await db
      .select({
        issueId: issueEvents.issueId,
        agentContext: issueEvents.agentContext,
      })
      .from(issueEvents)
      .where(
        and(
          eq(issueEvents.type, "opened"),
          inArray(issueEvents.issueId, cards),
        ),
      )
      .orderBy(asc(issueEvents.id));
    for (const event of events) {
      if (!opened.has(event.issueId)) {
        opened.set(event.issueId, event.agentContext ?? null);
      }
    }
  }

  const refs = await getProjectUserRefs(
    ctx.router.system(),
    page.map((hit) => ({ projectId, userId: hit.authorId })),
  );
  return page.map(({ weight: _weight, authorId, writer, text, ...item }) => ({
    ...item,
    snippet: buildSnippet(
      typeof text === "string" ? text : (bodies.get(text.fileId) ?? ""),
      terms,
    ),
    author: refs(projectId, authorId),
    agent_context:
      writer.from === "row"
        ? writer.agentContext
        : (opened.get(writer.issueId) ?? null),
  }));
}

export async function searchProject(
  ctx: AppContext,
  actor: UserRow,
  slug: string,
  query: SearchQuery,
): Promise<SearchPage> {
  const { project, role } = await requireCapability(
    ctx,
    actor,
    slug,
    "search.run",
  );
  const db = await ctx.router.forProject(routeInfoOf(project));

  const parts = parseQuery(SEARCH_SCHEMA, query.q);
  const terms = queryTerms(parts);
  const filters = queryFilters(parts);
  if (terms.length === 0 && filters.length === 0) {
    throw new ValidationFailedError(
      "q must contain at least one search term or qualifier",
    );
  }
  // Qualifiers do not spend the term budget: the cap is there to bound how
  // many ILIKE patterns one query can put on a table scan, and a qualifier
  // adds none.
  if (terms.length > SEARCH_MAX_TERMS) {
    throw new ValidationFailedError(
      `q carries ${terms.length} terms (at most ${SEARCH_MAX_TERMS})`,
    );
  }
  if (filters.length > SEARCH_MAX_FILTERS) {
    throw new ValidationFailedError(
      `q carries ${filters.length} qualifiers (at most ${SEARCH_MAX_FILTERS})`,
    );
  }
  const statusRows = await db
    .select()
    .from(statuses)
    .where(eq(statuses.projectId, project.id));

  const plan = await planQualifiers(
    ctx,
    actor,
    project.id,
    db,
    filters,
    statusRows,
    new Set(query.in ?? SEARCH_DOMAINS),
  );
  const { diagnostics, domains } = plan;

  // The same status/label/assignee narrowing the issue list applies, trash
  // exclusion included: a card in the trash takes its comments and its spec
  // out of the index with it.
  const base = await issueFilterConditions(
    db,
    project.id,
    {
      status: query.status,
      label: query.label,
      assignee: query.assignee,
    },
    { actor, role },
  );
  if (base === null) return { items: [], has_more: false, diagnostics };
  base.push(...plan.issue);

  const statusById = new Map<number, Status>(
    toStatuses(statusRows).map((s) => [s.id, s]),
  );
  const statusOf = (id: number): Status => {
    const status = statusById.get(id);
    if (!status) throw new Error(`issue has unknown status ${id}`);
    return status;
  };

  const candidates: Candidate[] = [];

  if (domains.has("issues")) {
    const rows = await db
      .select({
        number: issues.number,
        title: issues.title,
        body: issues.body,
        statusId: issues.statusId,
        updatedAt: issues.updatedAt,
        id: issues.id,
        authorId: issues.authorId,
        createdAt: issues.createdAt,
      })
      .from(issues)
      .where(
        and(
          ...base,
          ...plan.bodies,
          allTermsMatch(terms, [issues.title, issues.body]),
        ),
      )
      .orderBy(desc(issues.updatedAt), desc(issues.id))
      .limit(CANDIDATES_PER_DOMAIN);
    for (const row of rows) {
      // The title is the stronger signal, so it wins the snippet whenever it
      // carries a term at all — even when the body carries more of them. With
      // no free terms there is nothing to window around, so the snippet is the
      // head of the body, or the title when the card has no body.
      const inTitle =
        terms.length === 0
          ? row.body.trim() === ""
          : matchRanges(row.title, terms).length > 0;
      const field: SearchField = inTitle ? "title" : "body";
      candidates.push({
        kind: "issue",
        issue: {
          number: row.number,
          title: row.title,
          body_preview: previewOf(row.title, row.body),
          status: statusOf(row.statusId),
        },
        comment_id: null,
        spec_path: null,
        field,
        text: inTitle ? row.title : row.body,
        hidden: false,
        created_at: row.createdAt.toISOString(),
        spec_version: null,
        updated_at: row.updatedAt.toISOString(),
        weight: inTitle ? WEIGHT["issue-title"] : WEIGHT.issue,
        // Title and body alike are the opener's, the reading `harness:`
        // gives them: a later edit by someone else does not change it.
        authorId: row.authorId,
        writer: { from: "opened", issueId: row.id },
      });
    }
  }

  if (domains.has("comments")) {
    const rows = await db
      .select({
        id: comments.id,
        body: comments.body,
        createdAt: comments.createdAt,
        editedAt: comments.editedAt,
        hiddenAt: comments.hiddenAt,
        authorId: comments.authorId,
        agentContext: comments.agentContext,
        number: issues.number,
        title: issues.title,
        previewSource: previewSourceColumn(),
        statusId: issues.statusId,
      })
      .from(comments)
      .innerJoin(issues, eq(comments.issueId, issues.id))
      .where(
        and(
          ...base,
          ...plan.comments,
          // Says no more than the join does, but it is what keeps the words
          // from being looked for in every other project's comments.
          eq(comments.projectId, project.id),
          allTermsMatch(terms, [comments.body]),
        ),
      )
      .orderBy(desc(comments.createdAt), desc(comments.id))
      .limit(CANDIDATES_PER_DOMAIN);
    for (const row of rows) {
      candidates.push({
        kind: "comment",
        issue: {
          number: row.number,
          title: row.title,
          body_preview: previewOf(row.title, row.previewSource),
          status: statusOf(row.statusId),
        },
        comment_id: row.id,
        spec_path: null,
        field: "body",
        text: row.body,
        // Reported, not filtered: search is the one read that reaches across
        // hidden comments, and the row says so rather than dropping the hit.
        hidden: row.hiddenAt !== null,
        // An edit moves `updated_at`, the ranking's recency, but not this:
        // the comment header the hit links to shows the creation time.
        created_at: row.createdAt.toISOString(),
        spec_version: null,
        updated_at: (row.editedAt ?? row.createdAt).toISOString(),
        weight: WEIGHT.comment,
        authorId: row.authorId,
        writer: { from: "row", agentContext: row.agentContext ?? null },
      });
    }
  }

  if (domains.has("specs")) {
    // Only the version the issue currently points at. Older versions are
    // history: a hit in one would send the reader to text the spec page no
    // longer shows by default. And they are most of the text there is, so
    // they are left out before any of it is read (T-1174): in one statement
    // with the words, the planner reads every version of every project first.
    const versions = await db
      .select({
        createdAt: specVersions.createdAt,
        id: specVersions.id,
        versionNumber: specVersions.number,
        authorId: specVersions.authorId,
        agentContext: specVersions.agentContext,
        number: issues.number,
        title: issues.title,
        previewSource: previewSourceColumn(),
        statusId: issues.statusId,
      })
      .from(specVersions)
      .innerJoin(
        issues,
        and(
          eq(specVersions.issueId, issues.id),
          eq(specVersions.number, issues.specVersion),
        ),
      )
      .where(
        and(...base, ...plan.specs, eq(specVersions.projectId, project.id)),
      )
      .orderBy(desc(specVersions.createdAt), desc(specVersions.id));
    const versionOf = new Map(versions.map((v) => [v.id, v]));
    const rows: Array<
      (typeof versions)[number] & { path: string; fileId: number }
    > = [];
    for (
      let at = 0;
      at < versions.length && rows.length < CANDIDATES_PER_DOMAIN;
      at += VERSIONS_AT_ONCE
    ) {
      if (at > 0) await turn();
      const ids = versions.slice(at, at + VERSIONS_AT_ONCE).map((v) => v.id);
      const files = await db
        .select({
          path: specVersionFiles.path,
          fileId: specVersionFiles.id,
          versionId: specVersionFiles.versionId,
        })
        .from(specVersionFiles)
        .where(
          and(
            inArray(specVersionFiles.versionId, ids),
            allTermsMatch(
              terms,
              [specVersionFiles.path, specVersionFiles.body],
              false,
            ),
          ),
        );
      const place = new Map(ids.map((id, nth) => [id, nth]));
      files.sort(
        (a, b) =>
          (place.get(a.versionId) as number) -
            (place.get(b.versionId) as number) || b.fileId - a.fileId,
      );
      for (const { versionId, ...file } of files) {
        const version = versionOf.get(versionId) as (typeof versions)[number];
        rows.push({ ...version, ...file });
      }
    }
    for (const row of rows.slice(0, CANDIDATES_PER_DOMAIN)) {
      const inPath = matchRanges(row.path, terms).length > 0;
      candidates.push({
        kind: "spec",
        issue: {
          number: row.number,
          title: row.title,
          body_preview: previewOf(row.title, row.previewSource),
          status: statusOf(row.statusId),
        },
        comment_id: null,
        spec_path: row.path,
        field: inPath ? "path" : "body",
        text: inPath ? row.path : { fileId: row.fileId },
        hidden: false,
        created_at: row.createdAt.toISOString(),
        spec_version: row.versionNumber,
        updated_at: row.createdAt.toISOString(),
        weight: WEIGHT.spec,
        authorId: row.authorId,
        writer: { from: "row", agentContext: row.agentContext ?? null },
      });
    }
  }

  // Weight first, recency second — no term frequency and no ts_rank. At this
  // corpus size a scoring function nobody can predict buys nothing over a
  // rule the reader can state in one sentence.
  candidates.sort(
    (a, b) =>
      b.weight - a.weight ||
      Date.parse(b.updated_at) - Date.parse(a.updated_at) ||
      a.issue.number - b.issue.number,
  );

  const page = candidates.slice(query.offset, query.offset + query.limit);
  return {
    items: await attributeHits(ctx, db, project.id, page, terms),
    // True only within the candidate window; past it the answer is "there
    // were more than we ranked", which reads the same to a paginator.
    has_more: candidates.length > query.offset + query.limit,
    diagnostics,
  };
}
