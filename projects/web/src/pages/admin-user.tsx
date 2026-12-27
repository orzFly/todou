import { Badge } from "@orz/ui/components/badge";
import { EmptyState } from "@orz/ui/components/empty-state";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import type { AdminUser } from "@todou/shared";
import { UserIcon } from "lucide-react";
import { adminUsersQuery, meQuery } from "@/api/queries.ts";
import { AccountAgents } from "@/components/admin/account-agents.tsx";
import {
  AccountHeader,
  BackToUsers,
} from "@/components/admin/account-header.tsx";
import { DisableAccount } from "@/components/admin/disable-account.tsx";
import { InstanceAdminSwitch } from "@/components/admin/instance-admin-switch.tsx";
import { ProjectLimitSection } from "@/components/admin/project-limit-section.tsx";
import { SignInSection } from "@/components/admin/sign-in-section.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { byDisplayName } from "@/lib/admin-accounts.ts";
import { useAccountAt } from "@/lib/use-account-at.ts";

/** One account's admin page (T-909). */
export function AdminUserPage() {
  const { login } = useParams({ from: "/authed/admin/users/$login" });
  return <AdminUserPanel login={login} />;
}

/** The page below its route, so the tests can mount it without one. */
export function AdminUserPanel({ login }: { login: string }) {
  const accounts = useSuspenseQuery(adminUsersQuery).data;
  const me = useSuspenseQuery(meQuery).data;
  const navigate = useNavigate();
  const account = useAccountAt(accounts, login);

  if (account === undefined) {
    return (
      <div className="space-y-4">
        <BackToUsers />
        <EmptyState icon={UserIcon} title={`No account called @${login}`} />
      </div>
    );
  }

  const self = account.id === me.id;
  const human = account.kind === "human";
  const agents = accounts
    .filter((a) => a.kind === "machine" && a.owner?.id === account.id)
    .sort(byDisplayName);
  const owner =
    account.owner === null
      ? undefined
      : accounts.find((a) => a.id === account.owner?.id);

  return (
    <div className="max-w-2xl space-y-8">
      <AccountHeader
        account={account}
        self={self}
        // The URL is the login, so a rename has to carry the page along or
        // the next render finds no account here.
        onRenamed={(next) =>
          navigate({
            to: "/admin/users/$login",
            params: { login: next },
            replace: true,
            // The same page under its new address, unsaved words and all.
            ignoreBlocker: true,
          })
        }
      >
        {!human && owner !== undefined && <OwnerRow owner={owner} />}
      </AccountHeader>
      {human && (
        <>
          <InstanceAdminSwitch account={account} self={self} />
          <SignInSection account={account} self={self} />
          <ProjectLimitSection key={account.id} account={account} />
          {agents.length > 0 && <AccountAgents agents={agents} />}
        </>
      )}
      {!self && account.disabled_at === null && (
        <DisableAccount account={account} />
      )}
    </div>
  );
}

/** Why an agent whose own row is fine cannot sign in: its owner's row. */
function OwnerRow({ owner }: { owner: AdminUser }) {
  return (
    <div className="todou-account-header-owner flex min-w-0 items-center">
      <span className="todou-note shrink-0">Owner</span>
      <Link
        to="/admin/users/$login"
        params={{ login: owner.login }}
        className="todou-plain-link min-w-0"
      >
        <UserChip user={owner} showLogin link={false} />
      </Link>
      {owner.disabled_at !== null && (
        <Badge variant="secondary" className="shrink-0">
          Deactivated
        </Badge>
      )}
    </div>
  );
}
