import { type Query, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { meQuery } from "@/api/queries.ts";
import { refusedBy } from "@/lib/refused.ts";

const failed = ({ state }: Query) => state.status === "error";

/**
 * Keeps the account's read and the page's in step, both ways.
 *
 * An account can be shut out while its page is open, and the page's own reads
 * are the first to be refused (T-1300). The account's is asked again then,
 * and `AuthedLayout` answers for the whole app.
 *
 * What failed while the account could not be read stays in the cache as
 * failed, and a page that suspends on such a read throws again without
 * asking. It is asked anew once the account is there.
 */
export function useAccountWatch(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const cache = queryClient.getQueryCache();
    const account = () => cache.find({ queryKey: meQuery.queryKey });
    let away = account()?.state.status === "error";
    return cache.subscribe((event) => {
      if (event.type !== "updated") return;
      const { query, action } = event;
      if (query === account()) {
        if (action.type === "error") away = true;
        if (action.type !== "success" || !away) return;
        away = false;
        void queryClient.resetQueries({ type: "inactive", predicate: failed });
        // Not reset: a page kept for its draft is standing on these.
        void queryClient.invalidateQueries({
          type: "active",
          predicate: failed,
        });
      } else if (action.type === "error" && !away && refusedBy(action.error)) {
        void queryClient.invalidateQueries(
          { queryKey: meQuery.queryKey, exact: true },
          { cancelRefetch: false },
        );
      }
    });
  }, [queryClient]);
}
