import { GroupHeading } from "@orz/ui/components/group-heading";
import { List } from "@orz/ui/components/list";
import type { AdminUser } from "@todou/shared";
import { AccountRow } from "@/components/admin/account-row.tsx";

/** The person's agents, each a link to its own admin page (T-909). */
export function AccountAgents({ agents }: { agents: readonly AdminUser[] }) {
  return (
    <section aria-labelledby="admin-user-agents" className="space-y-4">
      <GroupHeading asChild>
        <h2 id="admin-user-agents">Agents</h2>
      </GroupHeading>
      <List purpose="collection" framed className="@container">
        <ul>
          {agents.map((agent) => (
            <AccountRow key={agent.id} account={agent} />
          ))}
        </ul>
      </List>
    </section>
  );
}
