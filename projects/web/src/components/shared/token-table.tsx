import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { EmptyState } from "@orz/ui/components/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@orz/ui/components/table";
import { Timestamp } from "@orz/ui/components/timestamp";
import type { TokenListItem } from "@todou/shared";
import { useState } from "react";
import { UserChip } from "@/components/shared/user-chip.tsx";

const when = (iso: string | null) => (iso ? <Timestamp value={iso} /> : "—");

/*
 * Below @xl the table cannot fit its columns (a 390px phone showed Name and
 * Prefix, then cut Created in half and hid revoke), so each row restacks into
 * an entry: the cells run down the left, revoke stays top right, and the
 * header row is hidden — so the date cells name themselves. One DOM for both
 * shapes keeps every row, cell and button name the same.
 */
const narrowRow =
  "@max-xl:grid @max-xl:grid-cols-[1fr_auto] @max-xl:gap-x-3 @max-xl:gap-y-1 @max-xl:px-3 @max-xl:py-2.5";
const narrowCell = "@max-xl:col-start-1 @max-xl:p-0 @max-xl:whitespace-normal";
const narrowMeta = `${narrowCell} @max-xl:before:mr-1.5 @max-xl:before:text-foreground/70`;

/**
 * Active-token listing shared by the personal and agent token managers.
 * Revoking asks first: nothing brings a revoked token back.
 */
export function TokenTable({
  tokens,
  showHolder = false,
  showScopes = false,
  onRevoke,
}: {
  tokens: TokenListItem[];
  showHolder?: boolean;
  /** Only where tokens can carry scopes; an agent's never do. */
  showScopes?: boolean;
  /** Settles once the revoke does; the dialog waits for it. */
  onRevoke: (token: TokenListItem) => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  // Apart from `confirming`, so the dialog keeps its title while it fades out.
  const [target, setTarget] = useState<TokenListItem | null>(null);
  const [pending, setPending] = useState(false);

  if (tokens.length === 0) {
    return <EmptyState title="No active tokens" className="py-6" />;
  }
  return (
    <div className="@container">
      <Table className="@max-xl:block">
        <TableHeader className="@max-xl:hidden">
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
        <TableBody className="@max-xl:block">
          {tokens.map((token) => (
            <TableRow key={token.id} className={narrowRow}>
              {showHolder && (
                <TableCell className={narrowCell}>
                  <UserChip user={token.holder} />
                </TableCell>
              )}
              <TableCell className={`${narrowCell} @max-xl:font-medium`}>
                {token.name}
              </TableCell>
              {showScopes && (
                <TableCell className={`${narrowCell} @max-xl:empty:hidden`}>
                  {/* Printed as sent, so a scope this build does not know
                    yet still shows up rather than vanishing. */}
                  {token.scopes.length > 0 && (
                    <span className="flex flex-wrap gap-1">
                      {token.scopes.map((scope) => (
                        <Badge
                          key={scope}
                          variant="outline"
                          className="font-mono font-normal"
                        >
                          {scope}
                        </Badge>
                      ))}
                    </span>
                  )}
                </TableCell>
              )}
              <TableCell className={`${narrowCell} font-mono text-xs`}>
                {token.prefix}…
              </TableCell>
              <TableCell
                className={`${narrowMeta} text-xs text-muted-foreground @max-xl:before:content-['Created']`}
              >
                {when(token.created_at)}
              </TableCell>
              <TableCell
                className={`${narrowMeta} text-xs text-muted-foreground @max-xl:before:content-['Last_used']`}
              >
                {when(token.last_used_at)}
              </TableCell>
              <TableCell
                className={`${narrowMeta} text-xs text-muted-foreground @max-xl:before:content-['Expires']`}
              >
                {when(token.expires_at)}
              </TableCell>
              <TableCell className="text-right @max-xl:col-start-2 @max-xl:row-start-1 @max-xl:p-0">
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
