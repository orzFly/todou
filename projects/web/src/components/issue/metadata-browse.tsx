import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { EmptyState } from "@orz/ui/components/empty-state";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import type { IssueMetadataEntry } from "@todou/shared";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Fragment, useState } from "react";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { SM_UP } from "@/lib/breakpoints.ts";

/**
 * Whether a value is long enough to fold. Read off the text rather than
 * measured off the layout: the dialog may not be laid out when this is first
 * asked, and being one line out only ever costs a button that expands
 * something already fully visible.
 */
function isLong(value: string): boolean {
  return value.split("\n").length > 5 || value.length > 240;
}

/** The value's UTF-8 byte length, which is what the server's limit counts. */
function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * A key or a namespace, with a place to break after each `.`, `_` and `-`: a
 * browser breaks at a hyphen alone, and would cut the other words wherever
 * the line ends.
 */
function Breakable({ name }: { name: string }) {
  let at = 0;
  return name.split(/(?<=[._-])/).map((part) => {
    const from = at;
    at += part.length;
    return (
      <Fragment key={from}>
        {from > 0 && <wbr />}
        {part}
      </Fragment>
    );
  });
}

/**
 * The Browse tab (design: "Browse 档"): read-only. A reader opens this
 * dialog to see what external integrations wrote, so the tab shows exactly
 * that — a table, no editor state machine. Editing lives one click away in
 * Bulk or JSON, and the only controls here are the jumps to them, for
 * people who may write.
 *
 * One `table-fixed` table for the whole card: the key column is sized by
 * the longest key anywhere, so groups align across the card instead of
 * every group calibrating its own widths.
 */
export function MetadataBrowse({
  groups,
  canWrite,
  failure,
  onAddKey,
  onDeleteNamespace,
  onEditValue,
  onDeleteKey,
  onAdd,
}: {
  /** Grouped entries, in the API's order; neither end sorts again. */
  groups: {
    namespace: string;
    entries: IssueMetadataEntry[];
  }[];
  canWrite: boolean;
  /** The dialog's failure block. Given, it replaces the empty-card sentence
   * — an empty table is only "nothing written" once the query said so. */
  failure?: ReactNode;
  onAddKey: (namespace: string) => void;
  /** Bulk-delete every key in the group. */
  onDeleteNamespace: (namespace: string) => void;
  /** Jump to Bulk with this row's value selected. */
  onEditValue: (namespace: string, key: string) => void;
  /** Delete one key, immediately; the caller offers Undo instead of asking first. */
  onDeleteKey: (namespace: string, key: string) => void;
  /** Jump to Bulk with a new-entry snippet at the end. */
  onAdd: () => void;
}) {
  const wide = useMediaQuery(SM_UP);
  const longestKey = Math.max(
    8,
    ...groups.flatMap((g) => g.entries.map((e) => e.key.length)),
  );
  // ch units size the column by the text itself, so no measuring pass. Past
  // its share of the table a key breaks onto more lines rather than being cut
  // short, since a phone has no hover to read the rest of it by (T-1103).
  const longestKeyWidth = `${longestKey + 2}ch`;
  // meta lives on the data row from `sm` up and drops to its own second
  // row below it, so the writable column count follows the viewport too.
  const columns = canWrite ? (wide ? 4 : 3) : wide ? 3 : 2;
  const [confirmingNs, setConfirmingNs] = useState<string | null>(null);

  return (
    <div className="todou-metadata-browse @container">
      <table
        className="todou-metadata-table w-full table-fixed border-separate border-spacing-0 max-sm:block"
        data-testid="metadata-browse-table"
      >
        <colgroup className="max-sm:hidden">
          <col
            className="todou-metadata-table-key-column w-[min(var(--longest-key),30cqi)]"
            style={{ "--longest-key": longestKeyWidth } as CSSProperties}
          />
          <col />
          {wide && <col style={{ width: "11rem" }} />}
          {canWrite && <col className="w-14 touch:w-19" />}
        </colgroup>
        <thead className="sr-only">
          <tr>
            <th scope="col">Key</th>
            <th scope="col">Value</th>
            {wide && <th scope="col">Updated</th>}
            {canWrite && <th scope="col">Actions</th>}
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody
            key={group.namespace}
            className="max-sm:block"
            data-testid={`metadata-group-${group.namespace}`}
          >
            <tr className="max-sm:block">
              <th
                colSpan={columns}
                scope="colgroup"
                className="todou-metadata-table-namespace text-left [overflow-wrap:anywhere] max-sm:flow-root"
              >
                [<Breakable name={group.namespace} />]
                <span className="todou-metadata-table-count ml-2">
                  {group.entries.length}{" "}
                  {group.entries.length === 1 ? "key" : "keys"}
                </span>
                {canWrite && (
                  <span className="todou-metadata-table-namespace-actions float-right flex items-center">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onAddKey(group.namespace)}
                      aria-label={`Add key in ${group.namespace}`}
                    >
                      <PlusIcon className="todou-metadata-browse-add-icon" />{" "}
                      key
                    </Button>
                    {/* Sized as the key rows' delete under it, not as the
                        text button beside it (T-764). */}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => setConfirmingNs(group.namespace)}
                      aria-label={`Delete namespace ${group.namespace}`}
                    >
                      <Trash2Icon />
                    </Button>
                  </span>
                )}
              </th>
            </tr>
            {group.entries.map((entry) => (
              <BrowseRow
                key={entry.key}
                entry={entry}
                canWrite={canWrite}
                wide={wide}
                onEdit={() => onEditValue(entry.namespace, entry.key)}
                onDelete={() => onDeleteKey(entry.namespace, entry.key)}
              />
            ))}
          </tbody>
        ))}
      </table>

      {groups.length === 0 &&
        (failure ?? (
          <EmptyState
            icon={PencilIcon}
            title="Nothing has been written on this card"
          />
        ))}

      {canWrite && (
        <Button
          size="sm"
          variant="outline"
          className="todou-metadata-browse-add w-full"
          onClick={onAdd}
        >
          <PlusIcon className="todou-metadata-browse-add-icon" /> Add
        </Button>
      )}

      <ConfirmDialog
        open={confirmingNs !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmingNs(null);
        }}
        destructive
        title={
          confirmingNs === null
            ? ""
            : `Delete ${groups.find((g) => g.namespace === confirmingNs)?.entries.length ?? 0} keys in [${confirmingNs}]?`
        }
        description="Every key in this namespace is removed in one write. This is not part of the card's history."
        confirmLabel="Delete"
        onConfirm={() => {
          if (confirmingNs !== null) onDeleteNamespace(confirmingNs);
          setConfirmingNs(null);
        }}
      />
    </div>
  );
}

function BrowseRow({
  entry,
  canWrite,
  wide,
  onEdit,
  onDelete,
}: {
  entry: IssueMetadataEntry;
  canWrite: boolean;
  wide: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const folded = isLong(entry.value) && !expanded;
  // Flex, so that the chip is what narrows (T-765): as a truncating line of
  // text, a long name pushed the time out past the clip, and the clip cut the
  // agent badge that hangs below the avatar.
  const meta = (
    <span className="todou-metadata-table-updated-line flex min-w-0 items-baseline justify-end whitespace-nowrap">
      <UserChip
        user={entry.updated_by}
        nameClassName="todou-metadata-table-updated-by"
      />{" "}
      · <Timestamp value={entry.updated_at} format="relative" />
    </span>
  );
  const actions = canWrite && (
    <span className="todou-metadata-table-actions-line flex justify-end">
      <Button
        size="icon-xs"
        variant="ghost"
        onClick={onEdit}
        aria-label={`Edit ${entry.namespace}/${entry.key} in Bulk`}
        title="Edit in Bulk"
      >
        <PencilIcon />
      </Button>
      {/* No confirmation per row: the toast's Undo writes the value
          back, and a confirm per row turns a cleanup into a clicking
          game. The namespace-level delete, which has no Undo, confirms. */}
      <Button
        size="icon-xs"
        variant="ghost"
        onClick={onDelete}
        aria-label={`Delete ${entry.namespace}/${entry.key}`}
      >
        <Trash2Icon />
      </Button>
    </span>
  );

  return (
    <>
      <tr className="align-top max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto]">
        <th
          scope="row"
          className="todou-metadata-table-key text-left align-top [overflow-wrap:anywhere]"
        >
          <Breakable name={entry.key} />
        </th>
        <td className="todou-metadata-table-value max-sm:col-start-1">
          {entry.value === "" ? (
            <Badge variant="outline">empty</Badge>
          ) : folded ? (
            <div className="relative">
              <pre className="todou-metadata-table-value-text line-clamp-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {entry.value}
              </pre>
              <Button
                size="sm"
                variant="ghost"
                className="todou-metadata-table-show-all h-auto touch:h-field-touch"
                onClick={() => setExpanded(true)}
              >
                Show all ({byteLength(entry.value)} B)
              </Button>
            </div>
          ) : (
            <pre className="todou-metadata-table-value-text whitespace-pre-wrap [overflow-wrap:anywhere]">
              {entry.value}
            </pre>
          )}
        </td>
        {wide && (
          <td className="todou-metadata-table-updated todou-metadata-table-updated--place-cell text-right">
            {meta}
          </td>
        )}
        {canWrite && (
          <td className="todou-metadata-table-actions text-right align-top max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1">
            {actions}
          </td>
        )}
      </tr>
      {!wide && (
        <tr className="block">
          <td
            colSpan={canWrite ? 3 : 2}
            className="todou-metadata-table-updated todou-metadata-table-updated--place-below block text-right"
          >
            {meta}
          </td>
        </tr>
      )}
    </>
  );
}
