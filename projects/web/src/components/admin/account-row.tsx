import { Badge } from "@orz/ui/components/badge";
import { ListItem } from "@orz/ui/components/list";
import { Link } from "@tanstack/react-router";
import type { AdminUser } from "@todou/shared";
import { clsx } from "clsx";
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
  const labels = providers !== null && providers.length > 0 ? providers : null;
  return (
    <ListItem asChild>
      <li>
        <Link
          to="/admin/users/$login"
          params={{ login: account.login }}
          className={clsx(
            "flex min-h-12 items-center gap-x-3 gap-y-1 px-3 py-2 outline-none focus-visible:focus-ring-inset",
            // Narrower than @md the sign-ins go under the name, as All
            // projects does with its columns: beside it they squeezed the
            // name down to a few letters.
            labels !== null && "flex-wrap",
            indented && "pl-8",
          )}
        >
          <span
            className={clsx(
              "flex min-w-0 flex-1 items-center gap-2",
              labels !== null && "basis-full @md:basis-0",
            )}
          >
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
          {labels !== null && (
            <span className="min-w-0 truncate pl-7 text-muted-foreground text-ui-sm @md:max-w-[40%] @md:pl-0">
              {labels.join(" · ")}
            </span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="ml-auto size-4 shrink-0 text-muted-foreground"
          />
        </Link>
      </li>
    </ListItem>
  );
}
