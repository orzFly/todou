import { Button } from "@orz/ui/components/button";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { SelectButton } from "@orz/ui/components/select";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import type { Agent, Me, TokenScope } from "@todou/shared";
import { clsx } from "clsx";
import { useId, useState } from "react";
import { ScopeChecklist } from "@/components/settings/scope-checklist.tsx";
import { FORM_WIDTH } from "@/components/settings-layout.tsx";
import {
  expiresAtFrom,
  TokenExpirySelect,
} from "@/components/shared/token-expiry-select.tsx";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { UserPicker } from "@/components/shared/user-picker.tsx";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

export type IssueTokenInput = {
  name: string;
  expires_at: string | null;
  /** Empty for an agent's token: an agent's never carry any. */
  scopes: TokenScope[];
  /** The agent picked under Generate for; null for one of my own. */
  agent: Agent | null;
};

/**
 * The issue form of Personal access tokens and of an agent's page. With
 * `holders` it asks whom the token is for and, for my own, which scopes it
 * carries; without, the page's agent is the holder and there is nothing to
 * scope.
 */
export function IssueTokenForm({
  holders,
  pending,
  onIssue,
}: {
  /** Me and my active agents; absent on an agent's own page. */
  holders?: { me: Me; agents: Agent[] };
  pending: boolean;
  /**
   * Settles once the write does; the form clears only if it succeeded, and
   * holds nothing typed since. A refusal is the form's to say.
   */
  onIssue: (input: IssueTokenInput) => Promise<unknown>;
}) {
  const id = useId();
  const [issueFor, setIssueFor] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("never");
  const [scopes, setScopes] = useState<TokenScope[]>([]);

  const agents = holders?.agents ?? [];
  const agent = agents.find((a) => a.id === issueFor) ?? null;
  const scoped = holders !== undefined && agent === null;
  const draft = { issueFor, name, expiry, scopes };
  const issued = useAnsweredSave(
    () => draft,
    () => {
      setName("");
      setExpiry("never");
      setScopes([]);
    },
  );
  const refused = useRefusedSave({ fields: ["name"] });
  // Picking which tokens are listed moves the address and leaves the form.
  useDirtySource(
    () => name.trim() !== "",
    ({ current, next }) =>
      current.routeId === next.routeId &&
      current.params.login === next.params.login,
  );

  return (
    <form
      className={clsx("space-y-5", FORM_WIDTH)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        const sent = refused.sending();
        onIssue({
          name,
          expires_at: expiresAtFrom(expiry),
          scopes: scoped ? scopes : [],
          agent,
        }).then(
          () => issued(draft),
          (error) => refused.refuse(sent, "Couldn't generate the token", error),
        );
      }}
    >
      {/* grid-cols-1, not the implicit auto column: that one widens to the
          picked name, which never wraps. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {holders && agents.length > 0 && (
          <div className="space-y-2 sm:col-span-2">
            <Label asChild>
              <span id={`${id}-for`}>Generate for</span>
            </Label>
            <UserPicker
              users={[holders.me, ...agents]}
              selectedIds={[agent?.id ?? holders.me.id]}
              onPick={(user) => {
                if (user === null) return;
                setIssueFor(user.id === holders.me.id ? null : user.id);
                // An agent's token can never carry scopes.
                if (user.id !== holders.me.id) setScopes([]);
              }}
              trigger={
                <SelectButton
                  aria-labelledby={`${id}-for ${id}-for-value`}
                  className="w-full sm:w-64"
                >
                  {/* The name alone: the bot badge hangs below the avatar,
                      onto the button's bottom border. */}
                  <span id={`${id}-for-value`} className="min-w-0 truncate">
                    {displayNameOf(agent ?? holders.me)}
                  </span>
                </SelectButton>
              }
            />
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            {...VERBATIM_FIELD}
            {...refused.control("name")}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              refused.edited("name");
            }}
            placeholder="e.g. cli, ci"
            required
          />
          {refused.errorLine("name")}
        </div>
        <div className="space-y-2">
          <Label asChild>
            <span>Expiration</span>
          </Label>
          <TokenExpirySelect value={expiry} onChange={setExpiry} />
        </div>
      </div>

      {scoped && <ScopeChecklist value={scopes} onChange={setScopes} />}

      {refused.failures}

      <Button type="submit" disabled={pending}>
        Generate token
      </Button>
    </form>
  );
}
