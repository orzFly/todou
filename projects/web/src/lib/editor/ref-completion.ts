import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  closeCompletion,
  completionStatus,
  selectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { type Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { inCodeContext } from "@orz/ui-codemirror/extensions/code-context";
import { completionWith } from "@orz/ui-codemirror/extensions/completion";
import { applyWithSpace } from "@orz/ui-codemirror/extensions/completion-space";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { enumLookup, type IssueListItem } from "@todou/shared";
import { useMemo } from "react";
import {
  issueCompletionQuery,
  issueCompletionSearchQuery,
} from "@/api/issues.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "@/api/references.ts";
import { searchIssueRefQuery as issueRefQuery } from "@/api/search-refs.ts";
import { issueTitleText } from "@/components/shared/issue-title.tsx";
import {
  faceOption,
  faceOptionClass,
  statusTargetOption,
} from "@/lib/editor/face-completion.tsx";
import {
  issueIconOption,
  issueOptionClass,
  issueRefColumn,
  issueRowTheme,
  issueStatusOption,
  withIssue,
} from "@/lib/editor/issue-completion.tsx";
import { mentionCompletionSource } from "@/lib/editor/mention-completion.ts";
import {
  projectIconOption,
  projectOptionClass,
  withProject,
} from "@/lib/editor/project-completion.tsx";
import {
  userAvatarOption,
  userOptionClass,
} from "@/lib/editor/user-completion.tsx";
import {
  type ProjectRefOption,
  projectSpellings,
} from "@/lib/project-spellings.ts";
import {
  MIN_PROJECT_QUERY,
  projectTriggerAt,
  rankCandidates,
  refTriggerAt,
} from "@/lib/ref-completion.ts";

/**
 * Issue-reference completion (T-161) for every markdown surface. Input
 * assistance only: it inserts nothing the T-150 grammar would not have
 * understood typed by hand, so what the panel produces is exactly what the
 * renderer links and the server records a `referenced` event for.
 */

/**
 * One row per project, offered against the bare word, the way
 * `projectRefSource` offers them in the search box: the best spelling the
 * typed text is a prefix of, matched without regard to case, and nothing
 * completed to itself.
 */
function projectOptions(pool: ProjectRefOption[], typed: string): Completion[] {
  const lower = typed.toLowerCase();
  const options: Completion[] = [];
  for (const project of pool) {
    const spelling = project.spellings.find(
      (candidate) =>
        candidate.toLowerCase().startsWith(lower) &&
        candidate.toLowerCase() !== lower,
    );
    if (spelling === undefined) continue;
    options.push(
      withProject(
        {
          label: spelling,
          detail: project.name,
          type: "project-ref",
          apply: (view, _completion, from, to) => {
            view.dispatch({
              changes: { from, to, insert: spelling },
              selection: { anchor: from + spelling.length },
            });
            // A project is half a reference. Reopening the panel on the spot
            // is what carries `mir` Tab `1` through to mirror#1 in one run.
            startCompletion(view);
          },
        },
        project,
      ),
    );
  }
  return options;
}

const MAX_OPTIONS = 20;

function toOption(anchor: string, item: IssueListItem): Completion {
  const spelling = `${anchor}${item.number}`;
  return withIssue(
    {
      label: spelling,
      detail: issueTitleText(item),
      type: enumLookup(
        { closed: "issue-closed", open: "issue-open" },
        item.status.category,
        () => "issue-unknown",
        "status category",
      ),
      // The chosen spelling survives, followed by a pending separator space.
      apply: applyWithSpace(spelling),
    },
    item,
  );
}

/**
 * A CompletionSource for issue references, reading its inputs through the
 * query cache so it can live in a plain extension rather than a component.
 * All three lookups carry a 60s staleTime, so after the first keystroke this
 * is a cache read.
 *
 * `current` is the card the editor sits on. It is the one being worked on,
 * so the recency order puts it first, where it is the least likely target
 * (T-865); it is left out unless its own number is typed in full, when it
 * leads as any exact number does and Enter cannot swap it for a card whose
 * number merely starts with it.
 */
export function refCompletionSource(
  slug: string,
  queryClient: QueryClient,
  current?: number,
): CompletionSource {
  return async (
    context: CompletionContext,
  ): Promise<CompletionResult | null> => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const word = projectTriggerAt(before);
    // PERF: this reject has to stay ahead of every await. A bare word can
    // open the panel now, so English prose reaches the cache reads on every
    // keystroke; Chinese prose yields no word and stops on this line.
    if (word === null && !/[#/-]/.test(before)) return null;
    if (inCodeContext(syntaxTree(context.state), context.pos)) return null;

    const inputs = await Promise.all([
      queryClient.fetchQuery(referenceConfigQuery(slug)).catch(() => null),
      queryClient.fetchQuery(referenceDirectoryQuery).catch(() => null),
      queryClient.fetchQuery(projectsQuery).catch(() => null),
    ]);
    const [config, directory, projects] = inputs;
    if (config === null || context.aborted) return null;

    const found = refTriggerAt(before, {
      slug,
      prefix: config.format.prefix,
      autolinks: config.autolinks,
      readableSlugs: projects?.map((p) => p.slug) ?? [],
      // No directory (a server predating T-150, or one that could not be
      // read) means bare and qualified foreign forms never resolve — the
      // renderer's rule exactly.
      directory: directory ?? null,
    });
    // The project level runs only where no shape matched: once one has, the
    // reader has already said which project they mean.
    if (found === null) {
      if (word === null || word.typed.length < MIN_PROJECT_QUERY) return null;
      const options = projectOptions(
        projectSpellings(projects ?? undefined, directory),
        word.typed,
      );
      if (options.length === 0) return null;
      return { from: line.from + word.at, filter: false, options };
    }

    const page = await queryClient
      .fetchQuery(issueCompletionQuery(found.slug))
      .catch(() => null);
    if (page === null || context.aborted) return null;
    const items = rankCandidates(page.items, found.query);
    const seen = new Set(items.map((item) => item.number));

    // A number past the recent window still has to be completable, and a
    // word deserves a real search: neither is in the cached page.
    if (/^[0-9]+$/.test(found.query)) {
      const asked = Number(found.query);
      const exact = await queryClient
        .fetchQuery(issueRefQuery(found.slug, asked))
        .catch(() => null);
      if (context.aborted) return null;
      // The number asked for, not the one the lookup came back with: a moved
      // card answers from its new home, and the option is spelled against the
      // project asked, where that number names a different card or none. The
      // written form stays resolvable because the resolve pass follows the
      // move when it stores the link.
      if (exact !== null && !seen.has(asked)) {
        items.unshift({ ...exact, number: asked });
      }
    } else if (found.query.length >= 2) {
      const hits = await queryClient
        .fetchQuery(issueCompletionSearchQuery(found.slug, found.query))
        .catch(() => null);
      if (context.aborted) return null;
      for (const item of hits?.items ?? []) {
        if (!seen.has(item.number)) {
          seen.add(item.number);
          items.push(item);
        }
      }
    }
    const typedCurrent =
      /^[0-9]+$/.test(found.query) && Number(found.query) === current;
    const offered =
      current !== undefined && found.slug === slug && !typedCurrent
        ? items.filter((item) => item.number !== current)
        : items;
    if (offered.length === 0) return null;

    return {
      from: line.from + found.at,
      // Ranking and filtering already happened, against the grammar and a
      // server search; CodeMirror's fuzzy filter would drop the search hits,
      // whose numbers look nothing like the words that found them.
      filter: false,
      options: offered
        .slice(0, MAX_OPTIONS)
        .map((item) => toOption(found.anchor, item)),
    };
  };
}

/**
 * The project panel opens on a bare word, so a sentence that ends in one
 * (`…and the mirror`) has a panel open when Enter comes: Enter there is the
 * end of the line, and only Tab or a click takes the project. Every other
 * panel, one a `#`, a prefix or a slug opened, still takes its row on Enter.
 *
 * Ahead of `completionWith`, whose keymap is at the same precedence: the one
 * that comes first runs first. With the panel closed, the key goes on to the
 * editor's own Enter.
 */
const projectPanelEnter = Prec.highest(
  keymap.of([
    {
      key: "Enter",
      run: (view) => {
        if (
          completionStatus(view.state) === "active" &&
          selectedCompletion(view.state)?.type === "project-ref"
        ) {
          closeCompletion(view);
        }
        return false;
      },
    },
  ]),
);

/**
 * CodeMirror closes an open panel as the box is left, but one still waiting
 * for its answer opened all the same, off screen on iOS, and took the next
 * Enter for a row nobody had seen (T-1254). After the event, by which time a
 * focus that only passed through is back.
 */
const leftWaiting = EditorView.domEventObservers({
  blur: (_event, view) => {
    setTimeout(() => {
      if (!view.hasFocus && completionStatus(view.state) === "pending") {
        closeCompletion(view);
      }
    });
  },
});

/**
 * The completion panel of a todou editor: orz's `completionWith` over
 * `sources`, with a person, a project, a card, a status and a label drawn as
 * the rest of the app draws them. One per surface: a second would install a
 * second panel that competes with the first for the same keys.
 */
export function editorCompletion(
  sources: CompletionSource[],
  /**
   * Draws avatars on rows that name a person, and icons on rows that name a
   * project; without it they go bare.
   */
  queryClient?: QueryClient,
): Extension {
  return [
    projectPanelEnter,
    leftWaiting,
    completionWith(sources, {
      optionClass: (completion) =>
        userOptionClass(completion) ||
        projectOptionClass(completion) ||
        faceOptionClass(completion) ||
        issueOptionClass(completion),
      addToOptions: [
        faceOption(),
        statusTargetOption(),
        issueIconOption(),
        issueStatusOption(),
        ...(queryClient === undefined
          ? []
          : [userAvatarOption(queryClient), projectIconOption(queryClient)]),
      ],
    }),
    issueRowTheme,
    issueRefColumn,
  ];
}

/**
 * Reference completion for a markdown surface, memoized — the editor
 * reconfigures its extension compartment whenever this identity changes, and
 * a reconfigure mid-typing would close the open panel. `current` is the card
 * the surface belongs to, as `refCompletionSource` takes it.
 */
export function useRefCompletion(slug: string, current?: number): Extension {
  const queryClient = useQueryClient();
  return useMemo(
    () =>
      editorCompletion(
        [
          refCompletionSource(slug, queryClient, current),
          mentionCompletionSource(slug, queryClient),
        ],
        queryClient,
      ),
    [slug, queryClient, current],
  );
}
