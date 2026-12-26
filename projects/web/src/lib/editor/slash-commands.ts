import type { Completion, CompletionSource } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { commandCompletionSlot } from "@orz/query";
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
import { withLabel, withStatus, withStatusTarget } from "./face-completion.tsx";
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

/**
 * A command row that moves the card draws its status (T-926). orz's
 * `argumentOption` is never called for a command's name, so the rows are
 * redrawn on their way out of its source instead.
 */
function commandOption(completion: Completion, set: CommandSet): Completion {
  const target = set.targets.get(completion.label.slice(1));
  if (target === undefined) return completion;
  const { detail: _text, ...row } = completion;
  return withStatusTarget(row, target);
}

/**
 * Typed on a card with no spec they still parse, so the line can say why it
 * will not run; offered there, they would be offering nothing (T-1002).
 */
const SPEC_ROWS = new Set(["/approve", "/request-changes"]);

/** The `/` panel's source, for `editorCompletion` beside the others. */
export function commandCompletion(
  getSet: () => CommandSet | null,
): CompletionSource {
  const source = commandCompletionSource(
    () => getSet()?.registry ?? null,
    () => getSet()?.providers ?? null,
    { argumentOption: commandArgumentOption },
  );
  return (context) => {
    const result = source(context);
    const set = getSet();
    if (result === null || result instanceof Promise || set === null) {
      return result;
    }
    // An argument's value can spell a command's name too (a label called
    // `/done`), so only the panel that lists commands is redrawn.
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    if (commandCompletionSlot(set.registry, before)?.kind !== "command") {
      return result;
    }
    return {
      ...result,
      options: result.options
        .filter((row) => set.spec !== null || !SPEC_ROWS.has(row.label))
        .filter((row) => !set.refused.has(row.label.slice(1)))
        .map((row) => commandOption(row, set)),
    };
  };
}

/** The marks on command lines, broken ones included. */
export function commandMarks(getSet: () => CommandSet | null): Extension {
  return commandDecoration(
    () => getSet()?.registry ?? null,
    () => getSet()?.providers ?? null,
  );
}
