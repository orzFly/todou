import { cn } from "@orz/ui";
import { Badge } from "@orz/ui/components/badge";
import { ListItem } from "@orz/ui/components/list";
import { Link } from "@tanstack/react-router";
import type { AdminUser } from "@todou/shared";
import { ChevronRightIcon } from "lucide-react";
import { IndentElbow } from "@/components/shared/indent-elbow.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";

/**
 * One account in Administration → Users, and in a person's Agents there
 * (T-909). The whole row is one link to the account's admin page, as an
 * agent's row on the Agents page is.
 */
export function AccountRow({
  account,
  indented = false,
  providers = null,
}: {
  account: AdminUser;
  indented?: boolean;
  /** The labels of the providers it holds a sign-in under; null draws none. */
  providers?: readonly string[] | null;
}) {
  return (
    <ListItem asChild>
      <li>
        <Link
          to="/admin/users/$login"
          params={{ login: account.login }}
          className={cn(
            "flex min-h-12 items-center gap-3 px-3 py-2 outline-none focus-visible:focus-ring-inset",
            indented && "pl-8",
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {indented && <IndentElbow />}
            <UserChip user={account} showLogin link={false} />
            {account.is_instance_admin && (
              <Badge variant="secondary" className="shrink-0">
                Instance admin
              </Badge>
            )}
            {account.disabled_at !== null && (
              <Badge variant="secondary" className="shrink-0">
                Deactivated
              </Badge>
            )}
          </span>
          {providers !== null && providers.length > 0 && (
            <span className="min-w-0 max-w-[40%] truncate text-muted-foreground text-ui-sm">
              {providers.join(" · ")}
            </span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        </Link>
      </li>
    </ListItem>
  );
}
