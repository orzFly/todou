import { Label } from "@orz/ui/components/label";
import { Switch } from "@orz/ui/components/switch";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminUser } from "@todou/shared";
import { clsx } from "clsx";
import { toast } from "sonner";
import { adminUsersQuery, api } from "@/api/queries.ts";
import { FORM_WIDTH } from "@/components/settings-layout.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";

/**
 * Grant or revoke instance admin as the switch flips (T-909). Greyed on your
 * own page, which the server refuses, and for a disabled person who is not
 * an admin yet, whom it will not make one.
 */
export function InstanceAdminSwitch({
  account,
  self,
}: {
  account: AdminUser;
  self: boolean;
}) {
  const queryClient = useQueryClient();
  const name = account.display_name;
  const toggle = useMutation({
    mutationFn: (admin: boolean) => api.setInstanceAdmin(account.id, admin),
    onSuccess: (_saved, admin) => {
      void queryClient.invalidateQueries({
        queryKey: adminUsersQuery.queryKey,
      });
      toast(
        admin
          ? `${name} is now an instance admin`
          : `${name} is no longer an instance admin`,
        { action: { label: "Undo", onClick: () => toggle.mutate(!admin) } },
      );
    },
    onError: (error) =>
      toastFailure(`Couldn't change ${name}'s instance admin`, error),
  });
  const checked = toggle.isPending
    ? toggle.variables
    : account.is_instance_admin;
  const id = `admin-user-${account.id}-instance-admin`;
  return (
    <div
      className={clsx("flex items-center justify-between gap-4", FORM_WIDTH)}
    >
      <Label htmlFor={id}>Instance admin</Label>
      <Switch
        id={id}
        checked={checked}
        disabled={
          self ||
          (account.disabled_at !== null && !account.is_instance_admin) ||
          toggle.isPending
        }
        onCheckedChange={(admin) => toggle.mutate(admin)}
      />
    </div>
  );
}
