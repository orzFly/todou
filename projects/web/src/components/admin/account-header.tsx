import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { AdminUser } from "@todou/shared";
import { ArrowLeftIcon, PowerIcon } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { adminUsersQuery, api } from "@/api/queries.ts";
import { AccountEditDialog } from "@/components/admin/account-edit-dialog.tsx";
import { DisableAccount } from "@/components/admin/disable-account.tsx";
import { UserAvatar } from "@/components/shared/user-chip.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";

export function BackToUsers() {
  return (
    // Where the title of the page it leads to stands.
    <div className="todou-page-head flex items-center">
      <Button variant="ghost" size="sm" asChild>
        {/* Exact: on an account's page beneath it, the way back is not the
            page the reader is on. */}
        <Link to="/admin/users" activeOptions={{ exact: true }}>
          <ArrowLeftIcon aria-hidden />
          Users
        </Link>
      </Button>
    </div>
  );
}

/** Who the page is about, as an agent's own page heads it (T-704). */
export function AccountHeader({
  account,
  self,
  onRenamed,
  children,
}: {
  account: AdminUser;
  self: boolean;
  onRenamed: (login: string) => void;
  /** Lines that belong to who the account is, under its name. */
  children?: ReactNode;
}) {
  const disabled = account.disabled_at !== null;
  return (
    <div className="space-y-4">
      <BackToUsers />
      <div className="todou-account-header flex min-w-0 flex-wrap items-center">
        <div className="todou-account-header-who flex min-w-0 flex-1 items-center">
          <UserAvatar
            user={account}
            badge
            className="size-10 shrink-0"
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <div className="todou-account-header-line flex min-w-0 flex-wrap items-center">
              <h1 className="todou-account-header-name truncate">
                <Link
                  to="/users/$ref"
                  params={{ ref: account.login }}
                  className="todou-plain-link"
                >
                  {account.display_name}
                </Link>
              </h1>
              {account.is_instance_admin && (
                <Badge variant="secondary" className="shrink-0">
                  Instance admin
                </Badge>
              )}
              {disabled && (
                <Badge variant="secondary" className="shrink-0">
                  Deactivated
                </Badge>
              )}
            </div>
            <div className="todou-account-header-login truncate">
              @{account.login}
              {account.email !== null && ` · ${account.email}`}
            </div>
          </div>
        </div>
        <div className="todou-account-header-actions flex shrink-0 items-center">
          {!self &&
            (disabled ? (
              <EnableAccountButton account={account} />
            ) : (
              <DisableAccount account={account} />
            ))}
          <AccountEditDialog account={account} onRenamed={onRenamed} />
        </div>
      </div>
      {children}
    </div>
  );
}

function EnableAccountButton({ account }: { account: AdminUser }) {
  const queryClient = useQueryClient();
  const enable = useMutation({
    mutationFn: () => api.enableAdminUser(account.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: adminUsersQuery.queryKey,
      });
      toast.success(`${account.login} reactivated`);
    },
    onError: (error) =>
      toastFailure(`Couldn't reactivate ${account.login}`, error),
  });
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={enable.isPending}
      onClick={() => enable.mutate()}
    >
      <PowerIcon /> Reactivate
    </Button>
  );
}
