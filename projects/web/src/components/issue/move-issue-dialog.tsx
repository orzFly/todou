import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { FilterMenu } from "@orz/ui/components/filter-menu";
import { Label } from "@orz/ui/components/label";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { SelectButton } from "@orz/ui/components/select";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { can, type MoveIssueResult, type Project } from "@todou/shared";
import { useId, useMemo, useState } from "react";
import { movePreviewQuery, useMoveIssueMutation } from "@/api/issues.ts";
import { labelsQuery, projectsQuery } from "@/api/queries.ts";
import { useProjectOrder } from "@/api/useProjectOrder.ts";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import { CARD_ROUTE, useCardSearch } from "@/components/shared/card-link.tsx";
import {
  ProjectIcon,
  type SizedClassName,
} from "@/components/shared/project-icon.tsx";
import { ProjectRow } from "@/components/shared/project-row.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { matchProject, type ProjectMatch } from "@/lib/project-match.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

type MoveRow = {
  /** The slug: unique, and what `selectedId` names. */
  id: string;
  project: Project;
  prefix: string | null;
  match: ProjectMatch | null;
};

/**
 * Pick a destination, see what the move would change, confirm — in one step:
 * the preview stands under the field and follows whatever it holds.
 *
 * A plain Dialog rather than ConfirmDialog: that one is documented for
 * reversible actions, and this one renumbers the card and leaves a
 * permanent tombstone behind. The preview is the server's own `dry_run`, so
 * what is shown is what will happen.
 */
export function MoveIssueDialog({
  slug,
  issueNumber,
  open,
  onOpenChange,
}: {
  slug: string;
  issueNumber: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [target, setTarget] = useState<Project | null>(null);
  const [query, setQuery] = useState("");
  const fieldId = useId();
  const navigate = useNavigate();
  const returnState = useReturnLinkState();
  const cardSearch = useCardSearch();
  const projects = useQuery(projectsQuery);
  const preview = useQuery(
    movePreviewQuery(slug, issueNumber, target?.slug ?? null),
  );
  const refused = useRefusedSave({ fields: [], form: open ? "move" : null });
  const move = useMoveIssueMutation(refused);

  const movable = useMemo(
    () =>
      (projects.data ?? []).filter(
        (project) =>
          project.slug !== slug &&
          // The server checks this again; listing only what the mover can
          // actually write into keeps the picker from offering dead ends.
          // The destination's own capability, not the source's: what is
          // being asked is whether a card may be brought *into* this project.
          can(project.viewer_role ?? null, "issue.move_in"),
      ),
    [projects.data, slug],
  );
  const candidates = useProjectOrder(movable);
  const refs = useProjectRefs(
    useMemo(() => candidates.map((item) => item.project), [candidates]),
  );
  const q = query.trim();
  const rows: MoveRow[] = [];
  for (const { project } of candidates) {
    const prefix = refs.get(project.slug)?.prefix ?? null;
    const match =
      q === ""
        ? null
        : matchProject({ name: project.name, slug: project.slug, prefix }, q);
    if (q !== "" && match === null) continue;
    rows.push({ id: project.slug, project, prefix, match });
  }
  const targetPrefix =
    target === null ? null : (refs.get(target.slug)?.prefix ?? null);

  const close = (next: boolean) => {
    if (!next) setTarget(null);
    onOpenChange(next);
  };

  const confirm = () => {
    if (target === null) return;
    move.mutate(
      { slug, issueNumber, toProject: target.slug },
      {
        onSuccess: (result) => {
          close(false);
          void navigate({
            to: CARD_ROUTE,
            params: {
              slug: result.moved_to.slug,
              number: String(result.moved_to.number),
            },
            search: cardSearch(),
            replace: true,
            // A replace drops the entry the reader arrived on, origin and
            // all, so the card's way back has to be written again here or a
            // moved card comes back to nowhere (T-407).
            state: returnState,
          });
        },
      },
    );
  };

  const icon = (
    project: Project,
    prefix: string | null,
    className: SizedClassName = "todou-project-icon",
  ) => (
    <ProjectIcon
      aria-hidden="true"
      project={{
        slug: project.slug,
        name: project.name,
        prefix,
        icon_url: project.icon_url,
      }}
      className={className}
    />
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Move to another project</DialogTitle>
          <DialogDescription>
            The card takes a new number there. Its current address keeps working
            — links, comment permalinks and attachment URLs all redirect.
          </DialogDescription>
        </DialogHeader>

        {/* grid-cols-1, not the implicit auto column: that one widens to the
            picked name, which never wraps. */}
        <div className="todou-move-issue-field grid grid-cols-1">
          <Label id={`${fieldId}-label`}>Project</Label>
          <FilterMenu<MoveRow>
            query={query}
            onQueryChange={setQuery}
            sections={[{ id: "projects", rows }]}
            selectedId={target?.slug}
            onSelect={(row) => {
              setTarget(row.project);
              refused.clear();
            }}
            renderRow={(row) => (
              <ProjectRow
                project={{
                  name: row.project.name,
                  slug: row.project.slug,
                  prefix: row.prefix,
                }}
                match={row.match}
                icon={icon(row.project, row.prefix)}
              />
            )}
            placeholder="Search projects…"
            inputLabel="Search projects"
            listLabel="Projects"
            empty={() =>
              candidates.length === 0
                ? "No project to move this into"
                : "No matching projects"
            }
            align="start"
          >
            <SelectButton
              aria-labelledby={`${fieldId}-label ${fieldId}-value`}
              placeholder={<span id={`${fieldId}-value`}>Pick a project</span>}
              className="w-full"
            >
              {target !== null && (
                <span
                  id={`${fieldId}-value`}
                  className="todou-move-issue-picked flex min-w-0 items-center"
                >
                  {icon(target, targetPrefix, "size-4.5")}
                  <span className="truncate">{target.name}</span>
                </span>
              )}
            </SelectButton>
          </FilterMenu>
        </div>

        {target !== null && (
          <div className="todou-move-issue-preview">
            {preview.isPending && (
              <p className="todou-move-issue-checking">
                Checking what changes…
              </p>
            )}
            {preview.isError && (
              <LoadFailure
                orientation="horizontal"
                message="Couldn't check what changes"
                detail={(preview.error as Error).message}
                onRetry={() => preview.refetch()}
                retrying={preview.isFetching}
              />
            )}
            {preview.data && <Mapping slug={slug} preview={preview.data} />}
          </div>
        )}

        {refused.failures}
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          {/* The verb alone: the Project field above already names the
              target, and a name in a button that never wraps pushed Cancel
              out of the dialog (T-921). */}
          <Button
            onClick={confirm}
            disabled={target === null || move.isPending || preview.isPending}
          >
            {move.isPending ? "Moving…" : "Move"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Everything the destination cannot take verbatim, named before the move. */
function Mapping({
  slug,
  preview,
}: {
  slug: string;
  preview: MoveIssueResult;
}) {
  const { status, dropped_labels, dropped_assignees } = preview.mapping;
  // The preview names labels; the source project's list draws them as chips.
  const labels = useQuery(labelsQuery(slug)).data ?? [];
  const known = dropped_labels.flatMap((name) =>
    labels.filter((label) => label.name === name),
  );
  const unknown = dropped_labels.filter(
    (name) => !labels.some((label) => label.name === name),
  );
  return (
    <ul className="todou-move-issue-changes">
      <li>
        Number:{" "}
        {preview.moved_to.number === null
          ? "a new one"
          : `${preview.moved_to.number}, its previous number there`}
      </li>
      {status.from !== status.to && (
        <li>
          Status: {status.from} → {status.to}
        </li>
      )}
      {dropped_labels.length > 0 && (
        <li className="todou-move-issue-dropped todou-move-issue-dropped--kind-labels flex flex-wrap items-center">
          Labels dropped:
          <LabelChips labels={known} />
          {unknown.length > 0 && <span>{unknown.join(", ")}</span>}
        </li>
      )}
      {dropped_assignees.length > 0 && (
        <li className="todou-move-issue-dropped">
          Assignees dropped:{" "}
          {dropped_assignees.map((user) => `@${user.login}`).join(", ")}
        </li>
      )}
    </ul>
  );
}
