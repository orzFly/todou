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
import { clsx } from "clsx";
import { KeyRoundIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
import { ScopeChecklist } from "@/components/settings/scope-checklist.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

const when = (iso: string | null) => (iso ? <Timestamp value={iso} /> : "—");

/*
 * Where the columns do not fit, the rows restack into entries, as
 * `src/css/token-table.css` lays them out. One DOM for every shape keeps each
 * row, cell and button name the same; the date cells, whose heads are gone by
 * then, name themselves with their `data-label`.
 */
const CELL = "todou-token-table-cell";
const HOLDER = `${CELL} todou-token-table-holder`;
const NAME = `${CELL} todou-token-table-name`;
const SCOPES = `${CELL} todou-token-table-scopes`;
const PREFIX = `${CELL} todou-token-table-prefix`;
const DATE = `${CELL} todou-token-table-date`;
const ACTIONS = "todou-token-table-actions text-right";

/** What each optional column costs in width is `src/css/token-table.css`'s to find. */
const tableClass = (showHolder: boolean, showScopes: boolean) =>
  clsx(
    "todou-token-table",
    showHolder && "todou-token-table--holder",
    showScopes && "todou-token-table--scopes",
  );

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
      <Table className={tableClass(showHolder, showScopes)}>
        <TokenTableHeader showHolder={showHolder} showScopes={showScopes} />
        <TableBody className="todou-token-table-body">
          {SKELETON_ROWS.map((row) => (
            <TableRow
              key={row}
              className="todou-token-table-row"
              data-loading=""
            >
              {showHolder && (
                <TableCell className={HOLDER}>
                  <Skeleton className="h-5 w-24" />
                </TableCell>
              )}
              {/* Each block in a box as tall as the line it stands for —
                  the name's 20px, the prefix's 16px — so the restacked rows
                  below @xl are as tall as the real ones. */}
              <TableCell className={NAME}>
                <div className="flex h-5 items-center">
                  <Skeleton className="h-4 w-16" />
                </div>
              </TableCell>
              {showScopes && (
                <TableCell className={SCOPES}>
                  <Skeleton className="h-5 w-20" />
                </TableCell>
              )}
              <TableCell className={PREFIX}>
                <div className="flex h-4 items-center">
                  <Skeleton className="h-3.5 w-28" />
                </div>
              </TableCell>
              <TableCell className={DATE} data-label="Created">
                <Skeleton className="inline-block h-3.5 w-20 align-middle" />
              </TableCell>
              <TableCell className={DATE} data-label="Last used">
                <Skeleton className="inline-block h-3.5 w-16 align-middle" />
              </TableCell>
              <TableCell className={DATE} data-label="Expires">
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
  const refused = useRefusedSave({ fields: [], form: open ? token.id : null });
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
      <PopoverContent
        aria-label={`Scopes of ${token.name}`}
        align="end"
        className="w-96"
      >
        <form
          className="todou-token-table-scopes-form grid"
          onSubmit={(e) => {
            e.preventDefault();
            setPending(true);
            const sent = refused.sending();
            onSave(draft)
              .then(
                () => setOpen(false),
                (error) =>
                  refused.refuse(
                    sent,
                    `Couldn't change the scopes of ${token.name}`,
                    error,
                  ),
              )
              .finally(() => setPending(false));
          }}
        >
          <ScopeChecklist value={draft} onChange={setDraft} />
          {refused.failures}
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
  /**
   * Settles once the change does; the popover closes only on success, and says
   * itself why it did not.
   */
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
      <Table className={tableClass(showHolder, showScopes)}>
        <TokenTableHeader showHolder={showHolder} showScopes={showScopes} />
        <TableBody className="todou-token-table-body">
          {tokens.map((token) => (
            <TableRow key={token.id} className="todou-token-table-row">
              {showHolder && (
                <TableCell className={HOLDER}>
                  <UserChip user={token.holder} />
                </TableCell>
              )}
              <TableCell className={NAME}>{token.name}</TableCell>
              {showScopes && (
                <TableCell className={SCOPES}>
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
              <TableCell className={PREFIX}>{token.prefix}…</TableCell>
              <TableCell className={DATE} data-label="Created">
                {when(token.created_at)}
              </TableCell>
              <TableCell className={DATE} data-label="Last used">
                {when(token.last_used_at)}
              </TableCell>
              <TableCell className={DATE} data-label="Expires">
                {when(token.expires_at)}
              </TableCell>
              {/* On touch, the room orz's last cell leaves beside a small
                  button, wherever the row is an entry. */}
              <TableCell
                className={clsx(
                  ACTIONS,
                  showScopes
                    ? "touch:@max-[53.75rem]:pr-[calc((var(--orz-spacing-touch)-var(--orz-spacing-control-xs))/2)]"
                    : "touch:@max-xl:pr-[calc((var(--orz-spacing-touch)-var(--orz-spacing-control-xs))/2)]",
                )}
              >
                <div className="todou-token-table-buttons flex items-center justify-end">
                  {onEditScopes && canEditScopes?.(token) && (
                    <EditScopes
                      token={token}
                      onSave={(scopes) => onEditScopes(token, scopes)}
                    />
                  )}
                  <Button
                    variant="outline"
                    intent="danger"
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
