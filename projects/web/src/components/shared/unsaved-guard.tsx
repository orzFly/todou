import { UnsavedChangesDialog } from "@orz/ui/components/unsaved-changes-dialog";
import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import {
  type ShouldBlockFn,
  useBlocker,
  useRouter,
} from "@tanstack/react-router";
import { useCallback } from "react";
import { isViewerStep } from "@/lib/viewer-history.ts";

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
 * block on every keystroke. They close over nothing but the registry and the
 * router, which is one object for the app's life.
 */
export function UnsavedChangesGuard() {
  const router = useRouter();
  const shouldBlock = useCallback<ShouldBlockFn>(
    ({ current, next }) =>
      !isViewerStep(
        // The router hands this predicate no history state, and the mark that
        // tells a viewer's entry from the page under it lives there (T-807).
        // Until a navigation commits, the router's history still stands on
        // the entry being left. `window.history` does too for a push or a
        // replace, but on the browser's back or forward the browser has
        // already moved, so there it holds the entry being entered — and
        // back and forward are how a reader steps onto or off a viewer entry;
        // the viewer's own writes skip this guard.
        { ...current, state: router.history.location.state },
        { ...next, state: window.history.state },
      ) && hasUnsavedWork({ current, next }),
    [router],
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
