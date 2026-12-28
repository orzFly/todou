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
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";

/**
 * "Which of my accounts is this for?" — asked by `todou login`'s two
 * authorization flows.
 *
 * The candidates are only ever accounts the viewer holds: the agents they
 * own, and themselves, because minting a token for your own machine is what
 * that page is for.
 */

/** Who the minted token will belong to. */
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

/** Picking who gets the token is the same question in both flows. */
export function useTargetSelection(
  agents: Agent[],
  lastAgentId: number | null,
) {
  // Disabled agents cannot receive tokens (the server refuses), so they are
  // not offered at all.
  const candidates = agents.filter((a) => a.disabled_at === null);
  const [selection, setSelection] = useState<Selection>(() =>
    defaultSelection(candidates, lastAgentId),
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

const ROW =
  "todou-auth-target todou-auth-target--kind-account flex items-center";

export function AuthTargetFieldset({
  me,
  picker,
}: {
  me: Me;
  picker: TargetSelection;
}) {
  const { candidates, selection, setSelection, newLogin, setNewLogin } = picker;
  const id = useId();
  const headingId = `${id}-heading`;
  const errorId = `${id}-error`;
  const invalid =
    selection?.kind === "new" && newLogin !== "" && !picker.newLoginValid;
  return (
    <div className="todou-auth-target-picker flex min-w-0 flex-col">
      <GroupHeading asChild>
        <h2 id={headingId}>Authorize as</h2>
      </GroupHeading>
      <List variant="listbox" framed>
        <RadioGroup
          value={radioValue(selection)}
          onValueChange={(value) => setSelection(selectionFor(value))}
          aria-labelledby={headingId}
          className="todou-auth-targets"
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
                <span className="todou-auth-target-identity flex min-w-0 flex-1 items-center">
                  <UserOption user={agent} />
                </span>
              </label>
            </ListItem>
          ))}
          <ListItem asChild selected={selection?.kind === "new"}>
            <label className={ROW} htmlFor={`${id}-new`}>
              <RadioGroupItem
                id={`${id}-new`}
                value="new"
                aria-label="New agent"
              />
              {/* The plus centred where the rows above have an avatar, and the
                  label where they have a name, so the list reads in columns. */}
              <span className="todou-auth-target-identity flex items-center whitespace-nowrap">
                <span className={AVATAR_SLOT}>
                  <span className="flex w-5 justify-center">
                    <PlusIcon className="todou-auth-target-icon" aria-hidden />
                  </span>
                </span>
                New agent
              </span>
              <Input
                {...VERBATIM_FIELD}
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
                className="todou-auth-target-input min-w-0 flex-1 touch:h-field-touch"
                maxLength={64}
              />
            </label>
          </ListItem>
          <ListItem asChild selected={selection?.kind === "me"}>
            <label className={ROW} htmlFor={`${id}-me`}>
              <RadioGroupItem
                id={`${id}-me`}
                value="me"
                aria-label={`${displayNameOf(me)} (yourself)`}
              />
              <span className="todou-auth-target-identity flex min-w-0 flex-1 items-center">
                <UserOption user={me}>
                  <span className="todou-auth-target-note ml-auto">
                    yourself
                  </span>
                </UserOption>
              </span>
            </label>
          </ListItem>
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
