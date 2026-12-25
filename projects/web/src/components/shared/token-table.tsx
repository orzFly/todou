import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { EmptyState } from "@orz/ui/components/empty-state";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@orz/ui/components/popover";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@orz/ui/components/table";
import { Timestamp } from "@orz/ui/components/timestamp";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import type { TokenListItem, TokenScope } from "@todou/shared";
import { KeyRoundIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
import { ScopeChecklist } from "@/components/settings/scope-checklist.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";

const when = (iso: string | null) => (iso ? <Timestamp value={iso} /> : "—");

/*
 * Below @xl the rows restack into entries, as `src/css/token-table.css` lays
 * them out. One DOM for both shapes keeps every row, cell and button name the
 * same; the date cells, whose heads are gone by then, name themselves here.
 */
const CELL = "todou-token-table-cell";
const CREATED = `${CELL} todou-token-table-date @max-xl:before:content-['Created']`;
const LAST_USED = `${CELL} todou-token-table-date @max-xl:before:content-['Last_used']`;
const EXPIRES = `${CELL} todou-token-table-date @max-xl:before:content-['Expires']`;
const ACTIONS = "todou-token-table-actions text-right";

/** The column heads, shared with the skeleton so the two cannot disagree. */
function TokenTableHeader({
  showHolder,
  showScopes,
}: {
  showHolder: boolean;
  showScopes: boolean;
}) {
  return (
    <TableHeader className="todou-token-table-head">
      <TableRow>
        {showHolder && <TableHead>Holder</TableHead>}
        <TableHead>Name</TableHead>
        {showScopes && <TableHead>Scopes</TableHead>}
        <TableHead>Prefix</TableHead>
        <TableHead>Created</TableHead>
        <TableHead>Last used</TableHead>
        <TableHead>Expires</TableHead>
        <TableHead className="w-0" />
      </TableRow>
    </TableHeader>
  );
}

const SKELETON_ROWS = ["r1", "r2"];

/**
 * The table while its tokens are on the way: the real heads, then two rows
 * of the real cells, each holding a block the size of what it will hold —
 * the revoke button's 24px is what makes a row 33px (measured 2026-11-30).
 * Below @xl the rows restack exactly as the real ones do.
 */
export function TokenTableSkeleton({
  showHolder = false,
  showScopes = false,
}: {
  showHolder?: boolean;
  showScopes?: boolean;
}) {
  return (
    <DelayedSkeleton
      className="@container"
      aria-hidden
      data-testid="token-table-skeleton"
    >
      <Table className="todou-token-table">
        <TokenTableHeader showHolder={showHolder} showScopes={showScopes} />
        <TableBody className="todou-token-table-body">
          {SKELETON_ROWS.map((row) => (
            <TableRow
              key={row}
              className="todou-token-table-row"
              data-loading=""
            >
              {showHolder && (
                <TableCell className={CELL}>
                  <Skeleton className="h-5 w-24" />
                </TableCell>
              )}
              {/* Each block in a box as tall as the line it stands for —
                  the name's 20px, the prefix's 16px — so the restacked rows
                  below @xl are as tall as the real ones. */}
              <TableCell className={CELL}>
                <div className="flex h-5 items-center">
                  <Skeleton className="h-4 w-16" />
                </div>
              </TableCell>
              {showScopes && (
                <TableCell className={CELL}>
                  <Skeleton className="h-5 w-20" />
                </TableCell>
              )}
              <TableCell className={CELL}>
                <div className="flex h-4 items-center">
                  <Skeleton className="h-3.5 w-28" />
                </div>
              </TableCell>
              <TableCell className={CREATED}>
                <Skeleton className="inline-block h-3.5 w-20 align-middle" />
              </TableCell>
              <TableCell className={LAST_USED}>
                <Skeleton className="inline-block h-3.5 w-16 align-middle" />
              </TableCell>
              <TableCell className={EXPIRES}>
                <Skeleton className="inline-block h-3.5 w-14 align-middle" />
              </TableCell>
              <TableCell className={ACTIONS}>
                <Skeleton className="ms-auto h-6 w-[72px]" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </DelayedSkeleton>
  );
}

/**
 * The pencil that changes one token's scopes in place (T-640), a popover
 * because it edits one value where its trigger is. The boxes start from the
 * token's scopes each time it opens; a failed save keeps both open.
 */
function EditScopes({
  token,
  onSave,
}: {
  token: TokenListItem;
  onSave: (scopes: TokenScope[]) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TokenScope[]>(token.scopes);
  const [pending, setPending] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(token.scopes);
        setOpen(next);
      }}
    >
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Edit scopes of ${token.name}`}
              >
                <PencilIcon />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>Edit scopes</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent align="end" className="w-96">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setPending(true);
            // A failure is the caller's to toast; the popover stays for a retry.
            onSave(draft)
              .then(
                () => setOpen(false),
                () => {},
              )
              .finally(() => setPending(false));
          }}
        >
          <ScopeChecklist value={draft} onChange={setDraft} />
          <Button
            type="submit"
            size="sm"
            className="justify-self-end"
            disabled={pending}
          >
            Save scopes
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Active-token listing shared by the personal and agent token managers.
 * Revoking asks first: nothing brings a revoked token back.
 */
export function TokenTable({
  tokens,
  showHolder = false,
  showScopes = false,
  onRevoke,
  onEditScopes,
  canEditScopes,
}: {
  tokens: TokenListItem[];
  showHolder?: boolean;
  /** Only where tokens can carry scopes; an agent's never do. */
  showScopes?: boolean;
  /** Settles once the revoke does; the dialog waits for it. */
  onRevoke: (token: TokenListItem) => Promise<unknown>;
  /** Settles once the change does; the popover closes only on success. */
  onEditScopes?: (
    token: TokenListItem,
    scopes: TokenScope[],
  ) => Promise<unknown>;
  /** Which rows get the pencil: only a human's own tokens carry scopes. */
  canEditScopes?: (token: TokenListItem) => boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  // Apart from `confirming`, so the dialog keeps its title while it fades out.
  const [target, setTarget] = useState<TokenListItem | null>(null);
  const [pending, setPending] = useState(false);

  if (tokens.length === 0) {
    return (
      <EmptyState
        icon={KeyRoundIcon}
        title="No active tokens"
        className="todou-token-table-empty"
      />
    );
  }
  return (
    <div className="@container">
      <Table className="todou-token-table">
        <TokenTableHeader showHolder={showHolder} showScopes={showScopes} />
        <TableBody className="todou-token-table-body">
          {tokens.map((token) => (
            <TableRow key={token.id} className="todou-token-table-row">
              {showHolder && (
                <TableCell className={CELL}>
                  <UserChip user={token.holder} />
                </TableCell>
              )}
              <TableCell className={`${CELL} todou-token-table-name`}>
                {token.name}
              </TableCell>
              {showScopes && (
                <TableCell className={`${CELL} todou-token-table-scopes`}>
                  {/* Printed as sent, so a scope this build does not know
                    yet still shows up rather than vanishing. */}
                  {token.scopes.length > 0 && (
                    <span className="todou-token-table-scope-list flex flex-wrap">
                      {token.scopes.map((scope) => (
                        <Badge
                          key={scope}
                          variant="outline"
                          className="todou-token-table-scope"
                        >
                          {scope}
                        </Badge>
                      ))}
                    </span>
                  )}
                </TableCell>
              )}
              <TableCell className={`${CELL} todou-token-table-prefix`}>
                {token.prefix}…
              </TableCell>
              <TableCell className={CREATED}>
                {when(token.created_at)}
              </TableCell>
              <TableCell className={LAST_USED}>
                {when(token.last_used_at)}
              </TableCell>
              <TableCell className={EXPIRES}>
                {when(token.expires_at)}
              </TableCell>
              {/* On touch, the room orz's last cell leaves beside a small
                  button. */}
              <TableCell
                className={`${ACTIONS} touch:@max-xl:pr-[calc((var(--orz-spacing-touch)-var(--orz-spacing-control-xs))/2)]`}
              >
                <div className="todou-token-table-buttons flex items-center justify-end">
                  {onEditScopes && canEditScopes?.(token) && (
                    <EditScopes
                      token={token}
                      onSave={(scopes) => onEditScopes(token, scopes)}
                    />
                  )}
                  <Button
                    variant="destructive"
                    size="sm"
                    // Two holders may each have a token called "cli".
                    aria-label={
                      showHolder
                        ? `Revoke ${token.name} of ${token.holder.login}…`
                        : `Revoke ${token.name}…`
                    }
                    onClick={() => {
                      setTarget(token);
                      setConfirming(true);
                    }}
                  >
                    Revoke…
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={
          target === null
            ? ""
            : showHolder
              ? `Revoke ${target.name} of @${target.holder.login}?`
              : `Revoke ${target.name}?`
        }
        description="Anything that signs in with it stops working at once. A revoked token cannot be restored."
        confirmLabel="Revoke"
        destructive
        pending={pending}
        onConfirm={() => {
          if (target === null) return;
          setPending(true);
          // A failure is the caller's to toast; either way the question has
          // been answered.
          onRevoke(target)
            .catch(() => {})
            .finally(() => {
              setPending(false);
              setConfirming(false);
            });
        }}
      />
    </div>
  );
}
