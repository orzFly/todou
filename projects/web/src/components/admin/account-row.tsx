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
            "todou-account-row todou-account-row--list-account flex items-center",
            // Narrower than @md the sign-ins go under the name, as All
            // projects does with its columns: beside it they squeezed the
            // name down to a few letters.
            labels !== null && "flex-wrap",
            indented && "todou-account-row--indented",
          )}
        >
          <span
            className={clsx(
              "todou-account-row-body flex min-w-0 flex-1 items-center",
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
            <span className="todou-account-row-note todou-account-row-note--place-end min-w-0 truncate @md:max-w-[40%]">
              {labels.join(" · ")}
            </span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="todou-account-row-arrow ml-auto shrink-0"
          />
        </Link>
      </li>
    </ListItem>
  );
}
