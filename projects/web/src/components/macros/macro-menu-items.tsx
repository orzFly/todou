import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@orz/ui/components/dropdown-menu";
import { Link } from "@tanstack/react-router";
import type { Macro, MacroKind } from "@todou/shared";
import type { ReactNode } from "react";
import { useMacros } from "@/api/macros.ts";

/**
 * The macros a menu in `slug` offers (T-1002), the reader's own first and
 * the project's shared ones after, then `children` below a separator. The two
 * groups are named only when both are there: one list needs no heading.
 *
 * A comment macro is a command, picked with `onPick`; an issue macro goes to
 * the new-issue page, so it is a link that a middle-click can open aside.
 *
 * `usable` leaves out what this reader could only be refused for (T-1092).
 */
export function MacroMenuItems({
  slug,
  kind,
  onPick,
  usable = () => true,
  children,
}: {
  slug: string;
  kind: MacroKind;
  onPick?: (macro: Macro) => void;
  usable?: (macro: Macro) => boolean;
  /** The entries under the macros, such as Manage macros…. */
  children?: ReactNode;
}) {
  const macros = useMacros(slug, kind);
  const mine = macros.mine.filter(usable);
  const shared = macros.shared.filter(usable);
  const named = mine.length > 0 && shared.length > 0;
  const projectName = shared[0]?.project?.name ?? slug;

  const item = (macro: Macro) =>
    kind === "issue" ? (
      <DropdownMenuItem key={macro.id} asChild>
        <Link
          to="/projects/$slug/issues/new"
          params={{ slug }}
          search={{ macro: macro.id }}
        >
          {macro.name}
        </Link>
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem key={macro.id} onSelect={() => onPick?.(macro)}>
        {macro.name}
      </DropdownMenuItem>
    );

  return (
    <>
      {mine.length > 0 && (
        <DropdownMenuGroup>
          {named && <DropdownMenuLabel>Yours</DropdownMenuLabel>}
          {mine.map(item)}
        </DropdownMenuGroup>
      )}
      {shared.length > 0 && (
        <DropdownMenuGroup>
          {named && <DropdownMenuLabel>{projectName}</DropdownMenuLabel>}
          {shared.map(item)}
        </DropdownMenuGroup>
      )}
      {(mine.length > 0 || shared.length > 0) && children !== undefined && (
        <DropdownMenuSeparator />
      )}
      {children}
    </>
  );
}
