import { type QueryClient, useQuery } from "@tanstack/react-query";
import {
  formatRef,
  type IssueListItem,
  isHidden,
  parseRefLocator,
  type ReferenceConfig,
  type ReferenceDirectory,
  type ResolvedRef,
} from "@todou/shared";
import { useMemo } from "react";
import { recentOpenIssuesQuery } from "@/api/issues.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
  resolveRefQuery,
} from "@/api/references.ts";
import {
  confirmedSearchComment,
  fetchSearchRef,
  locatedCommentRef,
  searchRefPending,
  searchRefState,
} from "@/api/search-comment-target.ts";
import {
  searchCommentLocationQuery as commentLocationQuery,
  searchCommentRefQuery as commentRefQuery,
  searchIssueRefQuery as issueRefQuery,
} from "@/api/search-refs.ts";
import type { Byline } from "@/components/search/byline.tsx";
import { qualifiedRefSpelling } from "@/lib/issue-refs.ts";
import { projectSpellings } from "@/lib/project-spellings.ts";
import {
  couldBeRef,
  couldNameProject,
  foldRefSpelling,
  type JumpCandidate,
  type JumpContext,
  type JumpHome,
  refJumpCandidates,
} from "@/lib/ref-jump.ts";

/**
 * The other half of T-215: `refJumpCandidates` says which card a query
 * names, this says whether that card is there and how to spell it. Every
 * lookup is one <IssueLink> already makes, so a query the reader has
 * already seen resolved costs nothing.
 *
 * One deliberate difference from <IssueLink>: a failed lookup drops the
 * row even within this project. A ref in prose keeps its link through a
 * blip because hiding it would change what the sentence says; a jump offer
 * is optional, so it disappears and Enter searches as it always did.
 */

/** Where a card candidate points, once every lookup it needs has landed. */
export type JumpTarget = { slug: string; number: number; commentId?: number };

/** A candidate that names a card, as opposed to an external link. */
export type JumpCardCandidate = Extract<
  JumpCandidate,
  { kind: "issue" | "comment" }
>;

export type JumpRow =
  /** A card is named and still being looked up; nothing to show yet but a placeholder. */
  | { kind: "issue"; state: "pending"; candidate: JumpCardCandidate }
  | {
      kind: "issue";
      state: "ready";
      slug: string;
      number: number;
      commentId?: number;
      spelled: string;
      /**
       * The prefix `spelled` was written with, so a row can take the spelling
       * apart again and shrink the slug and the prefix inside it (T-446).
       * `null` is a project that writes none, which spells `slug#number`.
       */
      prefix: string | null;
      item: IssueListItem;
      /**
       * Who wrote the comment a row points at, and whether it is hidden:
       * hidden comments are still found by id, and the timeline folds them.
       */
      commentBy: (Byline & { hidden: boolean }) | null;
      crossProject: boolean;
    }
  /**
   * A project's home page, for a query that names the project and stops
   * there (T-263). No state: the name comes from a list the box has already
   * read, so this row is either there at once or not at all.
   */
  | {
      kind: "project";
      slug: string;
      spelled: string;
      name: string;
      icon_url: string | null;
      prefix: string | null;
    }
  | { kind: "external"; href: string; text: string; host: string };

/** `checkQualifiedPrefix`'s rule (T-214): what the project writes now, or ever wrote. */
function writesPrefix(config: ReferenceConfig, prefix: string): boolean {
  return (
    config.format.prefix === prefix ||
    config.format.history.some((change) => change.prefix === prefix)
  );
}

const isCard = (candidate: JumpCandidate): candidate is JumpCardCandidate =>
  candidate.kind === "issue" || candidate.kind === "comment";

/**
 * The query as a bare `PREFIX-N`, which is the one shape the resolve
 * endpoint takes — and the one shape `refJumpCandidates` can miss for a
 * reason other than the card not being there (T-288): the directory it
 * judges by is trimmed to the projects this viewer may read, while a prefix
 * belongs to whoever holds it deployment-wide.
 *
 * Folded first, exactly as the candidates are: this rung is only reached
 * when nothing resolved as written, which is where folding was always the
 * fallback.
 */
function barePrefixedRef(q: string): string | null {
  const text = foldRefSpelling(q.trim());
  return parseRefLocator(text)?.kind === "prefixed" ? text : null;
}

/** The endpoint's answer as a candidate; `at` is readable by construction. */
const candidateOf = (resolved: ResolvedRef): JumpCardCandidate => ({
  kind: "issue",
  slug: resolved.at.slug,
  number: resolved.at.number,
});

const homeOf = (slug: string, config: ReferenceConfig): JumpHome => ({
  slug,
  prefix: config.format.prefix,
  autolinks: config.autolinks,
});

function jumpContext(
  home: JumpHome | null,
  directory: ReferenceDirectory | null,
  projects: readonly { slug: string }[],
): JumpContext {
  return {
    home,
    readableSlugs: projects.map((project) => project.slug),
    directory,
    origin: window.location.origin,
  };
}

/**
 * `home` is the project the box belongs to, or null for the box outside
 * every project (T-810), which has no format of its own to wait for and
 * spells every card it offers with the card's project.
 */
export function useJumpRows(home: string | null, q: string): JumpRow[] {
  // The box is mounted on every project page. Until someone types in it
  // there is no question to answer, so it asks nothing.
  const asked = q.trim() !== "";
  const config = useQuery({
    ...referenceConfigQuery(home ?? ""),
    enabled: asked && home !== null,
  });
  const directory = useQuery({ ...referenceDirectoryQuery, enabled: asked });
  const projects = useQuery({ ...projectsQuery, enabled: asked });

  const prefix = config.data?.format.prefix ?? null;
  // Reading a query against half its context would resolve foreign
  // spellings as this project's own for one render.
  const context = useMemo(() => {
    if (directory.data === undefined || projects.data === undefined) {
      return null;
    }
    if (home === null) return jumpContext(null, directory.data, projects.data);
    if (config.data === undefined) return null;
    return jumpContext(
      homeOf(home, config.data),
      directory.data,
      projects.data,
    );
  }, [home, config.data, directory.data, projects.data]);
  const candidates = useMemo(
    () => (context === null ? [] : refJumpCandidates(q, context)),
    [q, context],
  );
  const projectRefs = useMemo(
    () => projectSpellings(projects.data, directory.data),
    [projects.data, directory.data],
  );

  const direct = candidates.find(isCard);
  // Asked only once the context has landed, and only when it settled
  // nothing: otherwise every ref typed here — including this project's own
  // — would spend a request before the directory got a chance to answer.
  const settled = context !== null;
  const unresolved =
    settled && direct === undefined ? barePrefixedRef(q) : null;
  const resolved = useQuery({
    ...resolveRefQuery(unresolved ?? ""),
    enabled: unresolved !== null,
  });
  // No placeholder row while that is in flight: until it answers, whether
  // there is a card at all is exactly what is unknown. Enter does not race
  // it — `jumpDestinationPromise` runs the same rung from the query string.
  const card: JumpCardCandidate | undefined =
    direct ?? (resolved.data == null ? undefined : candidateOf(resolved.data));
  const writtenPrefix = card?.kind === "issue" ? card.writtenPrefix : undefined;

  // A bare `#comment-M` names no card, so which one carries it is the
  // first question rather than the last.
  const located = useQuery({
    ...commentLocationQuery(
      card?.slug ?? home ?? "",
      card?.kind === "comment" ? card.commentId : 0,
    ),
    enabled: card?.kind === "comment",
  });
  const locatedNote = locatedCommentRef(card?.slug ?? home ?? "", located.data);
  const isComment = card?.commentId !== undefined;

  const target: JumpTarget | null =
    card === undefined
      ? null
      : card.kind === "issue"
        ? {
            slug: card.slug,
            number: card.number,
            ...(card.commentId === undefined
              ? {}
              : { commentId: card.commentId }),
          }
        : (locatedNote?.at ?? null);

  const targetConfig = useQuery({
    ...referenceConfigQuery(target?.slug ?? home ?? ""),
    enabled: target !== null,
  });
  const prefixOk =
    writtenPrefix === undefined ||
    (targetConfig.data !== undefined &&
      writesPrefix(targetConfig.data, writtenPrefix));

  const issue = useQuery({
    ...issueRefQuery(target?.slug ?? home ?? "", target?.number ?? 0),
    enabled: target !== null && prefixOk,
  });
  // The reader typed an address; the row is about the card behind it. Once
  // the lookup says the card moved, the row names where it is now — and so
  // does Enter, which then spends no redirect getting there.
  const shown = issue.data?.at ?? target;
  const shownConfig = useQuery({
    ...referenceConfigQuery(shown?.slug ?? home ?? ""),
    // Same key as targetConfig for a card that never moved, so the common
    // case costs no second request.
    enabled: shown !== null,
  });
  const noteQuery = useQuery({
    ...commentRefQuery(
      target?.slug ?? home ?? "",
      target?.number ?? 0,
      target?.commentId ?? 0,
    ),
    enabled:
      card?.kind === "issue" &&
      target !== null &&
      prefixOk &&
      target.commentId !== undefined,
  });
  // A bare location is already a full authorized comment. Keeping its query
  // state also keeps the original authorization time and periodic refresh.
  const note =
    card?.kind === "comment" ? { ...located, data: locatedNote } : noteQuery;
  const commentTarget =
    isComment && target !== null
      ? confirmedSearchComment(target, issue, note)
      : null;

  // One pending state for the whole chain: a row that appeared, then grew
  // a title, then a comment note would rearrange the list under the
  // reader's Enter.
  const pending =
    (card !== undefined &&
      ((card.kind === "comment" && located.isPending) ||
        (target !== null &&
          (targetConfig.isPending ||
            (prefixOk &&
              (issue.isPending ||
                shownConfig.isPending ||
                (target.commentId !== undefined && note.isPending))))))) ||
    (isComment &&
      ((card?.kind === "comment" && searchRefPending(located)) ||
        (target !== null &&
          prefixOk &&
          (searchRefPending(issue) || searchRefPending(note)))));

  // Whichever project the row ended up naming writes the prefix: the card may
  // have moved, and a moved card is spelled where it lives now.
  const shownPrefix =
    shown === null || shown.slug === home
      ? prefix
      : (shownConfig.data?.format.prefix ?? null);
  const spelled =
    shown === null
      ? ""
      : shown.slug === home
        ? formatRef(shownPrefix, shown.number)
        : qualifiedRefSpelling(shown.slug, shownPrefix, shown.number);

  const rows: JumpRow[] = [];
  if (card !== undefined) {
    if (pending) {
      rows.push({ kind: "issue", state: "pending", candidate: card });
    } else if (
      target !== null &&
      shown !== null &&
      prefixOk &&
      issue.data != null &&
      (!isComment || commentTarget !== null)
    ) {
      rows.push({
        kind: "issue",
        state: "ready",
        slug: shown.slug,
        number: shown.number,
        ...(commentTarget === null
          ? {}
          : { commentId: commentTarget.commentId }),
        spelled:
          commentTarget === null
            ? spelled
            : `${spelled}#comment-${commentTarget.commentId}`,
        prefix: shownPrefix,
        item: issue.data,
        commentBy:
          commentTarget !== null && note.data
            ? {
                author: note.data.author,
                context: note.data.agent_context ?? null,
                at: note.data.created_at,
                hidden: isHidden(note.data),
              }
            : null,
        crossProject: shown.slug !== home,
      });
    }
  }
  for (const candidate of candidates) {
    if (candidate.kind === "project") {
      const project = projects.data?.find(
        (project) => project.slug === candidate.slug,
      );
      const projectRef = projectRefs.find(
        (project) => project.slug === candidate.slug,
      );
      rows.push({
        kind: "project",
        slug: candidate.slug,
        // What the reader typed, in the spelling the project actually has:
        // `MIRROR/` is offered back as `mirror/`.
        spelled: foldRefSpelling(q.trim()),
        icon_url: project?.icon_url ?? null,
        prefix: projectRef?.prefix ?? null,
        name: project?.name ?? candidate.slug,
      });
    }
    if (candidate.kind === "external") {
      rows.push({
        kind: "external",
        href: candidate.href,
        text: candidate.text,
        // The template is checked for http(s) when it is written, so this
        // cannot throw (AutolinkUrlTemplate).
        host: new URL(candidate.href).host,
      });
    }
  }
  return rows;
}

/** How many of a project's cards the box shows beneath its home row. */
export const PROJECT_PEEK = 5;

/** One card of the peek, spelled so it can be typed back into the box. */
export type ProjectPeekRow = {
  kind: "project-issue";
  slug: string;
  number: number;
  spelled: string;
  item: IssueListItem;
};

/**
 * What a project named without a number is working on (T-263). Naming a
 * project is a weaker intention than naming a card — the reader may be on
 * their way to one and not remember its number — so the home row comes with
 * the few cards that moved most recently.
 *
 * Open only, and never a placeholder: these are an offer beside the one the
 * reader actually made, and a skeleton for them would push the home row
 * around while they are reading it. They appear when they arrive.
 *
 * Takes the home row rather than its slug, because the cards are spelled by
 * carrying that row's spelling on rather than by looking a format up.
 */
export function useProjectPeek(
  named: { slug: string; spelled: string } | null,
): ProjectPeekRow[] {
  const target = named?.slug ?? null;
  // The home row's own spelling, which is the query folded to the case the
  // project actually has.
  const typed = named?.spelled ?? "";
  const issues = useQuery({
    ...recentOpenIssuesQuery(target ?? "", PROJECT_PEEK),
    enabled: target !== null,
  });
  const items = issues.data?.items;
  return useMemo(() => {
    if (target === null || items === undefined) return [];
    return items.slice(0, PROJECT_PEEK).map(
      (item): ProjectPeekRow => ({
        kind: "project-issue",
        slug: target,
        number: item.number,
        // The reader's own spelling continued: `accel/` gives `accel/1` and
        // `ACC-` gives `ACC-1`, which is the next thing they were going to
        // type and no longer repeats the home row sitting directly above.
        //
        // Safe in every shape that reaches here, because a home row only
        // exists for four of them: the three slug-qualified ones name their
        // project in the grammar itself, and the bare `P-` came out of the
        // same uncontested claim `resolveClaim` reads back. So none of these
        // can be read as a card of the project being searched — which is why
        // the qualified spelling was chosen in the first place.
        spelled: `${typed}${item.number}`,
        item,
      }),
    );
  }, [target, typed, items]);
}

/** `barePrefixedRef` resolved through the server, or nothing. */
async function resolvedCard(
  client: QueryClient,
  q: string,
): Promise<JumpCardCandidate | undefined> {
  const ref = barePrefixedRef(q);
  if (ref === null) return undefined;
  const resolved = await client
    .fetchQuery(resolveRefQuery(ref))
    .catch(() => null);
  return resolved === null ? undefined : candidateOf(resolved);
}

/** Comment candidates need the same full confirmation as their visible row. */
async function commentCardPromise(
  client: QueryClient,
  candidate: JumpCardCandidate,
): Promise<JumpTarget | null> {
  if (candidate.commentId === undefined) return null;
  const locationOptions = commentLocationQuery(
    candidate.slug,
    candidate.commentId,
  );
  if (candidate.kind === "comment") {
    await fetchSearchRef(client, locationOptions);
  }
  const located = searchRefState(client, locationOptions);
  const locatedNote = locatedCommentRef(candidate.slug, located.data);
  const target = candidate.kind === "issue" ? candidate : locatedNote?.at;
  if (target == null) return null;

  const issueOptions = issueRefQuery(target.slug, target.number);
  const noteOptions = commentRefQuery(
    target.slug,
    target.number,
    target.commentId ?? candidate.commentId,
  );
  await Promise.all([
    fetchSearchRef(client, issueOptions),
    ...(candidate.kind === "issue"
      ? [fetchSearchRef(client, noteOptions)]
      : []),
  ]);
  // Every await can outlive another authorization or receive an invalidation.
  // Read all participating queries again immediately before returning.
  const currentLocation = searchRefState(client, locationOptions);
  const note =
    candidate.kind === "comment"
      ? {
          ...currentLocation,
          data: locatedCommentRef(candidate.slug, currentLocation.data),
        }
      : searchRefState(client, noteOptions);
  return confirmedSearchComment(
    target,
    searchRefState(client, issueOptions),
    note,
  );
}

async function cardPromise(
  client: QueryClient,
  candidate: JumpCardCandidate,
): Promise<JumpTarget | null> {
  try {
    const writtenPrefix =
      candidate.kind === "issue" ? candidate.writtenPrefix : undefined;
    if (writtenPrefix !== undefined) {
      const config = await client.fetchQuery(
        referenceConfigQuery(candidate.slug),
      );
      if (!writesPrefix(config, writtenPrefix)) return null;
    }
    if (candidate.commentId !== undefined) {
      return await commentCardPromise(client, candidate);
    }
    if (candidate.kind !== "issue") return null;
    const number = candidate.number;

    const item = await client.fetchQuery(issueRefQuery(candidate.slug, number));
    if (item === null) return null;
    // Enter and the row are two paths to one answer; a moved card has to
    // come out of both as the address it lives at today.
    const at = item.at ?? { slug: candidate.slug, number };
    return {
      slug: at.slug,
      number: at.number,
      ...(candidate.commentId === undefined
        ? {}
        : { commentId: candidate.commentId }),
    };
  } catch {
    // Unreadable project, deleted comment, network — all "no such card",
    // which is the same answer the row gives.
    return null;
  }
}

/** Where Enter goes; null = nowhere in particular, so search for the text. */
export type JumpDestination =
  | { kind: "issue"; target: JumpTarget }
  | { kind: "project"; slug: string }
  | { kind: "external"; href: string };

/**
 * The whole ladder as a promise, run from the query string rather than from
 * the rows — because the rows can be empty for two different reasons and
 * Enter must not confuse them. The box asks nothing until it is typed in,
 * so on the very first keystroke "not resolved yet" looks exactly like "not
 * a reference", and reading it as the latter would send a pasted ref to the
 * results page whenever the reader is faster than the network.
 *
 * `fetchQuery` joins a request already in flight rather than starting a
 * second one, so the answer is the same one the row is about to show.
 * `home` is `useJumpRows`'s.
 */
export async function jumpDestinationPromise(
  client: QueryClient,
  home: string | null,
  q: string,
): Promise<JumpDestination | null> {
  // Two gates, because the shapes are two: a card ends in digits, a project
  // named on its own ends in the separator that would have preceded them.
  if (!couldBeRef(q) && !couldNameProject(q)) return null;
  const [config, directory, projects] = await Promise.all([
    home === null
      ? null
      : client.fetchQuery(referenceConfigQuery(home)).catch(() => null),
    client.fetchQuery(referenceDirectoryQuery).catch(() => null),
    client.fetchQuery(projectsQuery).catch(() => null),
  ]);
  if ((home !== null && config === null) || projects === null) return null;

  const candidates = refJumpCandidates(
    q,
    // A directory that cannot be read is one that resolves nothing, which
    // is the renderer's degradation too.
    jumpContext(
      home === null || config === null ? null : homeOf(home, config),
      directory,
      projects,
    ),
  );
  // A project needs no lookup at all: the candidate only exists because the
  // directory already resolved it, so Enter does not wait on a round trip.
  const project = candidates.find((candidate) => candidate.kind === "project");
  if (project?.kind === "project")
    return { kind: "project", slug: project.slug };

  // The same rung the rows take, run here too: Enter in the same beat as
  // the paste has to reach where the row would have gone.
  const card = candidates.find(isCard) ?? (await resolvedCard(client, q));
  if (card !== undefined) {
    const target = await cardPromise(client, card);
    if (target !== null) return { kind: "issue", target };
  }
  // No card, so this is the destination the default highlight would have
  // picked without one.
  const external = candidates.find(
    (candidate) => candidate.kind === "external",
  );
  return external === undefined || external.kind !== "external"
    ? null
    : { kind: "external", href: external.href };
}
