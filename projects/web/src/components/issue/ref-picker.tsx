import { FilterMenu, type FilterMenuRow } from "@orz/ui/components/filter-menu";
import { DelayedSkeletonProvider } from "@orz/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import type { IssueListItem } from "@todou/shared";
import { clsx } from "clsx";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { projectsQuery } from "@/api/queries.ts";
import { useRefCandidates } from "@/api/ref-candidates.ts";
import { STATUS_ASIDE, StatusPill } from "@/components/issue/status-pill.tsx";
import {
  ISSUE_REF_FACE,
  refColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import { IssueTitle } from "@/components/shared/issue-title.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { ProjectRow } from "@/components/shared/project-row.tsx";
import type { ProjectRefOption } from "@/lib/project-spellings.ts";
import { parsesAsRef } from "@/lib/ref-completion.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

type PickerRow = FilterMenuRow &
  (
    | { kind: "project"; ref: string; project: ProjectRefOption }
    | { kind: "issue"; ref: string; item: IssueListItem }
    | { kind: "raw"; ref: string }
  );

export function RefPicker({
  slug,
  exclude,
  trigger,
  pending,
  onPick,
  defaultOpen = false,
  onOpenChange,
}: {
  slug: string;
  exclude: ReadonlyArray<{ slug: string; number: number }>;
  trigger: ReactNode;
  pending: boolean;
  /** Open as it mounts: the sidebar's ⋯ adds a block and its picker at once. */
  defaultOpen?: boolean;
  /** Told of every opening and closing, the picker's own included. */
  onOpenChange?: (open: boolean) => void;
  /**
   * Resolve = clear and close; reject = keep the picker and original input,
   * with the reason under them.
   *
   * `target` is where the ref points, for a caller that has to draw the pick
   * back before anything has resolved it — the card being created on the
   * new-issue page has no server round-trip to read it out of (T-458). It is
   * null for a hand-typed ref that matched no candidate, which is the one
   * shape this component cannot resolve locally.
   */
  onPick: (
    ref: string,
    target: { slug: string; number: number } | null,
  ) => Promise<void>;
}) {
  const [open, setOpenState] = useState(defaultOpen);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const [value, setValue] = useState("");
  // `pending` arrives a render after the pick; a second click in that render
  // would otherwise start a second write.
  const picking = useRef(false);
  const refused = useRefusedSave({ fields: [], form: open ? "menu" : null });
  const candidates = useRefCandidates(slug, value, open, exclude);
  const projects = useQuery({ ...projectsQuery, enabled: open });
  const typed = candidates.typedTarget;

  const issueRow = (item: IssueListItem): PickerRow => ({
    id: `issue-${candidates.target}-${item.number}`,
    kind: "issue",
    ref: `${candidates.anchor}${item.number}`,
    item,
    disabled: pending,
  });
  const exact = [...candidates.open, ...candidates.closed].find(
    (item) =>
      typed !== null &&
      typed.slug === candidates.target &&
      item.number === typed.number,
  );
  const raw =
    value !== "" &&
    exact === undefined &&
    !candidates.typedMissing &&
    parsesAsRef(
      value,
      typeof window === "undefined"
        ? "https://todou.example"
        : window.location.origin,
    );
  // Pulled out ahead of everything: a new query puts the highlight on the
  // first row, and the first row is what Enter should take — the ref as typed,
  // or the card whose number it is, open or closed.
  const first: PickerRow[] = raw
    ? [{ id: "raw", kind: "raw", ref: value, disabled: pending }]
    : exact !== undefined
      ? [issueRow(exact)]
      : [];
  const rest = (items: IssueListItem[]) =>
    items.filter((item) => item !== exact).map(issueRow);

  const sections = [
    { id: "first", rows: first },
    {
      id: "projects",
      rows: candidates.projects.map(
        (project): PickerRow => ({
          id: `project-${project.slug}`,
          kind: "project",
          ref: project.spellings[0] as string,
          project,
          action: true,
          disabled: pending,
        }),
      ),
    },
    { id: "open", rows: rest(candidates.open) },
    { id: "closed", label: "Closed", rows: rest(candidates.closed) },
  ];
  const refColumn = refColumnWidth(
    sections.flatMap((section) =>
      section.rows.flatMap((row) => (row.kind === "issue" ? [row.ref] : [])),
    ),
  );

  const choose = async (row: PickerRow) => {
    if (pending || picking.current) return;
    picking.current = true;
    const sending = refused.sending();
    try {
      await onPick(
        row.ref,
        row.kind === "issue"
          ? { slug: candidates.target, number: row.item.number }
          : candidates.typedTarget,
      );
      setValue("");
      setOpen(false);
    } catch (error) {
      refused.refuse(sending, "Couldn't add the block", error);
    } finally {
      picking.current = false;
    }
  };

  return (
    // Not the page's wait: see the shell's provider (T-877).
    <DelayedSkeletonProvider>
      <FilterMenu<PickerRow>
        open={open}
        onOpenChange={setOpen}
        query={value}
        onQueryChange={(next) => {
          setValue(next);
          refused.clear();
        }}
        sections={sections}
        onSelect={(row, event) => {
          // Neither kind closes on the pick: a project only completes the
          // query, and a card closes once the write behind it has landed.
          event.preventDefault();
          if (row.kind === "project") setValue(row.ref);
          else void choose(row);
        }}
        renderRow={(row) =>
          row.kind === "project" ? (
            <ProjectRow
              project={{
                name: row.project.name,
                slug: row.project.slug,
                prefix: row.project.prefix,
              }}
              match={null}
              icon={
                <ProjectIcon
                  aria-hidden="true"
                  project={{
                    slug: row.project.slug,
                    name: row.project.name,
                    prefix: row.project.prefix,
                    icon_url: projects.data?.find(
                      (p) => p.slug === row.project.slug,
                    )?.icon_url,
                  }}
                  className="todou-project-icon"
                />
              }
            />
          ) : row.kind === "issue" ? (
            <>
              <span
                className="todou-issue-ref shrink-0"
                style={{ minWidth: refColumn }}
              >
                {row.ref}
              </span>
              <span className="min-w-0 flex-1 truncate">
                <IssueTitle item={row.item} />
              </span>
              <span className={STATUS_ASIDE}>
                <StatusPill status={row.item.status} />
              </span>
            </>
          ) : (
            <>
              <span className="todou-picker-row-mark">+</span>
              <span className={clsx(ISSUE_REF_FACE, "min-w-0 flex-1 truncate")}>
                {row.ref}
              </span>
              <span className="todou-picker-row-note todou-picker-row-note--size-xs shrink-0">
                as typed
              </span>
            </>
          )
        }
        placeholder="#12 or other-project#12"
        inputLabel="Issue reference"
        listLabel="Issue references"
        empty={() => "No matching issues"}
        loading={candidates.loading}
        footer={
          refused.failures && (
            <div className="todou-picker-refused">{refused.failures}</div>
          )
        }
      >
        {/* Every caller hands an element; the type is ReactNode only to match
          the other pickers. */}
        {trigger as ReactElement}
      </FilterMenu>
    </DelayedSkeletonProvider>
  );
}
