import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type Macro,
  type MacroKind,
  type MacroOrderInput,
  type MyMacroCreateInput,
  type MyMacroUpdateInput,
  type ProjectMacroCreateInput,
  type ProjectMacroUpdateInput,
  TodouError,
} from "@todou/shared";
import { api } from "@/api/queries.ts";
import { type FailureMessage, toastFailure } from "@/lib/failure-toast.ts";

/**
 * Macros (T-1002). No change event announces them: a write here invalidates
 * its own list, and one made in another tab or by another member is picked
 * up by the refetch on focus, after the default five seconds of staleness.
 */

export const macrosQuery = queryOptions({
  queryKey: ["me-macros"],
  queryFn: () => api.listMyMacros(),
});

export const projectMacrosQuery = (slug: string) =>
  queryOptions({
    queryKey: ["project-macros", slug],
    // A guest is refused the list, as it is the members one: no shared
    // macros is the honest reading for that viewer, and the menu still
    // offers its own.
    queryFn: () =>
      api.listProjectMacros(slug).catch((err: unknown) => {
        if (err instanceof TodouError && err.status === 403) return [];
        throw err;
      }),
  });

const byPosition = (a: Macro, b: Macro) =>
  a.position - b.position || a.id - b.id;

/** A list with one kind's macros put in `input`'s order, as the server will. */
export function reordered(
  list: readonly Macro[],
  input: MacroOrderInput,
): Macro[] {
  const at = new Map(input.ids.map((id, position) => [id, position]));
  return list.map((macro) => {
    const position = macro.kind === input.kind ? at.get(macro.id) : undefined;
    return position === undefined ? macro : { ...macro, position };
  });
}

/**
 * The macros of one kind a page in `slug` offers: the reader's own — for
 * every project, or for this one — in the order they keep them, then this
 * project's shared ones. A list that failed to load is an empty one.
 */
export function pickMacros(
  mine: readonly Macro[] | undefined,
  shared: readonly Macro[] | undefined,
  slug: string,
  kind: MacroKind,
): { mine: Macro[]; shared: Macro[] } {
  return {
    mine: (mine ?? [])
      .filter(
        (macro) =>
          macro.kind === kind &&
          (macro.project === null || macro.project.slug === slug),
      )
      .sort(byPosition),
    shared: (shared ?? [])
      .filter((macro) => macro.kind === kind)
      .sort(byPosition),
  };
}

export function useMacros(slug: string, kind: MacroKind) {
  const mine = useQuery(macrosQuery);
  const shared = useQuery(projectMacrosQuery(slug));
  return {
    ...pickMacros(mine.data, shared.data, slug, kind),
    loading: mine.isPending || shared.isPending,
  };
}

/** Starts reading both lists ahead of a menu that is about to show them. */
export function usePrefetchMacros(slug: string): () => void {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.prefetchQuery(macrosQuery);
    void queryClient.prefetchQuery(projectMacrosQuery(slug));
  };
}

/**
 * Every write to the reader's own macros and to a project's shared ones.
 * Each mutation names the list it changes in its variables, so a pending
 * one that outlives a route change still refreshes the right one.
 */
export function useMacroMutations() {
  const queryClient = useQueryClient();
  const invalidate = (slug: string | null) =>
    queryClient.invalidateQueries({
      queryKey: slug === null ? macrosQuery.queryKey : ["project-macros", slug],
    });
  const failure = (message: FailureMessage) => (error: unknown) =>
    toastFailure(message, error);

  const createMine = useMutation({
    mutationFn: (vars: { input: MyMacroCreateInput }) =>
      api.createMyMacro(vars.input),
    onSuccess: () => invalidate(null),
    onError: failure("Couldn't save the macro"),
  });
  const updateMine = useMutation({
    mutationFn: (vars: { id: number; input: MyMacroUpdateInput }) =>
      api.updateMyMacro(vars.id, vars.input),
    onSuccess: () => invalidate(null),
    onError: failure("Couldn't save the macro"),
  });
  const deleteMine = useMutation({
    mutationFn: (vars: { id: number }) => api.deleteMyMacro(vars.id),
    onSuccess: () => invalidate(null),
    onError: failure("Couldn't delete the macro"),
  });
  /** The new order shows at once, as a row let go slides into its place. */
  const placeAhead = async (
    key: readonly unknown[],
    input: MacroOrderInput,
  ) => {
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    queryClient.setQueryData<Macro[]>(key, (old) =>
      old === undefined ? old : reordered(old, input),
    );
  };

  const orderMine = useMutation({
    mutationFn: (vars: { input: MacroOrderInput }) =>
      api.orderMyMacros(vars.input),
    onMutate: (vars) => placeAhead(macrosQuery.queryKey, vars.input),
    onSettled: () => invalidate(null),
    onError: failure("Couldn't reorder the macros"),
  });

  const createShared = useMutation({
    mutationFn: (vars: { slug: string; input: ProjectMacroCreateInput }) =>
      api.createProjectMacro(vars.slug, vars.input),
    onSuccess: (_data, vars) => invalidate(vars.slug),
    onError: failure("Couldn't save the macro"),
  });
  const updateShared = useMutation({
    mutationFn: (vars: {
      slug: string;
      id: number;
      input: ProjectMacroUpdateInput;
    }) => api.updateProjectMacro(vars.slug, vars.id, vars.input),
    onSuccess: (_data, vars) => invalidate(vars.slug),
    onError: failure("Couldn't save the macro"),
  });
  const deleteShared = useMutation({
    mutationFn: (vars: { slug: string; id: number }) =>
      api.deleteProjectMacro(vars.slug, vars.id),
    onSuccess: (_data, vars) => invalidate(vars.slug),
    onError: failure("Couldn't delete the macro"),
  });
  const orderShared = useMutation({
    mutationFn: (vars: { slug: string; input: MacroOrderInput }) =>
      api.orderProjectMacros(vars.slug, vars.input),
    onMutate: (vars) =>
      placeAhead(projectMacrosQuery(vars.slug).queryKey, vars.input),
    onSettled: (_data, _error, vars) => invalidate(vars.slug),
    onError: failure("Couldn't reorder the macros"),
  });

  return {
    createMine,
    updateMine,
    deleteMine,
    orderMine,
    createShared,
    updateShared,
    deleteShared,
    orderShared,
  };
}
