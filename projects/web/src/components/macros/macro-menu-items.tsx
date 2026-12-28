import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@orz/ui/components/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@orz/ui/components/hover-card";
import { Link } from "@tanstack/react-router";
import type { Macro, MacroKind } from "@todou/shared";
import { type ReactNode, useId, useState } from "react";
import { useMacros } from "@/api/macros.ts";
import { type CommandSet, macroProblem } from "@/lib/slash-commands.ts";
import { useLongPress } from "@/lib/use-long-press.ts";

/**
 * The macros a menu in `slug` offers (T-1002), the reader's own first and
 * the project's shared ones after, then `children` below a separator. The two
 * groups are named only when both are there: one list needs no heading.
 *
 * A comment macro is a command, picked with `onPick`; an issue macro goes to
 * the new-issue page, so it is a link that a middle-click can open aside.
 *
 * `usable` leaves out what this reader could only be refused for (T-1092).
 * One that this card refuses stays, greyed (T-1188).
 */
export function MacroMenuItems({
  slug,
  kind,
  onPick,
  usable = () => true,
  set = null,
  children,
}: {
  slug: string;
  kind: MacroKind;
  onPick?: (macro: Macro) => void;
  usable?: (macro: Macro) => boolean;
  /** Reads a comment macro as sending it will: without it none has a preview. */
  set?: CommandSet | null;
  /** The entries under the macros, such as Manage macros…. */
  children?: ReactNode;
}) {
  const macros = useMacros(slug, kind);
  const mine = macros.mine.filter(usable);
  const shared = macros.shared.filter(usable);
  const named = mine.length > 0 && shared.length > 0;
  const projectName = shared[0]?.project?.name ?? slug;
  /** Whose preview is up: one at a time, and at once where one already is. */
  const [peeked, setPeeked] = useState<number | null>(null);

  const item = (macro: Macro) =>
    kind === "issue" ? (
      <DropdownMenuItem key={macro.id} asChild>
        <Link
          to="/projects/$slug/issues/new"
          params={{ slug }}
          search={{ macro: macro.id }}
        >
          <Name>{macro.name}</Name>
        </Link>
      </DropdownMenuItem>
    ) : set === null ? (
      <DropdownMenuItem key={macro.id} onSelect={() => onPick?.(macro)}>
        <Name>{macro.name}</Name>
      </DropdownMenuItem>
    ) : (
      <PeekedMacro
        key={macro.id}
        macro={macro}
        problem={macroProblem(macro.body, set)}
        open={peeked === macro.id}
        openDelay={peeked === null ? FIRST_PEEK_MS : 0}
        onOpenChange={(open) =>
          setPeeked((now) => (open ? macro.id : now === macro.id ? null : now))
        }
        onPick={() => onPick?.(macro)}
      />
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
          {named && (
            <DropdownMenuLabel className="wrap-anywhere">
              {projectName}
            </DropdownMenuLabel>
          )}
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

/** A name that is one long word breaks too, rather than run past the menu. */
function Name({ children }: { children: string }) {
  return <span className="min-w-0 wrap-anywhere">{children}</span>;
}

/** So that a pointer on its way to a macro it knows meets nothing. */
const FIRST_PEEK_MS = 200;

/**
 * A comment macro, sent by a press, and a preview of it as it is written
 * (T-1188): beside the menu for a pointer that rests on it or the arrow keys,
 * over it for a finger held on it.
 */
function PeekedMacro({
  macro: { name, body },
  problem,
  open,
  openDelay,
  onOpenChange,
  onPick,
}: {
  macro: Macro;
  /** Why this card refuses it. */
  problem: string | null;
  open: boolean;
  openDelay: number;
  onOpenChange: (open: boolean) => void;
  onPick: () => void;
}) {
  const id = useId();
  const [held, setHeld] = useState(false);
  const longPress = useLongPress(() => {
    setHeld(true);
    onOpenChange(true);
  });
  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => {
        if (next) setHeld(false);
        onOpenChange(next);
      }}
      openDelay={openDelay}
      closeDelay={100}
    >
      {/* Round the item: a disabled one takes no pointer, and is the one whose
          reason is wanted. */}
      <HoverCardTrigger asChild>
        <div {...longPress}>
          <DropdownMenuItem
            disabled={problem !== null}
            textValue={name}
            aria-describedby={id}
            onSelect={onPick}
          >
            <Name>{name}</Name>
          </DropdownMenuItem>
        </div>
      </HoverCardTrigger>
      {/* For who cannot see the preview. */}
      <span id={id} hidden>
        {problem} {body}
      </span>
      <HoverCardContent
        side={held ? "top" : "left"}
        align="start"
        sideOffset={8}
        className="w-fit max-w-[min(28rem,100vw-1rem)] space-y-1.5"
      >
        {problem !== null && <p className="todou-hover-card-note">{problem}</p>}
        <p className="max-h-56 overflow-hidden wrap-anywhere whitespace-pre-wrap">
          {body}
        </p>
      </HoverCardContent>
    </HoverCard>
  );
}
