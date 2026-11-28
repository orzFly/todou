import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import { useNavigate } from "@tanstack/react-router";
import { formatRef, type Issue } from "@todou/shared";
import {
  EllipsisIcon,
  FolderInputIcon,
  LinkIcon,
  Trash2Icon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDeleteIssueMutation } from "@/api/issues.ts";
import { useRefPrefix } from "@/api/references.ts";
import { MoveIssueDialog } from "@/components/issue/move-issue-dialog.tsx";
import { IssueReferencesDialog } from "@/components/issue/references-dialog.tsx";
import { SidebarSection } from "@/components/issue/sidebar-section.tsx";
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
              <span className="font-mono">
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

export function IssueMoreActions({
  slug,
  issue,
  canMove,
  onBeforeDialog,
}: {
  slug: string;
  issue: Issue;
  canMove: boolean;
  /** Runs as an entry is picked, before its dialog opens. */
  onBeforeDialog?: () => void;
}) {
  const host = useContext(ActionsContext);
  const trigger = useRef<HTMLButtonElement>(null);
  if (host === null) {
    // Mounted on its own — a test, a page without a host — it hosts itself.
    return (
      <IssueActionsHost slug={slug} issue={issue} canMove={canMove}>
        <IssueMoreActions
          slug={slug}
          issue={issue}
          canMove={canMove}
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
    <SidebarSection
      name="more-actions"
      title="More actions"
      action={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={trigger}
              variant="ghost"
              size="icon-xs"
              aria-label="More actions"
            >
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          {/* The entries need far more room than the trigger's width, which is
              what the menu defaults to and which here is a 24px square. */}
          <DropdownMenuContent className="w-auto" align="end">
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
          </DropdownMenuContent>
        </DropdownMenu>
      }
    />
  );
}
