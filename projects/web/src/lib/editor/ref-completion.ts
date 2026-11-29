import {
  acceptCompletion,
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  startCompletion,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { type Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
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
import { inCodeContext } from "@/lib/editor/code-context.ts";
import {
  applyWithSpace,
  spaceAfterAccept,
} from "@/lib/editor/completion-space.ts";
import { faceOption, faceOptionClass } from "@/lib/editor/face-completion.tsx";
import { mentionCompletionSource } from "@/lib/editor/mention-completion.ts";
import {
  projectIconOption,
  projectOptionClass,
  withProject,
} from "@/lib/editor/project-completion.tsx";
import {
  snippetFieldKeys,
  tagCompletionSource,
} from "@/lib/editor/tag-completion.ts";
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
  return {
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
  };
}

/**
 * A CompletionSource for issue references, reading its inputs through the
 * query cache so it can live in a plain extension rather than a component.
 * All three lookups carry a 60s staleTime, so after the first keystroke this
 * is a cache read.
 */
export function refCompletionSource(
  slug: string,
  queryClient: QueryClient,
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
    if (items.length === 0) return null;

    return {
      from: line.from + found.at,
      // Ranking and filtering already happened, against the grammar and a
      // server search; CodeMirror's fuzzy filter would drop the search hits,
      // whose numbers look nothing like the words that found them.
      filter: false,
      options: items
        .slice(0, MAX_OPTIONS)
        .map((item) => toOption(found.anchor, item)),
    };
  };
}

/**
 * One `autocompletion()` for a surface. Several sources have to share one
 * instance: a second call would install a second panel that competes with
 * the first for the same keys.
 *
 * Tab lives here rather than in the editor's own keymap so that only a
 * surface with a panel claims the key. `acceptCompletion` returns false with
 * no panel open and no row selected, which leaves the event unhandled and
 * the browser free to move focus as it always has. Shift-Tab is left
 * unbound for the same reason, and Enter is left to `completionKeymap`,
 * where a project row and a card row are accepted by the same rule.
 *
 * Tag templates need no inputs, so every caller gets the source here.
 * The snippet facet lives beside the Tab binding whose priority it arbitrates.
 */
export function completionWith(
  sources: CompletionSource[],
  /**
   * Draws avatars on rows that name a person, and icons on rows that name a
   * project; without it they go bare.
   */
  queryClient?: QueryClient,
): Extension {
  return [
    Prec.high(keymap.of([{ key: "Tab", run: acceptCompletion }])),
    snippetFieldKeys,
    // With filter:false CodeMirror ignores boost and preserves source order.
    // Put tags first so <det selects the template while retaining project rows.
    autocompletion({
      override: [tagCompletionSource, ...sources],
      optionClass: (completion) =>
        userOptionClass(completion) ||
        projectOptionClass(completion) ||
        faceOptionClass(completion),
      addToOptions: [
        faceOption(),
        ...(queryClient === undefined
          ? []
          : [userAvatarOption(queryClient), projectIconOption(queryClient)]),
      ],
    }),
    spaceAfterAccept,
    completionTheme,
  ];
}

/**
 * Reference completion for a markdown surface, memoized — the editor
 * reconfigures its extension compartment whenever this identity changes, and
 * a reconfigure mid-typing would close the open panel.
 */
export function useRefCompletion(slug: string): Extension {
  const queryClient = useQueryClient();
  return useMemo(
    () =>
      completionWith(
        [
          refCompletionSource(slug, queryClient),
          mentionCompletionSource(slug, queryClient),
        ],
        queryClient,
      ),
    [slug, queryClient],
  );
}

/**
 * Panel styling. CodeMirror draws its icons through CSS `content`, and every
 * colour has to come from a theme variable so both palettes — and `.dark` —
 * follow without a rebuild.
 */
export const completionTheme = EditorView.theme({
  // A Popover's surface, in @orz/ui's tokens as @orz/ui-codemirror draws this
  // panel: CodeMirror's unlayered theme would outrank a utility class.
  ".cm-tooltip.cm-tooltip-autocomplete": {
    border: "1px solid var(--border)",
    borderRadius: "min(var(--radius-overlay), 0.5rem)",
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    boxShadow: "var(--shadow-overlay)",
    overflow: "hidden",
    fontFamily: "var(--font-sans)",
  },
  ".cm-tooltip-autocomplete > ul": {
    maxHeight: "16rem",
    fontFamily: "inherit",
  },
  // The 16rem above loses to the base theme's `10em` on the longer selector,
  // which at 14px is 140px: four 30px person rows and most of a fifth.
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { maxHeight: "16rem" },
  ".cm-tooltip-autocomplete > ul > li": {
    display: "flex",
    alignItems: "baseline",
    gap: "0.375rem",
    padding: "0.25rem 0.5rem",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-foreground)",
  },
  ".cm-completionLabel": { flex: "0 0 auto", fontFamily: "var(--font-mono)" },
  ".cm-completionDetail": {
    flex: "1 1 auto",
    fontStyle: "normal",
    color: "var(--muted-foreground)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
  // A person's row is drawn like every user picker's (T-677), and a project's
  // like every project chooser's (T-743): the avatar or the project's icon
  // takes the icon's place, and the login or the spelling is set like a name,
  // not like code. Named in full: CodeMirror's base theme sets the list's
  // font and its rows' 1px padding through
  // `.cm-tooltip.cm-tooltip-autocomplete > ul`, which outranks a shorter
  // selector. The row is held to PICKER_ROW's 30px and padding: at the
  // panel's own 22px, the 20px avatar touched both edges and its badge hung
  // into the next row.
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-completion-user, .cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-completion-project":
    {
      alignItems: "center",
      gap: "0.5rem",
      minHeight: "1.875rem",
      padding: "0.25rem 0.5rem",
      fontFamily: "var(--font-sans)",
      fontSize: "0.875rem",
    },
  ".cm-completion-user .cm-completionIcon, .cm-completion-project .cm-completionIcon":
    { display: "none" },
  // A status or a label is drawn like every picker's row (T-739): the face
  // shows the name, so neither the icon nor the label text is printed.
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-completion-face": {
    alignItems: "center",
    minHeight: "1.875rem",
    padding: "0.25rem 0.5rem",
    fontFamily: "var(--font-sans)",
  },
  ".cm-completion-face .cm-completionIcon, .cm-completion-face .cm-completionLabel":
    { display: "none" },
  ".cm-completionFace": { display: "inline-flex", minWidth: "0" },
  ".cm-completion-user .cm-completionLabel, .cm-completion-project .cm-completionLabel":
    { fontFamily: "inherit" },
  // AVATAR_SLOT's width, room for the badge's overhang.
  ".cm-completionAvatar": {
    display: "inline-flex",
    flex: "none",
    width: "1.625rem",
  },
  ".cm-completionProjectIcon": { display: "inline-flex", flex: "none" },
  ".cm-completionIcon": { width: "1em", paddingRight: "0", opacity: "1" },
  ".cm-completionIcon-issue-open::after": {
    content: "'○'",
    color: "var(--primary)",
  },
  ".cm-completionIcon-issue-closed::after": {
    content: "'●'",
    color: "var(--muted-foreground)",
  },
  ".cm-completionIcon-issue-unknown::after": {
    content: "'?'",
    color: "var(--muted-foreground)",
  },
  ".cm-completionIcon-command::after": {
    content: "'/'",
    color: "var(--primary)",
  },
  ".cm-completionIcon-tag::after": {
    content: "'<'",
    color: "var(--primary)",
  },
});
