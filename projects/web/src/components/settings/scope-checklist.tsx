import { Checkbox } from "@orz/ui/components/checkbox";
import { List, ListItem } from "@orz/ui/components/list";
import { TOKEN_SCOPES, type TokenScope } from "@todou/shared";
import { useId } from "react";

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
    case "auth":
      return "Manage your tokens and your agents' tokens, approve CLI logins, and make and revoke invite links. Revoking this token does not revoke the ones it generated.";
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
 * The scopes of one of my own tokens, as a list of boxes: in the issue form,
 * and in the popover that changes an existing token's (T-640). `onChange`
 * always receives the scopes in `TOKEN_SCOPES` order.
 */
export function ScopeChecklist({
  value,
  onChange,
}: {
  value: TokenScope[];
  onChange: (next: TokenScope[]) => void;
}) {
  const id = useId();
  return (
    <fieldset className="todou-scope-checklist">
      <legend className="todou-scope-checklist-legend mb-2">Scopes</legend>
      <List variant="collection" framed>
        <ul>
          {TOKEN_SCOPES.map((scope) => (
            <ListItem key={scope} asChild>
              <li>
                <label
                  htmlFor={`${id}-${scope}-box`}
                  className="todou-scope-option flex items-start"
                >
                  {/* The margin sits outside the box: on the input
                      itself it would push the box off its own tick. */}
                  <span className="mt-0.5 flex">
                    <Checkbox
                      id={`${id}-${scope}-box`}
                      aria-labelledby={`${id}-${scope}`}
                      aria-describedby={`${id}-${scope}-grants`}
                      checked={value.includes(scope)}
                      onCheckedChange={(checked) =>
                        onChange(toggleScope(value, scope, checked === true))
                      }
                    />
                  </span>
                  <span className="todou-scope-option-text min-w-0">
                    <span
                      id={`${id}-${scope}`}
                      className="todou-scope-option-name block"
                    >
                      {scope}
                    </span>
                    <span
                      id={`${id}-${scope}-grants`}
                      className="todou-scope-option-note block"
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
  );
}
