import type { Completion } from "@codemirror/autocomplete";
import {
  completionRowClass,
  reactOption,
} from "@orz/ui-codemirror/extensions/completion";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import type { ProjectRefOption } from "@/lib/project-spellings.ts";

type CompletedProject = Pick<
  ProjectRefOption,
  "slug" | "name" | "prefix" | "icon_url"
>;

/**
 * Completion rows that name a project draw its icon, as every project chooser
 * does (T-743), in the type icon's place. The spelling leads and the name
 * follows, the order of a person's row (T-677): the spelling is what is
 * being typed and inserted.
 *
 * A WeakMap for the reason `user-completion.tsx` gives: CodeMirror owns the
 * `Completion` shape.
 */
const projects = new WeakMap<Completion, CompletedProject>();

export function withProject<C extends Completion>(
  completion: C,
  project: CompletedProject,
): C {
  projects.set(completion, project);
  return completion;
}

/** A project's row trades its type icon for the project's icon. */
export function projectOptionClass(completion: Completion): string {
  return projects.has(completion) ? completionRowClass.drawn : "";
}

/**
 * The icon, as an `addToOptions` entry at the type icon's position. Under a
 * QueryClientProvider because the fallback glyph is the reader's own
 * preference, read through the query cache.
 */
export function projectIconOption(queryClient: QueryClient) {
  return reactOption(20, "cm-completionProjectIcon", (completion) => {
    const project = projects.get(completion);
    if (project === undefined) return null;
    return (
      <QueryClientProvider client={queryClient}>
        <ProjectIcon
          project={project}
          className="todou-project-icon"
          aria-hidden
        />
      </QueryClientProvider>
    );
  });
}
