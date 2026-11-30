import { Button } from "@orz/ui/components/button";
import { Checkbox } from "@orz/ui/components/checkbox";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { List, ListItem } from "@orz/ui/components/list";
import {
  type Agent,
  type Me,
  TOKEN_SCOPES,
  type TokenScope,
} from "@todou/shared";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";
import {
  expiresAtFrom,
  TokenExpirySelect,
} from "@/components/shared/token-expiry-select.tsx";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { UserPicker } from "@/components/shared/user-picker.tsx";

export type IssueTokenInput = {
  name: string;
  expires_at: string | null;
  /** Empty for an agent's token: an agent's never carry any. */
  scopes: TokenScope[];
  /** The agent picked under Issue for; null for one of my own. */
  agent: Agent | null;
};

/**
 * What each scope grants, the one thing its name does not say. Iterated in
 * `TOKEN_SCOPES` order, so a new scope only needs its line here.
 */
function scopeDescription(scope: TokenScope): string {
  switch (scope) {
    case "agents:act":
      return "Make requests as one of your agents by sending x-todou-act-as.";
    case "agents:create":
      return "Create the agent you name, owned by you, if no account has that login yet.";
    default:
      return "";
  }
}

/**
 * Creating an agent is only reachable by acting as it, so the two move
 * together: one ticks the other on, the other takes it off.
 */
function toggleScope(
  current: TokenScope[],
  scope: TokenScope,
  on: boolean,
): TokenScope[] {
  const next = new Set(current);
  if (on) {
    next.add(scope);
    if (scope === "agents:create") next.add("agents:act");
  } else {
    next.delete(scope);
    if (scope === "agents:act") next.delete("agents:create");
  }
  return TOKEN_SCOPES.filter((s) => next.has(s));
}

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
  /** Settles once the write does; the form clears only if it succeeded. */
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

  return (
    <form
      className="max-w-xl space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onIssue({
          name,
          expires_at: expiresAtFrom(expiry),
          scopes: scoped ? scopes : [],
          agent,
        }).then(
          () => {
            setName("");
            setExpiry("never");
            setScopes([]);
          },
          // The caller's onError has said why; the draft stays for a retry.
          () => {},
        );
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {holders && agents.length > 0 && (
          <div className="space-y-2 sm:col-span-2">
            <Label asChild>
              <span id={`${id}-for`}>Issue for</span>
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
                <Button
                  variant="outline"
                  aria-labelledby={`${id}-for ${id}-for-value`}
                  className="w-full justify-between sm:w-64"
                >
                  {/* The name alone: the bot badge hangs below the avatar,
                      onto the button's bottom border. */}
                  <span id={`${id}-for-value`} className="min-w-0 truncate">
                    {displayNameOf(agent ?? holders.me)}
                  </span>
                  <ChevronDownIcon
                    data-icon="inline-end"
                    className="text-muted-foreground"
                  />
                </Button>
              }
            />
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. cli, ci"
            required
          />
        </div>
        <div className="space-y-2">
          <Label asChild>
            <span>Expiration</span>
          </Label>
          <TokenExpirySelect value={expiry} onChange={setExpiry} />
        </div>
      </div>

      {scoped && (
        <fieldset className="space-y-2">
          <legend className="mb-2 font-medium text-ui">Scopes</legend>
          <List purpose="collection" framed>
            <ul>
              {TOKEN_SCOPES.map((scope) => (
                <ListItem key={scope} asChild>
                  <li>
                    <label
                      htmlFor={`${id}-${scope}-box`}
                      className="flex cursor-pointer items-start gap-3 px-3 py-2.5"
                    >
                      {/* The margin sits outside the box: on the input
                          itself it would push the box off its own tick. */}
                      <span className="mt-0.5 flex">
                        <Checkbox
                          id={`${id}-${scope}-box`}
                          aria-labelledby={`${id}-${scope}`}
                          aria-describedby={`${id}-${scope}-grants`}
                          checked={scopes.includes(scope)}
                          onCheckedChange={(checked) =>
                            setScopes(
                              toggleScope(scopes, scope, checked === true),
                            )
                          }
                        />
                      </span>
                      <span className="min-w-0 space-y-0.5">
                        <span
                          id={`${id}-${scope}`}
                          className="block font-mono text-ui-sm"
                        >
                          {scope}
                        </span>
                        <span
                          id={`${id}-${scope}-grants`}
                          className="block text-muted-foreground text-ui-sm"
                        >
                          {scopeDescription(scope)}
                        </span>
                      </span>
                    </label>
                  </li>
                </ListItem>
              ))}
            </ul>
          </List>
        </fieldset>
      )}

      <Button type="submit" disabled={pending}>
        Issue token
      </Button>
    </form>
  );
}
