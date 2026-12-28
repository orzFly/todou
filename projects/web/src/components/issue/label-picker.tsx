import { FilterMenu, type FilterMenuRow } from "@orz/ui/components/filter-menu";
import { useQueryClient } from "@tanstack/react-query";
import type { Label } from "@todou/shared";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useState,
} from "react";
import { api, useCan } from "@/api/queries.ts";
import { LabelChip } from "@/components/issue/label-chip.tsx";
import { usePickerOrder } from "@/components/issue/picker-row.ts";
import type { PickerToolbarProps } from "@/components/shared/user-picker.tsx";
import {
  canonicalizeLabelName,
  labelColorFor,
  labelNearKey,
  splitLabelName,
} from "@/lib/labels.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

export function useCanCreateLabels(slug: string): boolean {
  return useCan(slug, "label.create");
}

/**
 * The onCreate implementation shared by all picker call sites. Stable per
 * slug, so a memoized row or card that receives it can skip its parent's
 * re-renders.
 */
export function useCreateLabel(slug: string): (name: string) => Promise<Label> {
  const queryClient = useQueryClient();
  return useCallback(
    async (name: string) => {
      const label = await api.createLabel(slug, {
        name,
        color: labelColorFor(name),
      });
      queryClient.invalidateQueries({ queryKey: ["labels", slug] });
      return label;
    },
    [queryClient, slug],
  );
}

type PickerRow = FilterMenuRow &
  (
    | { kind: "label"; label: Label }
    | { kind: "similar"; label: Label }
    | { kind: "create"; name: string; anyway: boolean }
  );

/**
 * The label picker, on orz's `FilterMenu` (T-798): filter case-insensitively,
 * toggle labels, and (for admins) create missing ones in place. A name that
 * differs from an existing label only in case or whitespace offers that label
 * first, under "Similar label", and creating it anyway last — so "Area: Web"
 * never silently lands next to "area:web", and Enter takes the existing one.
 */
export function LabelPicker({
  allLabels,
  selected,
  onToggle,
  onCreate,
  trigger,
  partialIds,
  open: openProp,
  onOpenChange,
  defaultOpen = false,
  priority,
  toolbarActive,
  toolbarLabel,
  toolbarValue,
}: {
  allLabels: Label[];
  selected: Label[];
  onToggle: (label: Label) => void;
  onCreate?: (name: string) => Promise<Label>;
  trigger: ReactNode;
  /** As on UserPicker: on some of a selection's cards but not all (T-775). */
  partialIds?: number[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
} & PickerToolbarProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const open = openProp ?? innerOpen;
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const refused = useRefusedSave({ fields: [], form: open ? "menu" : null });

  const canonical = canonicalizeLabelName(query);
  const q = canonical.toLowerCase();
  const near =
    canonical === ""
      ? undefined
      : allLabels.find((l) => labelNearKey(l.name) === labelNearKey(canonical));
  const similar = near !== undefined && near.name !== canonical ? near : null;
  const matches = allLabels.filter(
    (l) => l.name.toLowerCase().includes(q) && l.id !== similar?.id,
  );
  const ordered = usePickerOrder(
    matches,
    [...selected.map((label) => label.id), ...(partialIds ?? [])],
    (label) => label.id,
    open,
    query,
  );

  const rows: PickerRow[] = ordered.map((label) => ({
    id: `label-${label.id}`,
    kind: "label",
    label,
  }));
  if (similar !== null && onCreate !== undefined) {
    rows.push({
      id: `create:${canonical}`,
      kind: "create",
      name: canonical,
      anyway: true,
      action: true,
    });
  } else if (canonical !== "" && near === undefined && onCreate !== undefined) {
    // What was typed comes first, so Enter creates exactly that; the names an
    // existing prefix would give it follow.
    rows.push({
      id: `create:${canonical}`,
      kind: "create",
      name: canonical,
      anyway: false,
      action: true,
    });
    if (!canonical.includes(":")) {
      const prefixes = new Set(
        allLabels
          .map((l) => splitLabelName(l.name).prefix)
          .filter((p): p is string => p !== null),
      );
      for (const prefix of prefixes) {
        const name = prefix + canonical;
        if (allLabels.some((l) => labelNearKey(l.name) === labelNearKey(name)))
          continue;
        rows.push({
          id: `create:${name}`,
          kind: "create",
          name,
          anyway: false,
          action: true,
        });
      }
    }
  }
  const sections = [
    ...(similar === null
      ? []
      : [
          {
            id: "similar",
            label: "Similar label",
            rows: [
              {
                id: `similar-${similar.id}`,
                kind: "similar",
                label: similar,
              } as const,
            ],
          },
        ]),
    { id: "labels", rows },
  ].map((section) => ({
    ...section,
    rows: section.rows.map((row) => ({ ...row, disabled: creating })),
  }));

  const ids = (label: Label) => [`label-${label.id}`, `similar-${label.id}`];

  async function create(name: string) {
    const sent = query;
    const sending = refused.sending();
    setCreating(true);
    try {
      const created = await onCreate?.(name);
      if (created) {
        onToggle(created);
        setQuery((now) => (now === sent ? "" : now));
      }
    } catch (error) {
      // The query stays, for another try.
      refused.refuse(sending, `Couldn't create the label ${name}`, error);
    } finally {
      setCreating(false);
    }
  }

  return (
    <FilterMenu<PickerRow>
      selection="multiple"
      selectedIds={selected.flatMap(ids)}
      mixedIds={allLabels
        .filter((label) => partialIds?.includes(label.id))
        .flatMap(ids)}
      open={open}
      onOpenChange={(next) => {
        setInnerOpen(next);
        onOpenChange?.(next);
      }}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        refused.clear();
      }}
      sections={sections}
      onSelect={(row) => {
        if (creating) return;
        if (row.kind === "create") {
          void create(row.name);
          return;
        }
        onToggle(row.label);
        if (row.kind === "similar") setQuery("");
      }}
      renderRow={(row) =>
        row.kind !== "create" ? (
          <LabelChip label={row.label} />
        ) : row.anyway ? (
          <span className="min-w-0 truncate">Create “{row.name}” anyway</span>
        ) : (
          <>
            <span className="shrink-0">Create</span>
            <LabelChip
              label={{ id: 0, name: row.name, color: labelColorFor(row.name) }}
            />
          </>
        )
      }
      placeholder={onCreate ? "Filter or create labels…" : "Filter labels…"}
      inputLabel="Filter labels"
      listLabel="Labels"
      empty={() =>
        allLabels.length === 0 && query === ""
          ? "No labels defined"
          : "No matching labels"
      }
      footer={
        refused.failures && (
          <div className="todou-picker-refused">{refused.failures}</div>
        )
      }
      priority={priority}
      toolbarActive={toolbarActive}
      toolbarLabel={toolbarLabel}
      toolbarValue={toolbarValue}
    >
      {/* Every caller hands an element; the type is ReactNode only because
          bulk menus pass an optional one through. */}
      {trigger as ReactElement}
    </FilterMenu>
  );
}
