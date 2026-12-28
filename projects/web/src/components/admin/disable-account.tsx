import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminUser } from "@todou/shared";
import { useState } from "react";
import { toast } from "sonner";
import { adminUsersQuery, api } from "@/api/queries.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

/**
 * Disabling asks first: a person is signed out everywhere, and an agent's
 * tokens are revoked for good, neither of which Enable gives back (T-909).
 */
export function DisableAccount({ account }: { account: AdminUser }) {
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const disable = useMutation({
    mutationFn: () => api.disableAdminUser(account.id),
    onSuccess: () => {
      setConfirming(false);
      void queryClient.invalidateQueries({
        queryKey: adminUsersQuery.queryKey,
      });
      toast.success(`${account.login} disabled`);
    },
    onError: (error) => {
      setConfirming(false);
      toastFailure(`Couldn't disable ${account.login}`, error);
    },
  });
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        intent="danger"
        onClick={() => setConfirming(true)}
      >
        Disable…
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Disable ${account.login}?`}
        description={
          account.kind === "human"
            ? "They are signed out everywhere, and their agents stop working until they are re-enabled."
            : "Disabling revokes every token at once. Re-enabling does not bring them back."
        }
        confirmLabel="Disable"
        destructive
        pending={disable.isPending}
        onConfirm={() => disable.mutate()}
      />
    </>
  );
}
