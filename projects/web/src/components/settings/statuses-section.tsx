import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { Checkbox } from "@orz/ui/components/checkbox";
import { ColorPickerPopover } from "@orz/ui/components/color-picker";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { InfoPopover } from "@orz/ui/components/info-popover";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { List, ListItem } from "@orz/ui/components/list";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import {
  Reorder,
  ReorderButtons,
  ReorderHandle,
  ReorderItem,
} from "@orz/ui/components/reorder";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  notifyManager,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  defaultInsightsRole,
  enumValue,
  Role,
  type Status,
  type StatusOrderInput,
  type StatusUpdateInput,
  type StatusUsage,
  withProgress,
} from "@todou/shared";
import { ChevronDownIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { insightsSettingsQuery, invalidateInsights } from "@/api/insights.ts";
import {
  api,
  projectQuery,
  statusesQuery,
  statusUsageQuery,
  useCan,
} from "@/api/queries.ts";
import { StatusPill } from "@/components/issue/status-pill.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { type FailureMessage, toastFailure } from "@/lib/failure-toast.ts";
import { labelColorFor, PRESET_COLORS } from "@/lib/labels.ts";
import { plural } from "@/lib/plural.ts";
import {
  arrangementOf,
  canPlace,
  drawLine,
  type Item,
  itemId,
  LINE_ID,
  lineStatusOf,
  move,
  orderRequest,
  roleException,
} from "@/lib/status-arrangement.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { type RefusedSave, useRefusedSave } from "@/lib/use-refused-save.tsx";

type Category = "open" | "closed";

type Draft = {
  name: string;
  category: Category;
  color: string;
  /** A stored role from a newer server stays as its raw string until picked. */
  role: string;
  isDefault: boolean;
  /** Kept while the category is Closed, so switching back restores it. */
  remindOnce: boolean;
};

type Held = { open: number | "new"; draft: Draft };

/** "In burn charts" is written by a request of its own, which can fail alone. */
const ROLE_FAILURE = "Couldn't save how it counts in burn charts";

const ROLE_LABELS: Record<Role, string> = {
  remaining: "Remaining",
  completed: "Completed",
  excluded: "Excluded",
};

const isRole = (role: string): role is Role => Role.safeParse(role).success;

type OrderVars = {
  slug: string;
  input: StatusOrderInput;
  /** The status the line stood above, when this write takes the line away. */
  removedLine?: number;
};

/**
 * One list for everything read off the status set (T-712): its order, the
 * block clear line drawn inside that order, and each status's chart role in
 * its own editor. Built on the Labels page so the two read as siblings.
 */
export function StatusesSection({ slug }: { slug: string }) {
  const statuses = useSuspenseQuery(statusesQuery(slug));
  const project = useSuspenseQuery(projectQuery(slug));
  const settings = useSuspenseQuery(insightsSettingsQuery(slug));
  // A heavier read than the list; the list does not wait for it.
  const usage = useQuery({
    ...statusUsageQuery(slug),
    enabled: useCan(slug, "status.usage"),
  });
  const canManage = useCan(slug, "status.manage");
  const queryClient = useQueryClient();

  const [open, setOpen] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The status New status has made while more was typed in it: what is typed is
  // a change to that one, not another new status.
  const [made, setMade] = useState<Status | null>(null);
  // Counts the New status rows opened: one closed since is not the one whose
  // answer comes.
  const newRow = useRef(0);
  // Until picked, a new status's colour follows its name and its chart role
  // follows its name and category.
  const [colorPicked, setColorPicked] = useState(false);
  const [rolePicked, setRolePicked] = useState(false);
  const [deleting, setDeleting] = useState<Status | null>(null);

  const lineStatusId = project.data.block_clear_status_id ?? null;
  const items = arrangementOf(statuses.data, lineStatusId);
  const byId = new Map(statuses.data.map((s) => [s.id, s]));
  const roleById = new Map(
    settings.data.roles.map((entry) => [entry.status_id, entry.role]),
  );
  const usageById = new Map(usage.data?.map((u) => [u.id, u]));

  const invalidateBlocks = () => {
    // Every card's blocked badge can move with the order or the line.
    queryClient.invalidateQueries({ queryKey: ["issues"] });
    queryClient.invalidateQueries({ queryKey: ["issue"] });
  };

  const reorder = useMutation({
    mutationFn: (vars: OrderVars) => api.reorderStatuses(vars.slug, vars.input),
    onMutate: async (vars) => {
      const statusesKey = statusesQuery(vars.slug).queryKey;
      const projectKey = projectQuery(vars.slug).queryKey;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: statusesKey, exact: true }),
        queryClient.cancelQueries({ queryKey: projectKey, exact: true }),
      ]);
      const previous = {
        statuses: queryClient.getQueryData(statusesKey),
        project: queryClient.getQueryData(projectKey),
      };
      // One render for both: the list is drawn from the two together, and
      // `Reorder` finishes a move only when the order it asked for shows up,
      // so a render with the rows moved and the line not yet would drop it.
      notifyManager.batch(() => {
        queryClient.setQueryData(statusesKey, (rows) => {
          if (!rows) return rows;
          const map = new Map(rows.map((row) => [row.id, row]));
          // The order says how far along each stands as well.
          return withProgress(
            vars.input.ids.flatMap((id, position) => {
              const row = map.get(id);
              return row ? [{ ...row, position }] : [];
            }),
          );
        });
        if (vars.input.block_clear_status_id !== undefined) {
          const line = vars.input.block_clear_status_id;
          queryClient.setQueryData(projectKey, (p) =>
            p ? { ...p, block_clear_status_id: line } : p,
          );
        }
      });
      return previous;
    },
    onError: (error, vars, previous) => {
      if (previous) {
        notifyManager.batch(() => {
          queryClient.setQueryData(
            statusesQuery(vars.slug).queryKey,
            previous.statuses,
          );
          queryClient.setQueryData(
            projectQuery(vars.slug).queryKey,
            previous.project,
          );
        });
      }
      toastFailure("Couldn't reorder the statuses", error);
    },
    // Here rather than in a `mutate()` callback, which TanStack calls only
    // while the page is still mounted: the Undo is owed either way.
    onSuccess: (_data, vars) => {
      const line = vars.removedLine;
      if (line === undefined) return;
      toast("Block clear line removed", {
        action: {
          label: "Undo",
          onClick: () => restoreLine(vars.slug, line),
        },
      });
    },
    onSettled: (_data, _error, vars) => {
      queryClient.invalidateQueries({
        queryKey: statusesQuery(vars.slug).queryKey,
      });
      queryClient.invalidateQueries({
        queryKey: projectQuery(vars.slug).queryKey,
      });
      invalidateBlocks();
    },
  });

  /** The line back above the status it stood above, in today's order. */
  function restoreLine(slug: string, line: number) {
    const rows = queryClient.getQueryData(statusesQuery(slug).queryKey);
    if (!rows?.some((row) => row.id === line)) return;
    reorder.mutate({
      slug,
      input: { ids: rows.map((row) => row.id), block_clear_status_id: line },
    });
  }

  const afterWrite = (slug: string) => {
    queryClient.invalidateQueries({ queryKey: statusesQuery(slug).queryKey });
    void invalidateInsights(queryClient, slug);
    // Issue rows and board cards embed status names and colours.
    queryClient.invalidateQueries({ queryKey: ["issues", slug] });
    // Remind-once moves rows in and out of the inbox (T-1001).
    queryClient.invalidateQueries({ queryKey: ["inbox"] });
  };

  /** The open row and what is in it, the name as a save sends it. */
  const held =
    open === null || draft === null
      ? null
      : { open, draft: { ...draft, name: draft.name.trim() } };
  const answered = useAnsweredSave(
    () => held,
    () => setOpen(null),
  );
  const refused = useRefusedSave({
    fields: ["name"],
    about: { conflict: "name" },
    form: open,
  });
  const save = useMutation({
    mutationFn: async (vars: {
      sent: Held;
      slug: string;
      id: number;
      patch: StatusUpdateInput | null;
      role: Role | null;
    }) => {
      const [patch, role] = await Promise.allSettled([
        vars.patch && api.updateStatus(vars.slug, vars.id, vars.patch),
        vars.role && api.setInsightsRole(vars.slug, vars.id, vars.role),
      ]);
      const failures: { message: FailureMessage; cause: unknown }[] = [];
      if (patch.status === "rejected") {
        failures.push({
          message: "Couldn't save the status",
          cause: patch.reason,
        });
      }
      if (role.status === "rejected") {
        failures.push({ message: ROLE_FAILURE, cause: role.reason });
      }
      return failures;
    },
    onMutate: refused.sending,
    onSuccess: (failures, vars, sending) => {
      for (const { message, cause } of failures) {
        refused.refuse(
          sending,
          message,
          cause,
          message === ROLE_FAILURE ? {} : undefined,
        );
      }
      if (failures.length === 0) answered(vars.sent);
      afterWrite(vars.slug);
      if (vars.patch?.category !== undefined) invalidateBlocks();
    },
    onError: (error, _vars, sending) =>
      refused.refuse(sending, "Couldn't save the status", error),
  });

  const create = useMutation({
    mutationFn: async (vars: {
      sent: Held;
      row: number;
      slug: string;
      role: Role | null;
    }) => {
      const { draft } = vars.sent;
      const created = await api.createStatus(vars.slug, {
        name: draft.name,
        category: draft.category,
        color: draft.color,
        remind_once: draft.category === "open" && draft.remindOnce,
      });
      const roleRefused = vars.role
        ? await api.setInsightsRole(vars.slug, created.id, vars.role).then(
            () => null,
            (cause: unknown) => ({ cause }),
          )
        : null;
      return { created, roleRefused };
    },
    onMutate: refused.sending,
    onSuccess: ({ created, roleRefused }, vars, sending) => {
      // A role still to save keeps the row open, as it does for a status that
      // was there before: Save sends it again.
      if (roleRefused !== null) {
        refused.refuse(sending, ROLE_FAILURE, roleRefused.cause, {});
      }
      const closed = roleRefused === null && answered(vars.sent);
      if (!closed && vars.row === newRow.current) setMade(created);
      afterWrite(vars.slug);
    },
    onError: (error, _vars, sending) =>
      refused.refuse(sending, "Couldn't create the status", error),
  });

  const remove = useMutation({
    mutationFn: (vars: { slug: string; id: number }) =>
      api.deleteStatus(vars.slug, vars.id),
    onSuccess: (_data, vars) => {
      setDeleting(null);
      // Another row may have been opened since.
      setOpen((now) => (now === vars.id ? null : now));
      afterWrite(vars.slug);
    },
    onError: (error, vars) => {
      toastFailure("Couldn't delete the status", error);
      queryClient.invalidateQueries({
        queryKey: statusUsageQuery(vars.slug).queryKey,
      });
    },
  });

  function sendOrder(next: Item[], removedLine?: number) {
    const input = orderRequest(next);
    const sameOrder = input.ids.every((id, i) => statuses.data[i]?.id === id);
    if (sameOrder && input.block_clear_status_id === lineStatusId) return;
    reorder.mutate({ slug, input, removedLine });
  }

  function savedDraft(status: Status): Draft {
    return {
      name: status.name,
      category: enumValue(status.category, "status category") as Category,
      color: status.color,
      role: roleById.get(status.id) ?? defaultInsightsRole(status),
      isDefault: status.is_default,
      remindOnce: status.remind_once,
    };
  }

  function toggle(status: Status) {
    if (open === status.id) return setOpen(null);
    setDraft(savedDraft(status));
    setOpen(status.id);
  }

  function startNew() {
    newRow.current += 1;
    setMade(null);
    setDraft({
      name: "",
      category: "open",
      color: labelColorFor(""),
      role: defaultInsightsRole({ name: "", category: "open" }),
      isDefault: false,
      remindOnce: false,
    });
    setColorPicked(false);
    setRolePicked(false);
    setOpen("new");
  }

  const editedNew = (next: Draft, picked?: "role" | "color"): Draft => {
    const name = next.name.trim();
    return {
      ...next,
      color:
        colorPicked || picked === "color" ? next.color : labelColorFor(name),
      role:
        rolePicked || picked === "role"
          ? next.role
          : defaultInsightsRole({ name, category: next.category }),
    };
  };

  /** Sends what the open row changes about `status`. */
  function saveChanges(status: Status) {
    if (held === null) return;
    const { draft } = held;
    const saved = savedDraft(status);
    const patch: StatusUpdateInput = {
      ...(draft.name !== status.name && { name: draft.name }),
      ...(draft.category !== saved.category && { category: draft.category }),
      ...(draft.color !== status.color && { color: draft.color }),
      ...(draft.isDefault !== status.is_default && {
        is_default: draft.isDefault,
      }),
      ...(draft.remindOnce !== status.remind_once && {
        remind_once: draft.remindOnce,
      }),
    };
    save.mutate({
      sent: held,
      slug,
      id: status.id,
      patch: Object.keys(patch).length > 0 ? patch : null,
      role: draft.role !== saved.role && isRole(draft.role) ? draft.role : null,
    });
  }

  const madeStatus = made && (byId.get(made.id) ?? made);
  const openStatus = typeof open === "number" ? byId.get(open) : undefined;
  const openDirty =
    openStatus !== undefined &&
    draft !== null &&
    !sameDraft(draft, savedDraft(openStatus));
  const newDirty =
    open === "new" &&
    draft !== null &&
    (madeStatus !== null
      ? !sameDraft(draft, savedDraft(madeStatus))
      : draft.name.trim() !== "" ||
        draft.category !== "open" ||
        draft.remindOnce ||
        colorPicked ||
        rolePicked);
  useDirtySource(() => openDirty || newDirty);

  const statusCount = statuses.data.length;
  /** What a screen reader hears once a move has landed, read off the new order. */
  function moved(index: number): string {
    const item = items[index];
    if (item === undefined) return "";
    if (item.kind === "line") {
      const at = byId.get(lineStatusOf(items) ?? -1);
      return at ? `Blocks now clear from ${at.name} down.` : "";
    }
    const status = byId.get(item.id);
    const position = items.filter((i) => i.kind === "status").indexOf(item) + 1;
    const line = items.findIndex((i) => i.kind === "line");
    const clears = line >= 0 ? index > line : status?.category === "closed";
    return `${status?.name}, position ${position} of ${statusCount}${clears ? ", clears blocks" : ""}.`;
  }

  const firstStatus = statuses.data[0];
  const deletingStatus = deleting;

  const rows = items.map((item) => {
    if (item.kind === "line") {
      return (
        <ClearLine
          key={LINE_ID}
          canManage={canManage}
          onRemove={() =>
            sendOrder(
              items.filter((i) => i.kind !== "line"),
              lineStatusOf(items) ?? undefined,
            )
          }
        />
      );
    }
    const status = byId.get(item.id) as Status;
    const isOpen = open === status.id;
    const saved = savedDraft(status);
    const dirty = isOpen && openDirty;
    return (
      <StatusRow
        key={status.id}
        slug={slug}
        status={status}
        shown={isOpen && draft ? draft : saved}
        progress={
          isOpen && draft
            ? progressAs(statuses.data, status.id, draft.category)
            : status.progress
        }
        isOpen={isOpen}
        uses={usageById.get(status.id)}
        canManage={canManage}
        onToggle={() => toggle(status)}
      >
        {isOpen && draft && (
          <StatusEditor
            draft={draft}
            saved={saved}
            firstStatus={firstStatus}
            onDraft={setDraft}
            refused={refused}
            submitLabel="Save"
            canSubmit={draft.name.trim() !== "" && dirty}
            pending={save.isPending}
            onCancel={() => setOpen(null)}
            deleteBlock={deleteBlock(
              slug,
              status,
              usageById.get(status.id),
              lineStatusId,
            )}
            onDelete={() => setDeleting(status)}
            onSubmit={() => saveChanges(status)}
          />
        )}
      </StatusRow>
    );
  });

  return (
    <section>
      <PageHead title="Statuses">
        {canManage && open !== "new" && (
          <Button variant="outline" onClick={startNew}>
            <PlusIcon /> New status
          </Button>
        )}
      </PageHead>
      <div className="todou-settings-group todou-settings-group--list-status">
        <List variant="collection" framed className="@container">
          {open === "new" && draft && (
            <ul>
              <ListItem asChild>
                {/* Its own list above the ordered one, which `Reorder` owns
                  whole, and so a block of its own in the groove. */}
                <li data-open="" className="todou-setting-row-item mb-1.5">
                  <div
                    data-open=""
                    className="todou-setting-row todou-setting-row--list-status todou-setting-row--new flex items-center"
                  >
                    {draft.name.trim() ? (
                      <StatusPill
                        status={{
                          name: draft.name.trim(),
                          color: draft.color,
                          category: draft.category,
                          progress: progressAs(
                            statuses.data,
                            null,
                            draft.category,
                          ),
                        }}
                      />
                    ) : (
                      <span className="todou-setting-row-unnamed">
                        New status
                      </span>
                    )}
                  </div>
                  <StatusEditor
                    draft={draft}
                    saved={null}
                    firstStatus={firstStatus}
                    onDraft={(next, picked) => {
                      if (picked === "role") setRolePicked(true);
                      if (picked === "color") setColorPicked(true);
                      setDraft(editedNew(next, picked));
                    }}
                    refused={refused}
                    submitLabel={madeStatus === null ? "Create" : "Save"}
                    canSubmit={
                      draft.name.trim() !== "" &&
                      (madeStatus === null || newDirty)
                    }
                    pending={create.isPending || save.isPending}
                    onCancel={() => setOpen(null)}
                    onSubmit={() => {
                      if (madeStatus !== null) return saveChanges(madeStatus);
                      if (held === null) return;
                      const { name, category, role } = held.draft;
                      create.mutate({
                        sent: held,
                        row: newRow.current,
                        slug,
                        role:
                          isRole(role) &&
                          role !== defaultInsightsRole({ name, category })
                            ? role
                            : null,
                      });
                    }}
                  />
                </li>
              </ListItem>
            </ul>
          )}
          {canManage ? (
            <Reorder
              items={items.map(itemId)}
              onMove={(step) => sendOrder(move(items, step))}
              canMove={(id) => !(openDirty && id === String(open))}
              canDrop={(id, to) => canPlace(items, id, to)}
              labels={{ moved: (_name, position) => moved(position - 1) }}
              asChild
            >
              <ul>{rows}</ul>
            </Reorder>
          ) : (
            <ul>{rows}</ul>
          )}
        </List>
        {lineStatusId === null && (
          <div className="todou-statuses-section-no-line flex flex-wrap items-center">
            <span>Blocks clear at any closed status.</span>
            {canManage && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => sendOrder(drawLine(items, statuses.data))}
              >
                Draw a line
              </Button>
            )}
          </div>
        )}
        <ConfirmDialog
          open={deletingStatus !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen) setDeleting(null);
          }}
          title="Delete this status?"
          description={
            deletingStatus && (
              <>
                <StatusPill status={deletingStatus} /> Burn charts will count
                time spent in it as unknown.
              </>
            )
          }
          confirmLabel="Delete status"
          destructive
          pending={remove.isPending}
          onConfirm={() => {
            if (deletingStatus) remove.mutate({ slug, id: deletingStatus.id });
          }}
        />
      </div>
    </section>
  );
}

const sameDraft = (a: Draft, b: Draft) =>
  a.name.trim() === b.name &&
  a.category === b.category &&
  a.color === b.color &&
  a.role === b.role &&
  a.isDefault === b.isDefault &&
  a.remindOnce === b.remindOnce;

const issuesLink = (slug: string, statusId: number) =>
  ({
    to: "/projects/$slug",
    params: { slug },
    // A closed status would otherwise land on the list's default, open.
    search: { status: String(statusId), category: "all" },
  }) as const;

/** Why the server would refuse a delete, first reason first; null if it would not. */
function deleteBlock(
  slug: string,
  status: Status,
  uses: StatusUsage | undefined,
  lineStatusId: number | null,
): ReactNode {
  if (uses && uses.issues > 0) {
    return (
      <>
        <Link
          {...issuesLink(slug, status.id)}
          className="todou-setting-row-count whitespace-nowrap"
        >
          {plural(uses.issues, "issue")} {uses.issues === 1 ? "is" : "are"} in
          it
        </Link>{" "}
        — move {uses.issues === 1 ? "it" : "them"} first.
      </>
    );
  }
  if (uses && uses.trashed > 0) {
    return `${plural(uses.trashed, "trashed issue")} ${uses.trashed === 1 ? "is" : "are"} still in it.`;
  }
  if (lineStatusId === status.id) {
    return "Blocks clear here — move the line first.";
  }
  return null;
}

/** How far along a status stands once it is saved as that; a new one is last. */
function progressAs(
  statuses: readonly Status[],
  id: number | null,
  category: Category,
): Status["progress"] {
  const saved = { id: id ?? -1, category, position: Number.POSITIVE_INFINITY };
  const all: Array<Pick<Status, "id" | "category" | "position">> =
    id === null
      ? [...statuses, saved]
      : statuses.map((s) => (s.id === id ? { ...s, category } : s));
  return withProgress(all).find((s) => s.id === saved.id)?.progress;
}

function exceptionText(
  category: string,
  role: string,
  remindOnce: boolean,
): string {
  const parts =
    category === "closed"
      ? ["closed"]
      : remindOnce
        ? ["reminds only once"]
        : [];
  const exception = roleException(
    { category } as Pick<Status, "category">,
    role,
  );
  if (exception !== null) {
    parts.push(
      exception === "excluded"
        ? "excluded from charts"
        : `${exception} in charts`,
    );
  }
  return parts.join(" · ");
}

function StatusRow({
  slug,
  status,
  shown,
  progress,
  isOpen,
  uses,
  canManage,
  onToggle,
  children,
}: {
  slug: string;
  status: Status;
  /** The saved status, or the open row's draft, which the row previews. */
  shown: Draft;
  progress: Status["progress"];
  isOpen: boolean;
  uses: StatusUsage | undefined;
  canManage: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const pillName = shown.name.trim() || status.name;
  const tags = exceptionText(shown.category, shown.role, shown.remindOnce);

  const body = (
    <>
      <StatusPill
        status={{
          name: pillName,
          color: shown.color,
          category: shown.category,
          progress,
        }}
      />
      {shown.isDefault && <Badge variant="outline">default</Badge>}
      {tags && <span className="todou-setting-row-note">{tags}</span>}
    </>
  );
  const bodyClass =
    "todou-setting-row-name flex min-w-0 flex-1 flex-wrap items-center self-stretch text-left";
  const count = uses && (
    <Link
      {...issuesLink(slug, status.id)}
      className="todou-setting-row-count whitespace-nowrap"
    >
      {plural(uses.issues, "issue")}
    </Link>
  );

  if (!canManage) {
    return (
      <ListItem asChild>
        <li
          data-readonly=""
          className="todou-setting-row todou-setting-row--list-status flex items-center touch:has-[a[href]]:min-h-touch"
        >
          <div className={bodyClass}>{body}</div>
          {count}
        </li>
      </ListItem>
    );
  }

  return (
    <ListItem asChild>
      <ReorderItem id={String(status.id)} name={status.name} asChild>
        <li
          data-open={isOpen ? "" : undefined}
          className="todou-setting-row-item"
        >
          <div
            data-open={isOpen ? "" : undefined}
            className="todou-setting-row todou-setting-row--list-status flex items-center"
          >
            <ReorderHandle />
            {/* In a window 320px wide a name and its count have the one place,
              between a finger's buttons: one over the other (T-1167). */}
            <div className="contents max-[359px]:flex max-[359px]:min-w-0 max-[359px]:flex-1 max-[359px]:flex-col max-[359px]:items-start max-[359px]:py-1">
              <button
                type="button"
                aria-expanded={isOpen}
                aria-label={`edit status ${status.name}`}
                className={bodyClass}
                onClick={onToggle}
              >
                {body}
              </button>
              {count}
            </div>
            <ReorderButtons />
            <Button
              variant="ghost"
              size="icon-xs"
              tabIndex={-1}
              aria-hidden
              onClick={onToggle}
            >
              <ChevronDownIcon className="todou-setting-row-chevron" />
            </Button>
          </div>
          {children}
        </li>
      </ReorderItem>
    </ListItem>
  );
}

/**
 * The block clear line, a seam between two rows: the status right below it
 * is `block_clear_status_id`. It moves the way a row does, by its handle or
 * its pair of buttons, which stand in the rows' columns.
 */
function ClearLine({
  canManage,
  onRemove,
}: {
  canManage: boolean;
  onRemove: () => void;
}) {
  const label = (
    // It wraps before it pushes the row's buttons out of a phone (T-1167).
    <span className="todou-statuses-section-clear-line-label flex items-center">
      Blocks clear below
      <InfoPopover label="About the block clear line">
        A card stops blocking others once it reaches a status below this line.
      </InfoPopover>
    </span>
  );
  const rule = (
    <span
      aria-hidden
      className="todou-statuses-section-clear-line-rule min-w-4 flex-1"
    />
  );
  if (!canManage) {
    return (
      <ListItem asChild>
        <li
          data-readonly=""
          className="todou-statuses-section-clear-line flex items-center"
        >
          {label}
          {rule}
        </li>
      </ListItem>
    );
  }
  return (
    <ListItem asChild>
      <ReorderItem id={LINE_ID} name="the block clear line" asChild>
        <li className="todou-statuses-section-clear-line flex items-center">
          <ReorderHandle />
          {label}
          {rule}
          <ReorderButtons />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Remove the block clear line"
            onClick={onRemove}
          >
            <XIcon />
          </Button>
        </li>
      </ReorderItem>
    </ListItem>
  );
}

function StatusEditor({
  draft,
  saved,
  firstStatus,
  onDraft,
  refused,
  submitLabel,
  canSubmit,
  pending,
  onCancel,
  deleteBlock,
  onDelete,
  onSubmit,
}: {
  draft: Draft;
  saved: Draft | null;
  firstStatus: Status | undefined;
  /** `picked` names the field the user chose outright, not by typing. */
  onDraft: (draft: Draft, picked?: "role" | "color") => void;
  refused: RefusedSave<"name">;
  submitLabel: string;
  canSubmit: boolean;
  pending: boolean;
  onCancel: () => void;
  deleteBlock?: ReactNode;
  onDelete?: () => void;
  onSubmit: () => void;
}) {
  const id = useId();
  const unknownRole = isRole(draft.role) ? null : draft.role;
  return (
    <form
      className="todou-setting-row-editor todou-setting-row-editor--list-status grid @xl:grid-cols-[minmax(0,24rem)_auto]"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) onSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) onCancel();
      }}
    >
      <div className="todou-setting-row-editor-fields">
        <div className="todou-setting-row-editor-field">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            {...refused.control("name")}
            value={draft.name}
            maxLength={60}
            onChange={(e) => {
              onDraft({ ...draft, name: e.target.value });
              refused.edited("name");
            }}
            placeholder="In Review"
            autoComplete="off"
            autoFocus
          />
          {refused.errorLine("name")}
        </div>
        <div className="todou-setting-row-editor-field">
          <Label id={`${id}-category`}>Category</Label>
          <RadioGroup
            aria-labelledby={`${id}-category`}
            value={draft.category}
            onValueChange={(category) =>
              onDraft({ ...draft, category: category as Category })
            }
            className="todou-setting-row-editor-options flex flex-wrap touch:gap-y-[calc(var(--orz-spacing-touch)-1rem)]"
          >
            {(
              [
                ["open", "Open"],
                ["closed", "Closed"],
              ] as const
            ).map(([value, text]) => (
              <div
                key={value}
                className="todou-setting-row-editor-option flex items-center"
              >
                <RadioGroupItem value={value} id={`${id}-category-${value}`} />
                <Label
                  htmlFor={`${id}-category-${value}`}
                  className="todou-setting-row-editor-option-label"
                >
                  {text}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </div>
        <div className="todou-setting-row-editor-field">
          <div className="todou-setting-row-editor-label-line flex items-center">
            <Label id={`${id}-role`}>In burn charts</Label>
            <InfoPopover label="About In burn charts">
              Charts recount their whole history with it, not only from today.
            </InfoPopover>
          </div>
          <div className="todou-setting-row-editor-role flex flex-wrap items-center">
            <RadioGroup
              aria-labelledby={`${id}-role`}
              value={draft.role}
              onValueChange={(role) => onDraft({ ...draft, role }, "role")}
              className="todou-setting-row-editor-options flex flex-wrap touch:gap-y-[calc(var(--orz-spacing-touch)-1rem)]"
            >
              {Role.options.map((role) => (
                <div
                  key={role}
                  className="todou-setting-row-editor-option flex items-center"
                >
                  <RadioGroupItem value={role} id={`${id}-role-${role}`} />
                  <Label
                    htmlFor={`${id}-role-${role}`}
                    className="todou-setting-row-editor-option-label"
                  >
                    {ROLE_LABELS[role]}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            {unknownRole && (
              <span className="todou-setting-row-editor-note">
                {unknownRole}
              </span>
            )}
          </div>
        </div>
        {(saved !== null || draft.category === "open") && (
          <div className="todou-setting-row-editor-field">
            {saved !== null && (
              <>
                <Label className="todou-setting-row-editor-option todou-setting-row-editor-option-label flex items-center">
                  <Checkbox
                    checked={draft.isDefault}
                    onCheckedChange={(checked) =>
                      onDraft({ ...draft, isDefault: checked === true })
                    }
                  />
                  New issues start here
                </Label>
                {saved.isDefault && !draft.isDefault && firstStatus && (
                  <p className="todou-setting-row-editor-note todou-setting-row-editor-note--with-status flex flex-wrap items-center">
                    Without a default they start in{" "}
                    <StatusPill status={firstStatus} />.
                  </p>
                )}
              </>
            )}
            {draft.category === "open" && (
              <Label className="todou-setting-row-editor-option todou-setting-row-editor-option-label flex items-center">
                <Checkbox
                  checked={draft.remindOnce}
                  onCheckedChange={(checked) =>
                    onDraft({ ...draft, remindOnce: checked === true })
                  }
                />
                Remind only once about specs and questions
              </Label>
            )}
          </div>
        )}
      </div>
      <div className="todou-setting-row-editor-field">
        <Label id={`${id}-color`}>Color</Label>
        <div>
          <ColorPickerPopover
            value={draft.color}
            onValueChange={(color) => onDraft({ ...draft, color }, "color")}
            format="hex"
            alpha={false}
            swatches={PRESET_COLORS}
            align="start"
            aria-label={`Color of ${draft.name.trim() || "new status"}`}
          />
        </div>
      </div>
      {refused.failures && (
        <div className="@xl:col-span-2">{refused.failures}</div>
      )}
      <div className="todou-setting-row-editor-foot flex flex-wrap items-center @xl:col-span-2">
        {onDelete && (
          <>
            <Button
              type="button"
              variant="outline"
              intent="danger"
              disabled={Boolean(deleteBlock)}
              onClick={onDelete}
            >
              <Trash2Icon /> Delete…
            </Button>
            {deleteBlock && (
              <span className="todou-setting-row-editor-note">
                {deleteBlock}
              </span>
            )}
          </>
        )}
        <span className="flex-1" />
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSubmit || pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
