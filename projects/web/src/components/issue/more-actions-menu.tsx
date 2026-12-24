import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { useNavigate } from "@tanstack/react-router";
import { formatRef, type Issue } from "@todou/shared";
import {
  EllipsisIcon,
  FolderInputIcon,
  LinkIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import {
  Children,
  createContext,
  type ReactNode,
  type Ref,
  type RefObject,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDeleteIssueMutation } from "@/api/issues.ts";
import { useRefPrefix } from "@/api/references.ts";
import { MoveIssueDialog } from "@/components/issue/move-issue-dialog.tsx";
import { IssueReferencesDialog } from "@/components/issue/references-dialog.tsx";
import { IssueTitle } from "@/components/shared/issue-title.tsx";

/**
 * The sidebar's overflow menu (T-248), holding what acts on the card as a
 * whole rather than on one of its fields.
 *
 * Every entry opens a dialog, so none is navigation and none needs an
 * `href`. An entry that did take the reader somewhere would have to be
 * `<DropdownMenuItem asChild><Link …>`, per AGENTS.md.
 */
type ActionDialog = "references" | "move" | "trash";

type Actions = {
  canMove: boolean;
  /** Opens one of the dialogs, focus returning to `from` when it closes. */
  open: (dialog: ActionDialog, from: HTMLElement | null) => void;
};

const ActionsContext = createContext<Actions | null>(null);

/**
 * Where the card's actions keep their dialogs: around everything that may
 * hold the menu, so a dialog outlives the surface its entry was picked on.
 * On a phone the menu sits in the Details sheet, which closes before the
 * dialog opens (T-800); a dialog living in the menu would close with it.
 */
export function IssueActionsHost({
  slug,
  issue,
  canMove,
  children,
}: {
  slug: string;
  issue: Issue;
  canMove: boolean;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const refPrefix = useRefPrefix(slug);
  const deleteIssue = useDeleteIssueMutation();
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const actions = useMemo<Actions>(
    () => ({
      canMove,
      open: (next, from) => {
        opener.current = from;
        setDialog(next);
      },
    }),
    [canMove],
  );

  // Radix hands focus back to whatever opened the dialog, and that is a menu
  // item which no longer exists — so it lands on <body> and Tab restarts at
  // the top of the page. The frame is what puts this after radix's own
  // restore; focusing synchronously here is overridden by it. A trigger the
  // sheet took away with it has nowhere to be given focus back.
  const onOpenChange = (open: boolean) => {
    if (open) return;
    setDialog(null);
    requestAnimationFrame(() => {
      if (opener.current?.isConnected) opener.current.focus();
    });
  };

  return (
    <ActionsContext.Provider value={actions}>
      {children}
      <IssueReferencesDialog
        slug={slug}
        issueNumber={issue.number}
        open={dialog === "references"}
        onOpenChange={onOpenChange}
      />
      {canMove && (
        <MoveIssueDialog
          slug={slug}
          issueNumber={issue.number}
          open={dialog === "move"}
          onOpenChange={onOpenChange}
        />
      )}
      <ConfirmDialog
        open={dialog === "trash"}
        onOpenChange={onOpenChange}
        title="Move this issue to the trash?"
        description={
          <>
            <strong>
              <span className="todou-code">
                {formatRef(refPrefix, issue.number)}
              </span>{" "}
              <IssueTitle item={issue} />
            </strong>{" "}
            disappears from lists, search and references, and every write to it
            is refused. Nothing is erased: you can restore it from the trash,
            and its number is never reused.
          </>
        }
        confirmLabel="Move to trash"
        destructive
        pending={deleteIssue.isPending}
        onConfirm={() =>
          deleteIssue.mutate(
            { slug, issueNumber: issue.number },
            {
              // Redirect after a mutation — the page we are standing on is
              // about to stop being reachable for most viewers.
              onSuccess: () =>
                navigate({ to: "/projects/$slug", params: { slug } }),
            },
          )
        }
      />
    </ActionsContext.Provider>
  );
}

/** One "add" entry of the sidebar's ⋯ (T-891): a block the card has none of. */
export type SidebarAdd = {
  key: "blocked-by" | "blocks" | "metadata";
  /** What the entry shows after its plus. */
  text: string;
  /** Its name, which says what is added and to what. */
  label: string;
  onSelect: () => void;
};

/**
 * The ⋯ at the end of the sidebar's first row (T-891): first the blocks the
 * card has none of yet, then what acts on the card as a whole. With nothing
 * to offer there is no button.
 */
export function SidebarMoreMenu({
  adds,
  children,
  triggerRef,
}: {
  adds: readonly SidebarAdd[];
  /** The card's own actions, a separator under the adds when both are here. */
  children?: ReactNode;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  // What an add opens next — a picker, a dialog — takes the focus as it
  // mounts, and the menu handing it back to ⋯ as it closes would take it away.
  const added = useRef(false);
  const hasActions = Children.toArray(children).length > 0;
  if (adds.length === 0 && !hasActions) return null;
  return (
    // Its own provider, so a sidebar drawn without the shell (the new-issue
    // page, a test, the browser baseline) still has one.
    <TooltipProvider delayDuration={300}>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                ref={triggerRef}
                variant="ghost"
                size="icon-sm"
                aria-label="More actions"
              >
                <EllipsisIcon />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>More actions</TooltipContent>
        </Tooltip>
        {/* The entries need far more room than the trigger's width, which is
            what the menu defaults to. */}
        <DropdownMenuContent
          className="w-auto"
          align="end"
          onCloseAutoFocus={(event) => {
            if (!added.current) return;
            added.current = false;
            event.preventDefault();
          }}
        >
          {adds.map((add) => (
            <DropdownMenuItem
              key={add.key}
              aria-label={add.label}
              onSelect={() => {
                added.current = true;
                add.onSelect();
              }}
            >
              <PlusIcon />
              {add.text}
            </DropdownMenuItem>
          ))}
          {adds.length > 0 && hasActions && <DropdownMenuSeparator />}
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
}

/**
 * The card page's ⋯: the adds the sidebar hands it, then the card's own
 * actions when `cardActions` allows them.
 */
export function IssueMoreActions({
  slug,
  issue,
  canMove,
  adds = [],
  cardActions = true,
  triggerRef,
  onBeforeDialog,
}: {
  slug: string;
  issue: Issue;
  canMove: boolean;
  adds?: readonly SidebarAdd[];
  /** All references, Move and Trash, which are whoever may delete the card's. */
  cardActions?: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Runs as a card action is picked, before its dialog opens. */
  onBeforeDialog?: () => void;
}) {
  const host = useContext(ActionsContext);
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  if (host === null) {
    // Mounted on its own — a test, a page without a host — it hosts itself.
    return (
      <IssueActionsHost slug={slug} issue={issue} canMove={canMove}>
        <IssueMoreActions
          slug={slug}
          issue={issue}
          canMove={canMove}
          adds={adds}
          cardActions={cardActions}
          triggerRef={trigger}
          onBeforeDialog={onBeforeDialog}
        />
      </IssueActionsHost>
    );
  }
  const pick = (dialog: ActionDialog) => {
    onBeforeDialog?.();
    host.open(dialog, trigger.current);
  };

  return (
    <SidebarMoreMenu adds={adds} triggerRef={trigger}>
      {cardActions && (
        <>
          <DropdownMenuItem onSelect={() => pick("references")}>
            <LinkIcon />
            All references
          </DropdownMenuItem>
          {host.canMove && (
            <DropdownMenuItem onSelect={() => pick("move")}>
              <FolderInputIcon />
              Move to another project…
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {/* What the retired "Danger zone" heading used to say: the rule
              above and the red below are all that is left to say it. */}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => pick("trash")}
          >
            <Trash2Icon />
            Move to trash…
          </DropdownMenuItem>
        </>
      )}
    </SidebarMoreMenu>
  );
}
