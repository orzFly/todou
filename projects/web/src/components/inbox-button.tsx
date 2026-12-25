import { Button } from "@orz/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { useQuery } from "@tanstack/react-query";
import { useLinkProps } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";
import { inboxQuery, unreadTotal } from "@/api/inbox.ts";
import { UnreadBadge } from "@/components/unread-badge.tsx";

/**
 * Navbar inbox entry (T-97). Mounted in the shell, so the inbox query lives
 * for the whole session — the badge stays current on every page, not just
 * home. Its change signal is the shell's user-level stream (T-122).
 */
export function InboxButton() {
  const inbox = useQuery(inboxQuery);
  const count = unreadTotal(inbox.data);
  const label = count > 0 ? `Inbox — ${count} unread` : "Inbox";
  // Home, where the inbox is (T-904). Never the header's current place: the
  // brand link beside it goes home too and says so, and the header marks one
  // place at most (T-795). Not a `Link`, which merges `aria-current` last.
  const { "aria-current": _current, ...link } = useLinkProps({
    to: "/",
    activeOptions: { exact: true, includeSearch: false },
  });

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          asChild
          variant="ghost"
          size="icon-sm"
          className="relative"
          aria-label={label}
        >
          <a {...link}>
            <InboxIcon />
            <UnreadBadge
              count={count}
              className="todou-masthead-unread absolute"
            />
          </a>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
