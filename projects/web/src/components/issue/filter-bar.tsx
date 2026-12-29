import { Button } from "@orz/ui/components/button";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@orz/ui/components/dropdown-menu";
import { Input } from "@orz/ui/components/input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@orz/ui/components/popover";
import {
  SegmentedControl,
  SegmentedControlCount,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  Toolbar,
  ToolbarButton,
  ToolbarItem,
  ToolbarLabel,
  ToolbarMenu,
  ToolbarMenuButton,
  ToolbarSpacer,
  useToolbar,
} from "@orz/ui/components/toolbar";
import {
  OverflowName,
  OverflowValue,
} from "@orz/ui/components/toolbar/overflow";
import { Link } from "@tanstack/react-router";
import type {
  IssueCounts,
  Label as LabelType,
  Member,
  Status,
} from "@todou/shared";
import {
  ArrowDownUpIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleDotIcon,
  FilterIcon,
  Rows3Icon,
  TagIcon,
  Trash2Icon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import {
  csvToIds,
  effectiveCategory,
  effectiveGroup,
  effectiveSort,
  type IssueSearch,
  idsToCsv,
  toggleId,
} from "@/api/issues.ts";
import { LabelPicker } from "@/components/issue/label-picker.tsx";
import { ProjectCommands } from "@/components/issue/project-commands.tsx";
import { StatusPill } from "@/components/issue/status-pill.tsx";
import { ToolbarToggle } from "@/components/shared/toolbar-toggle.tsx";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { UserPicker } from "@/components/shared/user-picker.tsx";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";

type Category = "open" | "closed" | "all";

export type FilterBarProps = {
  slug: string;
  /** Only an admin sees the whole project's trash, so only they get its link. */
  isAdmin: boolean;
  search: IssueSearch;
  counts: IssueCounts;
  statuses: Status[];
  labels: LabelType[];
  members: Member[];
  /** What the text filter holds; the list page owns it and debounces it into
      the URL, because the rows narrow themselves by it in the meantime. */
  typed: string;
  onTyped: (value: string) => void;
  onChange: (next: IssueSearch) => void;
  /** Ahead of everything: the way to the places, where they are not on screen (T-936). */
  lead?: ReactNode;
};

/**
 * The list's toolbar on its own, where nothing can be selected: as padded
 * and as tall as the `SelectionBar` that holds the same parts elsewhere, so
 * the page skeleton has one height to stand in for.
 */
export function FilterBar(props: FilterBarProps) {
  return (
    <Toolbar aria-label="Issues" className="todou-issue-list-toolbar">
      <FilterBarParts {...props} />
    </Toolbar>
  );
}

/**
 * The list's toolbar parts (T-797): a `SelectionBar` takes them as its idle
 * content, a plain `Toolbar` around them otherwise. What does not fit goes
 * into the bar's ⋯ in the order the priorities give — the project's own
 * actions first, then the view, then the filters, the category last — so the
 * bar never wraps onto a second line.
 */
export function FilterBarParts({
  slug,
  isAdmin,
  search,
  counts,
  statuses,
  labels,
  members,
  typed,
  onTyped,
  onChange,
  lead,
}: FilterBarProps) {
  const category = effectiveCategory(search);
  const selectedStatuses = csvToIds(search.status) ?? [];
  // Open lists only open statuses: a closed one picked under Open could only
  // ever empty the list (T-797).
  const offered =
    category === "all"
      ? statuses
      : statuses.filter((s) => s.category === category);
  const { sort, order } = effectiveSort(search);
  const sortKey = `${sort}-${order}`;
  const grouped = effectiveGroup(search) === "status";

  return (
    <>
      {lead}
      <SegmentedControl
        aria-label="Category"
        value={category}
        onValueChange={(next) =>
          onChange(withCategory(search, next as Category, statuses))
        }
        priority={4}
        toolbarActive={category !== "open"}
      >
        <SegmentedControlItem value="open">
          <CircleDotIcon />
          Open<SegmentedControlCount>{counts.open}</SegmentedControlCount>
        </SegmentedControlItem>
        <SegmentedControlItem value="closed">
          <CheckCircle2Icon />
          Closed<SegmentedControlCount>{counts.closed}</SegmentedControlCount>
        </SegmentedControlItem>
        <SegmentedControlItem value="all">All</SegmentedControlItem>
      </SegmentedControl>

      <ToolbarSpacer />

      <TextFilter typed={typed} onTyped={onTyped} />

      <ToolbarMenu
        icon={<CircleDashedIcon />}
        label="Status"
        value={pickedValue(
          selectedStatuses,
          (id) => statuses.find((s) => s.id === id)?.name,
        )}
        active={selectedStatuses.length > 0}
        priority={3}
      >
        {offered.map((s) => (
          <DropdownMenuCheckboxItem
            key={s.id}
            checked={selectedStatuses.includes(s.id)}
            // Several are picked in a row, so a pick leaves the menu open.
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() =>
              onChange({
                ...search,
                status: idsToCsv(toggleId(selectedStatuses, s.id)),
              })
            }
          >
            {/* What gives way to the box before it. */}
            <span className="flex min-w-0">
              <StatusPill status={s} />
            </span>
          </DropdownMenuCheckboxItem>
        ))}
      </ToolbarMenu>

      <LabelAndAssigneeFilters
        search={search}
        labels={labels}
        members={members}
        onChange={onChange}
      />

      <ToolbarMenu
        icon={<ArrowDownUpIcon />}
        label="Sort"
        value={SORTS.find((choice) => choice.key === sortKey)?.name}
        // In the order a list always opens in there is nothing to say of it,
        // and the filters keep their words (T-1187).
        iconOnly={sortKey === DEFAULT_SORT}
        active={sortKey !== DEFAULT_SORT}
        priority={2}
      >
        <DropdownMenuRadioGroup
          value={sortKey}
          onValueChange={(key) => {
            const picked = SORTS.find((choice) => choice.key === key);
            if (picked)
              onChange({ ...search, sort: picked.sort, order: picked.order });
          }}
        >
          {SORTS.map((choice) => (
            <DropdownMenuRadioItem key={choice.key} value={choice.key}>
              {choice.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </ToolbarMenu>

      {/* Grouping only exists in the open-category view (T-88). */}
      {category === "open" && (
        <ToolbarToggle
          value="grouped"
          on={grouped}
          priority={2}
          // Grouped is the default, so it is the ungrouped list that counts.
          active={!grouped}
          onToggle={() =>
            onChange({ ...search, group: grouped ? "none" : undefined })
          }
        >
          <Rows3Icon />
          <ToolbarLabel>Grouped</ToolbarLabel>
        </ToolbarToggle>
      )}

      <ProjectCommands
        slug={slug}
        crowded
        // Admin-only, because only they see the whole project's trash. An
        // author with deleted cards of their own reaches the same view by URL
        // or through `todou issue list --deleted`.
        more={
          isAdmin ? (
            <DropdownMenuItem asChild>
              <Link
                to="/projects/$slug"
                params={{ slug }}
                search={{ deleted: true }}
              >
                <Trash2Icon />
                Trash
              </Link>
            </DropdownMenuItem>
          ) : undefined
        }
      />
    </>
  );
}

/** The two filters the list's bar and the board's (T-1190) both have, as they stand on either. */
export function LabelAndAssigneeFilters({
  search,
  labels,
  members,
  onChange,
}: Pick<FilterBarProps, "search" | "labels" | "members" | "onChange">) {
  const selectedLabels = csvToIds(search.label) ?? [];
  const selectedAssignee = members.find((m) => m.user.id === search.assignee);
  const assigneeName =
    selectedAssignee === undefined
      ? undefined
      : displayNameOf(selectedAssignee.user);
  const labelsValue = pickedValue(
    selectedLabels,
    (id) => labels.find((l) => l.id === id)?.name,
  );
  return (
    <>
      {/* Not check items like Status: a project's labels grow with its cards,
          and orz gives a set that grows a FilterMenu with a box to filter it
          (Overlays, "Ticks and picks"). The same picker as Edit labels (T-744). */}
      <LabelPicker
        allLabels={labels}
        selected={labels.filter((l) => selectedLabels.includes(l.id))}
        onToggle={(l) =>
          onChange({
            ...search,
            label: idsToCsv(toggleId(selectedLabels, l.id)),
          })
        }
        priority={3}
        toolbarActive={selectedLabels.length > 0}
        toolbarLabel={
          <span className="todou-filter-bar-overflow-name flex items-center">
            <TagIcon />
            Labels
          </span>
        }
        toolbarValue={labelsValue}
        trigger={
          <ToolbarMenuButton
            icon={<TagIcon />}
            label="Labels"
            value={labelsValue}
          />
        }
      />

      <UserPicker
        users={members.map((m) => m.user)}
        selectedIds={search.assignee === undefined ? [] : [search.assignee]}
        onPick={(user) =>
          onChange({ ...search, assignee: user === null ? undefined : user.id })
        }
        title="Assignees"
        anyone="Any assignee"
        priority={3}
        toolbarActive={selectedAssignee !== undefined}
        toolbarLabel={
          // Its row in the ⋯ leads with its icon, as the menus beside it do.
          <span className="todou-filter-bar-overflow-name flex items-center">
            <UserIcon />
            Assignee
          </span>
        }
        toolbarValue={assigneeName ?? "Any assignee"}
        trigger={
          <ToolbarMenuButton
            icon={<UserIcon />}
            label="Assignee"
            value={
              assigneeName === undefined ? undefined : (
                <span className="block max-w-32 truncate">{assigneeName}</span>
              )
            }
          />
        }
      />
    </>
  );
}

const SORTS: {
  key: string;
  name: string;
  sort: NonNullable<IssueSearch["sort"]>;
  order: NonNullable<IssueSearch["order"]>;
}[] = [
  { key: "created-desc", name: "Newest", sort: "created", order: "desc" },
  { key: "created-asc", name: "Oldest", sort: "created", order: "asc" },
  {
    key: "updated-desc",
    name: "Recently updated",
    sort: "updated",
    order: "desc",
  },
  { key: "number-asc", name: "Number ↑", sort: "number", order: "asc" },
  { key: "number-desc", name: "Number ↓", sort: "number", order: "desc" },
];

const DEFAULT_SORT = "updated-desc";

/** A menu's value on the bar: the one name picked, or how many. */
function pickedValue(
  ids: number[],
  nameOf: (id: number) => string | undefined,
): string | undefined {
  if (ids.length === 0) return undefined;
  if (ids.length === 1) return nameOf(ids[0] as number) ?? "1";
  return String(ids.length);
}

/**
 * The search for another category, keeping only the statuses that belong to
 * it: a status picked under Open would make Closed empty with no way out on
 * the screen (T-797). Open is the default, so it maps to a clean URL.
 */
export function withCategory(
  search: IssueSearch,
  next: Category,
  statuses: readonly Status[],
): IssueSearch {
  const kept = (csvToIds(search.status) ?? []).filter((id) =>
    statuses.some(
      (s) => s.id === id && (next === "all" || s.category === next),
    ),
  );
  return {
    ...search,
    category: next === "open" ? undefined : next,
    status: idsToCsv(kept),
  };
}

/** A filter value on its button, cut short so one word cannot take the bar. */
function quoted(text: string): string {
  const shown = text.length > 16 ? `${text.slice(0, 16)}…` : text;
  return `“${shown}”`;
}

/**
 * The text filter of the list (T-797) and of its trash (T-1137), a button
 * like the filters beside it rather than a second box beside the header's
 * search: it opens a box that narrows the list as it is typed in, and keeps
 * what was typed when it closes. Moved into the ⋯ it is a row there, and
 * opens against the ⋯.
 */
export function TextFilter({
  typed,
  onTyped,
}: {
  typed: string;
  onTyped: (value: string) => void;
}) {
  const toolbar = useToolbar();
  const moreRef = toolbar?.overflowTriggerRef;
  const trigger = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Opened from its row in the ⋯ rather than from its button on the bar:
  // the box stands against the ⋯, and the focus goes back there.
  const fromMore = useRef(false);
  // What the button shows is the value it was opened with until the box
  // closes. Shown live, every keystroke would widen it, and the bar would
  // move it, or its neighbours, into the ⋯ from under the open box.
  const [opened, setOpened] = useState<string | null>(null);
  const open = opened !== null;
  const value = opened ?? typed.trim();
  const setOpen = (next: boolean) => setOpened(next ? typed.trim() : null);

  // A new one at each opening, as `FilterMenu` makes its own: Radix takes the
  // trigger as the anchor whenever it re-registers it, and only a different
  // object makes it take this one back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `open` renews it per opening
  const anchor = useMemo(() => {
    const element = () =>
      (fromMore.current ? moreRef?.current : null) ?? trigger.current;
    return {
      current: {
        get contextElement() {
          return element() ?? undefined;
        },
        getBoundingClientRect: () =>
          element()?.getBoundingClientRect() ?? new DOMRect(),
      },
    };
  }, [moreRef, open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ToolbarItem
        ref={trigger}
        priority={3}
        active={value !== ""}
        overflow={({ close }) => (
          <DropdownMenuItem
            onSelect={() => {
              close({ restoreFocus: false });
              fromMore.current = true;
              // Once the ⋯ menu has let go of the focus, which the box takes.
              const was = typed.trim();
              queueMicrotask(() => setOpened(was));
            }}
          >
            <FilterIcon />
            <OverflowName marked={false}>Keyword</OverflowName>
            {value !== "" && (
              <OverflowValue active>{quoted(value)}</OverflowValue>
            )}
          </DropdownMenuItem>
        )}
      >
        <PopoverTrigger
          asChild
          onClick={() => {
            fromMore.current = false;
          }}
        >
          <ToolbarButton
            className="todou-filter-bar-keyword"
            data-valued={value === "" ? undefined : ""}
          >
            <FilterIcon />
            <ToolbarLabel className="todou-filter-bar-keyword-name">
              Keyword
            </ToolbarLabel>
            {value !== "" && <span>{quoted(value)}</span>}
          </ToolbarButton>
        </PopoverTrigger>
      </ToolbarItem>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        aria-label="Keyword"
        align="start"
        className="todou-filter-bar-popover flex w-72 items-center"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          // Safari on a phone would scroll the page to it, as it does for the
          // header's search (T-1236).
          input.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          if (fromMore.current) {
            event.preventDefault();
            moreRef?.current?.focus();
          }
          fromMore.current = false;
        }}
      >
        <Input
          ref={input}
          type="search"
          {...VERBATIM_FIELD}
          aria-label="Title or body contains"
          placeholder="Title or body contains…"
          value={typed}
          onChange={(event) => onTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              setOpen(false);
            }
            // The popover closes on Escape; a search field would also empty
            // itself, and what was typed is kept.
            if (event.key === "Escape") event.preventDefault();
          }}
          className="flex-1 [&::-webkit-search-cancel-button]:appearance-none"
        />
        {typed !== "" && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Clear"
            onClick={() => {
              onTyped("");
              input.current?.focus();
            }}
          >
            <XIcon />
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
