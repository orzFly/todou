import { toast } from "sonner";

/**
 * Words for an action that did not happen (T-859): "Couldn't …", the verb
 * T-758 chose for a failed load and @orz/ui writes into its own failures. The
 * type holds every call site to it; a sentence opening any other way does not
 * compile.
 */
export type FailureMessage = `Couldn't ${string}`;

/**
 * What goes under a failure's sentence, never into it: an error's own words,
 * or a reason already written as text.
 */
export function detailText(detail: unknown): string {
  return detail instanceof Error ? detail.message : String(detail);
}

/**
 * The toast for a failed action. Every `toast.error` in `src` goes through
 * here; `test/failure-wording.test.ts` fails on one that does not.
 */
export function toastFailure(message: FailureMessage, detail?: unknown): void {
  if (detail === undefined) {
    toast.error(message);
    return;
  }
  toast.error(message, { description: detailText(detail) });
}
