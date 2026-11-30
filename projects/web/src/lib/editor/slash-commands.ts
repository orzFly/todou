import type { Completion } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import {
  type CommandArgument,
  commandCompletionSource,
  commandDecoration,
} from "@orz/ui-codemirror/extensions/slash-commands";
import type {
  CommandSet,
  LabelOption,
  MemberOption,
  StatusOption,
} from "@/lib/slash-commands.ts";
import { withLabel, withStatus } from "./face-completion.tsx";
import { withUser } from "./user-completion.tsx";

/**
 * The editor half of slash commands (T-161) is `@orz/ui-codemirror`'s: a
 * panel to type them with, and the marks that set a command line apart from
 * prose. What is todou's is how an argument row looks, and that the
 * registry, which arrives with three async queries, comes in through a
 * getter: rebuilding the extensions whenever it changes would reconfigure
 * the editor mid-typing and close whatever panel was open.
 */

/**
 * Draws a status, a label or a person offered as an argument the way the
 * rest of the app does, from what `buildCommandRegistry`'s providers put on
 * each option.
 */
export function commandArgumentOption(
  completion: Completion,
  { option, spec }: CommandArgument,
): Completion {
  const source = "source" in spec ? spec.source : undefined;
  if (source === "status" && "status" in option) {
    return withStatus(completion, (option as StatusOption).status);
  }
  if (source === "label" && "label" in option) {
    return withLabel(completion, (option as LabelOption).label);
  }
  if (source === "member" && "user" in option) {
    return withUser(completion, (option as MemberOption).user);
  }
  return completion;
}

/** The `/` panel's source, for `editorCompletion` beside the others. */
export function commandCompletion(getSet: () => CommandSet | null) {
  return commandCompletionSource(
    () => getSet()?.registry ?? null,
    () => getSet()?.providers ?? null,
    { argumentOption: commandArgumentOption },
  );
}

/** The marks on command lines, broken ones included. */
export function commandMarks(getSet: () => CommandSet | null): Extension {
  return commandDecoration(
    () => getSet()?.registry ?? null,
    () => getSet()?.providers ?? null,
  );
}
