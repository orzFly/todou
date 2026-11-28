import { cn } from "@orz/ui";
import {
  FilterMenu,
  type FilterMenuBaseProps,
  type FilterMenuRow,
} from "@orz/ui/components/filter-menu";
import type { UserKind } from "@todou/shared";
import { ChevronDownIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { usePickerOrder } from "@/components/issue/picker-row.ts";
import { displayNameOf, UserAvatar } from "@/components/shared/user-chip.tsx";

/** What every user picker needs to know about a candidate. */
export type PickerUser = {
  id: number;
  login: string;
  display_name?: string;
  avatar_url?: string | null;
  kind?: UserKind;
};

/**
 * The avatar's column in a user row: the 20px avatar plus the 6px the bot
 * badge hangs past its right edge (UserAvatar), which is out of flow and would
 * otherwise sit in the gap, flush against the name. Every row takes the full
 * column whether or not it has a badge, so names start at one x down a list
 * that mixes people and agents, and a row with no avatar at all (Any assignee)
 * leaves the column empty to line up with them.
 */
export const AVATAR_SLOT = "inline-flex w-6.5 shrink-0";

/**
 * The one way a person is drawn wherever the reader is choosing one (T-677):
 * avatar, display name, `@login`. `lead="login"` swaps the two texts for the
 * completion panels, where the login is what gets typed and inserted, so it is
 * what the eye has to land on first.
 */
export function UserOption({
  user,
  badge = true,
  lead = "name",
  children,
}: {
  user: PickerUser;
  /**
   * Off only where every candidate is an agent: the badge is what tells the
   * two kinds apart, and a list of one kind gains nothing from it (T-236).
   */
  badge?: boolean;
  lead?: "name" | "login";
  /** Trailing content: a check slot, a note. */
  children?: ReactNode;
}) {
  const name = displayNameOf(user);
  const login = `@${user.login}`;
  return (
    <>
      {/* Decorative: the initials fallback would otherwise be read out glued
          to the name this row already carries. The badge keeps its own
          label, since it is the only thing telling a human from an agent. */}
      <span className={AVATAR_SLOT}>
        <UserAvatar user={user} badge={badge} aria-hidden />
      </span>
      {/* Short of room, the name gives way and the login never does: the
          login is what tells two people of one name apart. */}
      {lead === "login" ? (
        <>
          <span className="shrink-0">{login}</span>
          <span className="min-w-0 truncate text-muted-foreground">{name}</span>
        </>
      ) : (
        <>
          <span className="min-w-0 truncate">{name}</span>
          <span className="shrink-0 text-muted-foreground">{login}</span>
        </>
      )}
      {children}
    </>
  );
}

/** Case-insensitive, on either the display name or the login. */
export function matchesUser(user: PickerUser, query: string): boolean {
  const q = query.trim().toLowerCase();
  return (
    q === "" ||
    user.login.toLowerCase().includes(q) ||
    displayNameOf(user).toLowerCase().includes(q)
  );
}

/**
 * A trigger for a single-choice picker that reads like the Select it
 * replaced, showing who is picked.
 */
export function UserSelectTrigger({
  user,
  placeholder,
  size = "default",
  className,
  ...props
}: {
  user: PickerUser | undefined;
  /** Shown when nobody is picked. */
  placeholder: string;
  size?: "sm" | "default";
} & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "flex items-center justify-between gap-1.5 rounded-lg border border-input bg-transparent pr-2 pl-2.5 text-sm whitespace-nowrap transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 dark:hover:bg-input/50",
        size === "sm" ? "h-7 rounded-[min(var(--radius-md),10px)]" : "h-8",
        className,
      )}
      {...props}
    >
      {/* The name alone, as the Select it replaced showed. An avatar does not
          fit: the bot badge hangs 4px below it, and in a 28px or 32px trigger
          that lands on the bottom border. */}
      <span className="min-w-0 truncate">
        {user === undefined ? placeholder : displayNameOf(user)}
      </span>
      <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

type Row<U> = FilterMenuRow & ({ kind: "anyone" } | { kind: "user"; user: U });

/** What a picker forwards to the orz `Toolbar` holding it (T-797). */
export type PickerToolbarProps = Pick<
  FilterMenuBaseProps<FilterMenuRow>,
  "priority" | "toolbarActive" | "toolbarLabel" | "toolbarValue"
>;

/**
 * Every "pick a person" popover in the app (T-677), on orz's `FilterMenu`
 * (T-798), which owns the filter box, the rows, the checks, the keys and the
 * empty state.
 *
 * `multiple` keeps it open across picks (assigning several people in a row
 * beats reopening after each); otherwise a pick closes it. `multiple` without
 * `check` adds rather than selects: nothing is ever checked, and each pick
 * leaves the menu standing for the next.
 */
export function UserPicker<U extends PickerUser>({
  users,
  selectedIds,
  onPick,
  trigger,
  multiple = false,
  anyone,
  badge = true,
  check = true,
  busy = false,
  noun = "people",
  empty,
  partialIds,
  open: openProp,
  onOpenChange,
  defaultOpen = false,
  priority,
  toolbarActive,
  toolbarLabel,
  toolbarValue,
}: {
  users: U[];
  selectedIds: number[];
  /** Null is the `anyone` row. */
  onPick: (user: U | null) => void;
  trigger: ReactNode;
  multiple?: boolean;
  /**
   * Label of a leading row standing for nobody in particular, picked when
   * `selectedIds` is empty. Hidden while filtering: it matches no name.
   */
  anyone?: string;
  badge?: boolean;
  /** Off where picking adds rather than selects, so nothing stays checked. */
  check?: boolean;
  /** A write is pending or unavailable: disable the choices. */
  busy?: boolean;
  /** Plural, for the filter's placeholder and label. */
  noun?: string;
  /** What to say when there are no candidates at all. */
  empty?: string;
  /**
   * Picked on some of a selection's cards but not all (T-775): drawn partly
   * checked. Only a bulk picker passes it.
   */
  partialIds?: number[];
  /** Controlled open state, for opening it from somewhere other than `trigger`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Test-only, as on LabelPicker. */
  defaultOpen?: boolean;
} & PickerToolbarProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const open = openProp ?? innerOpen;
  const [query, setQuery] = useState("");

  const ordered = usePickerOrder(
    users.filter((user) => matchesUser(user, query)),
    partialIds === undefined ? selectedIds : [...selectedIds, ...partialIds],
    (user) => user.id,
    open,
    query,
  );
  const rows: Row<U>[] = [
    ...(anyone !== undefined && query.trim() === ""
      ? [{ id: "anyone", kind: "anyone", disabled: busy } as const]
      : []),
    ...ordered.map(
      (user) =>
        ({
          id: `user-${user.id}`,
          kind: "user",
          user,
          disabled: busy,
        }) as const,
    ),
  ];
  const picked = !check
    ? []
    : selectedIds.length === 0 && anyone !== undefined
      ? ["anyone"]
      : selectedIds.map((id) => `user-${id}`);
  const selection =
    multiple && check
      ? ({
          selection: "multiple",
          selectedIds: picked,
          mixedIds: (partialIds ?? []).map((id) => `user-${id}`),
        } as const)
      : ({ selection: "single", selectedId: picked[0] } as const);

  return (
    <FilterMenu<Row<U>>
      {...selection}
      open={open}
      onOpenChange={(next) => {
        setInnerOpen(next);
        onOpenChange?.(next);
      }}
      query={query}
      onQueryChange={setQuery}
      sections={[{ id: "people", rows }]}
      onSelect={(row, event) => {
        if (multiple) event.preventDefault();
        onPick(row.kind === "anyone" ? null : row.user);
      }}
      renderRow={(row) =>
        row.kind === "anyone" ? (
          <>
            <span className={AVATAR_SLOT} aria-hidden />
            <span className="min-w-0 truncate">{anyone}</span>
          </>
        ) : (
          <UserOption user={row.user} badge={badge} />
        )
      }
      placeholder={`Filter ${noun}…`}
      inputLabel={`Filter ${noun}`}
      listLabel={noun}
      empty={() =>
        users.length === 0 && empty !== undefined
          ? empty
          : `No matching ${noun}`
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
