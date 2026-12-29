import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { EmptyState } from "@orz/ui/components/empty-state";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { List, ListItem } from "@orz/ui/components/list";
import {
  moveItem,
  Reorder,
  ReorderButtons,
  ReorderHandle,
  ReorderItem,
} from "@orz/ui/components/reorder";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { Macro, MacroKind } from "@todou/shared";
import { PencilIcon, PlusIcon, Trash2Icon, ZapIcon } from "lucide-react";
import { useId, useState } from "react";
import {
  macrosQuery,
  projectMacrosQuery,
  useMacroMutations,
} from "@/api/macros.ts";
import { projectQuery, useCan } from "@/api/queries.ts";
import {
  MacroDialog,
  type MacroOwner,
} from "@/components/macros/macro-dialog.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";

const SECTIONS: readonly { kind: MacroKind; heading: string }[] = [
  { kind: "comment", heading: "Comments" },
  { kind: "issue", heading: "New issues" },
];

const byPosition = (a: Macro, b: Macro) =>
  a.position - b.position || a.id - b.id;

/** The first line with words in it, which a row shows of the text. */
const firstLine = (body: string) =>
  body
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

/** The account's macros (T-1002): every project's and one project's alike. */
export function MacrosSettingsPage() {
  const macros = useSuspenseQuery(macrosQuery);
  const mutations = useMacroMutations();
  return (
    <>
      <PageHead title="Macros" />
      <div className="space-y-8">
        {SECTIONS.map(({ kind, heading }) => (
          <MacroList
            key={kind}
            kind={kind}
            heading={heading}
            macros={macros.data.filter((m) => m.kind === kind).sort(byPosition)}
            owner={{ personal: true }}
            mayManage
            onOrder={(ids) =>
              mutations.orderMine.mutate({ input: { kind, ids } })
            }
            ordering={mutations.orderMine.isPending}
            onDelete={(macro) =>
              mutations.deleteMine.mutateAsync({ id: macro.id })
            }
          />
        ))}
      </div>
    </>
  );
}

/** A project's shared macros (T-1002), kept by its writers. */
export function MacrosSection({ slug }: { slug: string }) {
  const project = useSuspenseQuery(projectQuery(slug));
  const macros = useSuspenseQuery(projectMacrosQuery(slug));
  const mayManage = useCan(slug, "macro.manage");
  const mutations = useMacroMutations();
  return (
    <>
      <PageHead title="Macros" />
      <div className="space-y-8">
        {SECTIONS.map(({ kind, heading }) => (
          <MacroList
            key={kind}
            kind={kind}
            heading={heading}
            macros={macros.data.filter((m) => m.kind === kind).sort(byPosition)}
            owner={{ personal: false, slug: project.data.slug }}
            mayManage={mayManage}
            onOrder={(ids) =>
              mutations.orderShared.mutate({ slug, input: { kind, ids } })
            }
            ordering={mutations.orderShared.isPending}
            onDelete={(macro) =>
              mutations.deleteShared.mutateAsync({ slug, id: macro.id })
            }
          />
        ))}
      </div>
    </>
  );
}

function MacroList({
  kind,
  heading,
  macros,
  owner,
  mayManage,
  onOrder,
  ordering,
  onDelete,
}: {
  kind: MacroKind;
  heading: string;
  macros: Macro[];
  owner: MacroOwner;
  mayManage: boolean;
  onOrder: (ids: number[]) => void;
  ordering: boolean;
  onDelete: (macro: Macro) => Promise<unknown>;
}) {
  const headingId = useId();
  const [editing, setEditing] = useState<Macro | "new" | null>(null);
  const [deleting, setDeleting] = useState<Macro | null>(null);
  const [removing, setRemoving] = useState(false);
  const ids = macros.map((macro) => String(macro.id));

  const rows = macros.map((macro) => (
    <MacroRow
      key={macro.id}
      macro={macro}
      personal={owner.personal}
      mayManage={mayManage}
      onEdit={() => setEditing(macro)}
      onDelete={() => setDeleting(macro)}
    />
  ));

  return (
    <section
      className="todou-settings-group todou-settings-group--list-macro"
      aria-labelledby={headingId}
    >
      <div className="todou-settings-group-head flex items-center justify-between">
        <GroupHeading asChild>
          <h2 id={headingId}>{heading}</h2>
        </GroupHeading>
        {mayManage && (
          <Button variant="outline" onClick={() => setEditing("new")}>
            <PlusIcon /> New macro
          </Button>
        )}
      </div>
      {macros.length === 0 ? (
        <EmptyState
          icon={ZapIcon}
          title="No macros yet"
          orientation="horizontal"
        />
      ) : (
        <List variant="collection" framed className="@container">
          {mayManage ? (
            <Reorder
              items={ids}
              onMove={(step) => onOrder(moveItem(ids, step).map(Number))}
              disabled={ordering}
              asChild
            >
              <ul>{rows}</ul>
            </Reorder>
          ) : (
            <ul>{rows}</ul>
          )}
        </List>
      )}
      <MacroDialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        kind={kind}
        owner={owner}
        macro={editing === "new" || editing === null ? undefined : editing}
        title={
          editing === "new" || editing === null ? "New macro" : editing.name
        }
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete ${deleting?.name ?? ""}?`}
        confirmLabel="Delete"
        destructive
        pending={removing}
        onConfirm={() => {
          if (deleting === null) return;
          setRemoving(true);
          onDelete(deleting)
            .then(() => setDeleting(null))
            .catch(() => {})
            .finally(() => setRemoving(false));
        }}
      />
    </section>
  );
}

function MacroRow({
  macro,
  personal,
  mayManage,
  onEdit,
  onDelete,
}: {
  macro: Macro;
  personal: boolean;
  mayManage: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  // What it says takes the room the name and the project leave, and only that.
  // A long name goes on to a second line and is cut there, and the project
  // moves under it where the two do not fit side by side (T-1250).
  const body = (
    <div className="todou-setting-row-body flex min-w-0 flex-1 flex-wrap items-baseline">
      <span
        className="todou-setting-row-name line-clamp-2 min-w-0 wrap-anywhere"
        title={macro.name}
      >
        {macro.name}
      </span>
      {personal && (
        <span className="todou-setting-row-note max-w-full shrink-0 truncate">
          {macro.project === null ? "All projects" : macro.project.name}
        </span>
      )}
      <span className="todou-setting-row-note min-w-0 flex-1 truncate">
        {firstLine(macro.body)}
      </span>
    </div>
  );
  if (!mayManage) {
    return (
      <ListItem asChild>
        <li
          data-readonly=""
          className="todou-setting-row todou-setting-row--list-macro flex items-center"
        >
          {body}
        </li>
      </ListItem>
    );
  }
  return (
    <ListItem asChild>
      <ReorderItem id={String(macro.id)} name={macro.name} asChild>
        <li className="todou-setting-row todou-setting-row--list-macro flex items-center touch:min-h-touch">
          <ReorderHandle />
          {body}
          <ReorderButtons />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Edit ${macro.name}`}
            onClick={onEdit}
          >
            <PencilIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Delete ${macro.name}`}
            onClick={onDelete}
          >
            <Trash2Icon />
          </Button>
        </li>
      </ReorderItem>
    </ListItem>
  );
}
