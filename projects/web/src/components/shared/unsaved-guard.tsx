import { UnsavedChangesDialog } from "@orz/ui/components/unsaved-changes-dialog";
import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { type ShouldBlockFn, useBlocker } from "@tanstack/react-router";
import { useCallback } from "react";

/**
 * One guard for the whole app (T-317): a single `useBlocker` answers both
 * halves of "leaving". The history hands `enableBeforeUnload` the browser's
 * own `beforeunload` and lets it word the prompt, while `shouldBlockFn` is
 * asked before an in-app navigation commits — which is the last moment the
 * work still exists, since a later read would find the editor already rebuilt
 * from `initialValue` (see `markdown-editor.tsx`).
 *
 * Both predicates must keep one identity forever: `useBlocker` re-subscribes
 * whenever they change, so a fresh closure per render would churn the history
 * block on every keystroke. They close over nothing but the registry.
 */
export function UnsavedChangesGuard() {
  const shouldBlock = useCallback<ShouldBlockFn>(
    ({ current, next }) => hasUnsavedWork({ current, next }),
    [],
  );
  const shouldBlockUnload = useCallback(() => hasUnsavedWork(), []);
  const blocker = useBlocker({
    shouldBlockFn: shouldBlock,
    enableBeforeUnload: shouldBlockUnload,
    withResolver: true,
  });

  return (
    <UnsavedChangesDialog
      open={blocker.status === "blocked"}
      onProceed={() => blocker.proceed?.()}
      onStay={() => blocker.reset?.()}
    />
  );
}
