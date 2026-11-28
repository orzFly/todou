import { FieldError } from "@orz/ui/components/field";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Input } from "@orz/ui/components/input";
import { List, ListItem } from "@orz/ui/components/list";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import type { Agent, Me } from "@todou/shared";
import { LoginInput } from "@todou/shared";
import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { AVATAR_SLOT, UserOption } from "@/components/shared/user-picker.tsx";

/**
 * "Which of my accounts is this for?" — asked by `todou login`'s two
 * authorization flows and by the access-request page (T-280).
 *
 * The candidates are only ever accounts the viewer holds: the agents they
 * own, plus themselves wherever the flow hands over `me`. That is not a UI
 * simplification but the whole security argument of the access page — a link
 * may suggest a login, and the account the write lands on still comes from
 * this list. `todou login` offers the viewer themselves, because minting a
 * token for your own machine is what that page is for; the access-request
 * page passes no `me`, so a grant there never lands on whoever opened it
 * (T-301).
 */

/** Who the minted token, or the new membership, will belong to. */
export type AuthTarget =
  | { kind: "me" }
  | { kind: "agent"; id: number }
  | { kind: "new"; login: string };

export type Selection =
  | { kind: "me" }
  | { kind: "agent"; id: number }
  | { kind: "new" }
  | null;

const LAST_AGENT_KEY = "todou.cli-auth.last-agent";

/** localStorage can be unavailable (private mode, blocked storage). */
export function readLastAgentId(): number | null {
  try {
    const id = Number(window.localStorage.getItem(LAST_AGENT_KEY));
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function rememberLastAgent(id: number): void {
  try {
    window.localStorage.setItem(LAST_AGENT_KEY, String(id));
  } catch {
    // Best-effort — the next authorization just won't be preselected.
  }
}

/**
 * The last authorized agent wins, then a sole agent; among several with no
 * history the user must pick explicitly. No agents at all lands on the
 * create form — the common case when setting up a brand-new machine.
 */
export function defaultSelection(
  agents: Agent[],
  lastAgentId: number | null,
): Selection {
  if (agents.length === 0) return { kind: "new" };
  if (lastAgentId !== null && agents.some((a) => a.id === lastAgentId)) {
    return { kind: "agent", id: lastAgentId };
  }
  return agents.length === 1 ? { kind: "agent", id: agents[0].id } : null;
}

/**
 * Picking who gets the token is the same question in every flow.
 *
 * `initial` overrides the default rule for a flow that knows better: the
 * access page is told which account hit the wall, and has no create form for
 * `defaultSelection`'s no-agents fallback to land on.
 */
export function useTargetSelection(
  agents: Agent[],
  lastAgentId: number | null,
  initial?: Selection,
) {
  // Disabled agents cannot receive tokens (the server refuses), so they are
  // not offered at all.
  const candidates = agents.filter((a) => a.disabled_at === null);
  const [selection, setSelection] = useState<Selection>(() =>
    initial === undefined ? defaultSelection(candidates, lastAgentId) : initial,
  );
  const [newLogin, setNewLogin] = useState("");
  const newLoginValid = LoginInput.safeParse(newLogin).success;
  const target: AuthTarget | null =
    selection === null
      ? null
      : selection.kind !== "new"
        ? selection
        : newLoginValid
          ? { kind: "new", login: newLogin }
          : null;
  return {
    candidates,
    selection,
    setSelection,
    newLogin,
    setNewLogin,
    newLoginValid,
    target,
  };
}

export type TargetSelection = ReturnType<typeof useTargetSelection>;

/** A selection as one radio value, and back. */
const radioValue = (selection: Selection): string =>
  selection === null
    ? ""
    : selection.kind === "agent"
      ? `agent:${selection.id}`
      : selection.kind;

const selectionFor = (value: string): Selection =>
  value === "me" || value === "new"
    ? { kind: value }
    : { kind: "agent", id: Number(value.slice("agent:".length)) };

const ROW = "flex cursor-pointer items-center gap-3 px-3 py-2.5";

export function AuthTargetFieldset({
  /** Left out where the viewer may not be the target at all (T-301). */
  me,
  picker,
  legend = "Authorize as",
  /** Left out where creating an account is not part of the flow (T-280). */
  allowNew = true,
}: {
  me?: Me;
  picker: TargetSelection;
  legend?: string;
  allowNew?: boolean;
}) {
  const { candidates, selection, setSelection, newLogin, setNewLogin } = picker;
  const id = useId();
  const headingId = `${id}-heading`;
  const errorId = `${id}-error`;
  const invalid =
    selection?.kind === "new" && newLogin !== "" && !picker.newLoginValid;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <GroupHeading asChild>
        <h2 id={headingId}>{legend}</h2>
      </GroupHeading>
      <List purpose="listbox" framed>
        <RadioGroup
          value={radioValue(selection)}
          onValueChange={(value) => setSelection(selectionFor(value))}
          aria-labelledby={headingId}
          // The rows stand apart by their own height and padding, as a list's
          // rows do, rather than by the group's gap between bare radios.
          className="gap-0 touch:gap-0 raymond:gap-0 raymond:touch:gap-0"
        >
          {candidates.map((agent) => (
            <ListItem
              key={agent.id}
              asChild
              selected={
                selection?.kind === "agent" && selection.id === agent.id
              }
            >
              <label className={ROW} htmlFor={`${id}-agent-${agent.id}`}>
                <RadioGroupItem
                  id={`${id}-agent-${agent.id}`}
                  value={radioValue({ kind: "agent", id: agent.id })}
                  aria-label={`${displayNameOf(agent)} @${agent.login}`}
                />
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {/* The badge only earns its place once `me` is in the list:
                      otherwise every row is an agent (T-236). */}
                  <UserOption user={agent} badge={me !== undefined} />
                </span>
              </label>
            </ListItem>
          ))}
          {allowNew ? (
            <ListItem asChild selected={selection?.kind === "new"}>
              <label className={ROW} htmlFor={`${id}-new`}>
                <RadioGroupItem
                  id={`${id}-new`}
                  value="new"
                  aria-label="New agent"
                />
                {/* The plus centred where the rows above have an avatar, and
                    the label where they have a name, so the list reads in
                    columns. */}
                <span className="flex items-center gap-2 whitespace-nowrap">
                  <span className={AVATAR_SLOT}>
                    <span className="flex w-5 justify-center">
                      <PlusIcon
                        className="size-4 text-muted-foreground"
                        aria-hidden
                      />
                    </span>
                  </span>
                  New agent
                </span>
                <Input
                  value={newLogin}
                  onChange={(e) => {
                    setNewLogin(e.target.value);
                    setSelection({ kind: "new" });
                  }}
                  onFocus={() => setSelection({ kind: "new" })}
                  placeholder="agent-login"
                  aria-label="New agent login"
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? errorId : undefined}
                  className="h-7 min-w-0 flex-1"
                  maxLength={64}
                />
              </label>
            </ListItem>
          ) : null}
          {me === undefined ? null : (
            <ListItem asChild selected={selection?.kind === "me"}>
              <label className={ROW} htmlFor={`${id}-me`}>
                <RadioGroupItem
                  id={`${id}-me`}
                  value="me"
                  aria-label={`${displayNameOf(me)} (yourself)`}
                />
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <UserOption user={me}>
                    <span className="ml-auto text-muted-foreground">
                      yourself
                    </span>
                  </UserOption>
                </span>
              </label>
            </ListItem>
          )}
        </RadioGroup>
      </List>
      {invalid ? (
        <FieldError id={errorId}>
          Logins are lowercase letters, digits, and dashes, not all digits.
        </FieldError>
      ) : null}
    </div>
  );
}
