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
 * tokens are revoked for good, neither of which Reactivate gives back (T-909).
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
      toast.success(`${account.login} deactivated`);
    },
    onError: (error) => {
      setConfirming(false);
      toastFailure(`Couldn't deactivate ${account.login}`, error);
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
        Deactivate…
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Deactivate ${account.login}?`}
        description={
          account.kind === "human"
            ? "They are signed out everywhere, and their agents stop working until they are reactivated."
            : "Deactivating revokes every token at once. Reactivating does not bring them back."
        }
        confirmLabel="Deactivate"
        destructive
        pending={disable.isPending}
        onConfirm={() => disable.mutate()}
      />
    </>
  );
}
