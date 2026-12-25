import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import {
  DEFAULT_REFERENCE_CONFIG,
  type Project,
  type ReferenceConfig,
  type ReferenceDirectory,
  type ResolvedRef,
  refToken,
} from "@todou/shared";
import { api, projectQuery } from "@/api/queries.ts";
import type { RefConfig } from "@/lib/issue-refs.ts";

export const referenceConfigQuery = (slug: string) =>
  queryOptions({
    queryKey: ["reference-config", slug],
    queryFn: async (): Promise<ReferenceConfig> => {
      try {
        return await api.getReferenceConfig(slug);
      } catch (error) {
        // Servers predating T-80 have no endpoint; degrade to the
        // built-in behaviour instead of breaking every markdown view.
        if ((error as { status?: number }).status === 404)
          return DEFAULT_REFERENCE_CONFIG;
        throw error;
      }
    },
    // Refs are decoration; trade freshness for fewer refetch bursts.
    staleTime: 60_000,
  });

/**
 * Where the deployment says one `PREFIX-N` points (T-288); null = it will
 * not say, which is the same as there being no such card.
 *
 * 404 covers every reason at once by design — nobody holds the prefix, it
 * has several holders, no card sits at that number, or the card is not this
 * viewer's to read — so there is nothing to tell apart here either.
 */
export const resolveRefQuery = (ref: string) =>
  queryOptions({
    queryKey: ["resolve-ref", ref],
    queryFn: async (): Promise<ResolvedRef | null> => {
      try {
        return await api.resolveRef(ref);
      } catch (error) {
        // A server predating T-288 has no such route, which reads the same:
        // no answer, so no row.
        if ((error as { status?: number }).status === 404) return null;
        throw error;
      }
    },
    staleTime: 60_000,
  });

export const referenceDirectoryQuery = queryOptions({
  queryKey: ["reference-directory"],
  queryFn: async (): Promise<ReferenceDirectory | null> => {
    try {
      return await api.getReferenceDirectory();
    } catch (error) {
      // Servers predating T-150 have no endpoint; without a directory
      // nothing foreign resolves, and this project's own forms carry on.
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    }
  },
  staleTime: 60_000,
});

/**
 * What a project's prefix is said to be: its reference settings once they
 * are read, and until then `known`, the prefix that came with the rows being
 * drawn, or the one the project itself came with (T-1091). Undefined while
 * none of the three has said, where null is a project that has no prefix.
 */
function prefixFrom(
  config: ReferenceConfig | undefined,
  known: string | null | undefined,
  project: Project | undefined,
): string | null | undefined {
  if (config !== undefined) return config.format.prefix;
  return known !== undefined ? known : project?.ref_prefix;
}

/** The project where some page has read it; never a request of its own. */
const cachedProject = (slug: string) => ({
  ...projectQuery(slug),
  enabled: false,
});

function useSaidPrefix(
  slug: string | undefined,
  known?: string | null,
): string | null | undefined {
  const config = useQuery({
    ...referenceConfigQuery(slug ?? ""),
    enabled: slug !== undefined,
  });
  const project = useQuery(cachedProject(slug ?? ""));
  return prefixFrom(config.data, known, project.data);
}

/**
 * The project's current reference prefix, for UI-spelled ref strings
 * (headings, list rows, document titles). null while nothing has said what
 * it is — the spelling briefly degrades to "#N", never blocks. A list whose
 * own answer carries the prefix hands it over as `known`, and its refs are
 * written once.
 */
export function useRefPrefix(
  slug: string | undefined,
  known?: string | null,
): string | null {
  return useSaidPrefix(slug, known) ?? null;
}

/**
 * The same for several projects at once, each with what is `known` of it.
 * Undefined until every one of them has been said, for a width that a
 * missing prefix would make too narrow.
 */
export function useRefPrefixes(
  known: ReadonlyMap<string, string | null | undefined>,
): Map<string, string | null> | undefined {
  const slugs = [...known.keys()];
  const configs = useQueries({ queries: slugs.map(referenceConfigQuery) });
  const projects = useQueries({ queries: slugs.map(cachedProject) });
  const said = new Map<string, string | null>();
  for (const [i, slug] of slugs.entries()) {
    const prefix = prefixFrom(
      configs[i]?.data,
      known.get(slug),
      projects[i]?.data,
    );
    if (prefix === undefined) return undefined;
    said.set(slug, prefix);
  }
  return said;
}

/**
 * How this project's issue references are written, as text to show: `ALP-N`
 * under a prefix, `#N` without one. Null until something has said which,
 * which `useRefPrefix` cannot tell from having no prefix, so that nothing
 * shows `#N` before turning into `ALP-N`.
 */
export function useRefSpelling(slug: string): string | null {
  const prefix = useSaidPrefix(slug);
  return prefix === undefined ? null : `${refToken(prefix)}N`;
}

/** What the cross-project half of the grammar needs from the viewer's session. */
export type CrossRefInputs = {
  /** Slugs the viewer can read; a qualified form naming anything else stays literal. */
  slugs: string[];
  directory: ReferenceDirectory;
};

/**
 * Tokenizer config as of now: the project's current format and its current
 * autolink rules.
 *
 * There is no content date any more (T-266). A reference is resolved when it
 * is submitted, so the only text a tokenizer still runs over is a draft
 * nobody has saved — and a draft is being written at this instant, under
 * this project. Omitting `cross` leaves the cross-project grammar off, which
 * is what UI-spelled strings want: they are never user prose.
 */
export function refConfigFor(
  config: ReferenceConfig | undefined,
  cross?: CrossRefInputs,
): RefConfig {
  const base = {
    internalPrefix: config?.format.prefix ?? null,
    autolinks: config?.autolinks ?? [],
  };
  if (cross === undefined) return base;
  return {
    ...base,
    cross: {
      slugs: cross.slugs,
      directory: cross.directory,
      // Absent on a pre-T-156 server, and an empty list resolves exactly
      // like no history at all.
      slugEntries: cross.directory.slug_entries ?? [],
    },
  };
}
