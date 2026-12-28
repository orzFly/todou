import { List } from "@orz/ui/components/list";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { adminUsersQuery, authModeQuery } from "@/api/queries.ts";
import { AccountRow } from "@/components/admin/account-row.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { groupAccounts, providerLabelsOf } from "@/lib/admin-accounts.ts";

/** Every account on the deployment, for instance admins (T-909). */
export function AdminUsersPage() {
  const accounts = useSuspenseQuery(adminUsersQuery).data;
  const authMode = useQuery(authModeQuery).data;
  const groups = groupAccounts(accounts);

  return (
    <>
      <PageHead title="Users" />
      <List variant="collection" framed className="@container">
        <ul>
          {groups.map(({ account, agents }) => (
            <Fragment key={account.id}>
              <AccountRow
                account={account}
                providers={providerLabelsOf(account, authMode)}
              />
              {agents.map((agent) => (
                <AccountRow key={agent.id} account={agent} indented />
              ))}
            </Fragment>
          ))}
        </ul>
      </List>
    </>
  );
}
