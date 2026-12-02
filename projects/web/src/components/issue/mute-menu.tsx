import { Button } from "@orz/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { useQuery } from "@tanstack/react-query";
import type { IssueMuteMode } from "@todou/shared";
import { BellMinusIcon, BellOffIcon, BellRingIcon } from "lucide-react";
import {
  muteLabelOf,
  muteOf,
  mutesQuery,
  useMuteIssue,
  useUnmuteIssue,
} from "@/api/mutes.ts";
import { PICKER_MENU_WIDTH } from "@/components/issue/picker-row.ts";

/**
 * The notification control itself (T-372): one dropdown, three settings —
 * notifying, snoozed until someone else's next activity ends it (T-573), or
 * muted until unmuted by hand.
 *
 * It only reads and reports a setting, because the two callers store it in
 * different places: the card page writes straight through to the server,
 * while the new-issue page holds the pick until the card it applies to
 * exists (T-458).
 *
 * `mode` is `undefined` while the stored settings are still in flight and
 * `null` when the card carries no mute row — the control draws both as
 * notifying, and picking "notify" out of either is the same click.
 *
 * A bell beside the status rather than a field of its own (T-891): the icon
 * is the state, and the name and the tooltip say it in words.
 */
export function MuteControl({
  mode,
  onPick,
}: {
  mode: IssueMuteMode | null | undefined;
  onPick: (mode: IssueMuteMode | null) => void;
}) {
  // Verbs, where the trigger shows the state they lead to. No prose under
  // them (T-573): what snoozing quiets shows the moment the card leaves the
  // inbox, and the snooze ending shows on this very control.
  const items: {
    key: IssueMuteMode | null;
    icon: typeof BellRingIcon;
    text: string;
  }[] = [
    { key: null, icon: BellRingIcon, text: "Notify" },
    {
      key: "until_activity",
      icon: BellMinusIcon,
      text: "Snooze until new activity",
    },
    { key: "forever", icon: BellOffIcon, text: "Mute" },
  ];
  // A radio group's values are strings; "notify" stands for no mute row.
  const radioValue = (key: IssueMuteMode | null) => key ?? "notify";
  const notifying = mode === undefined || mode === null;
  const label = `Notifications: ${notifying ? "Notifying" : muteLabelOf(mode)}`;
  const Icon = notifying
    ? BellRingIcon
    : mode === "until_activity"
      ? BellMinusIcon
      : BellOffIcon;

  return (
    <TooltipProvider delayDuration={300}>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={label}>
                <Icon />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          className={PICKER_MENU_WIDTH}
          align="end"
          aria-label="Notifications"
        >
          <DropdownMenuRadioGroup
            value={radioValue(mode ?? null)}
            onValueChange={(value) => {
              const picked = items.find(
                (item) => radioValue(item.key) === value,
              );
              if (picked !== undefined) onPick(picked.key);
            }}
          >
            {items.map((item) => (
              <DropdownMenuRadioItem
                key={item.text}
                value={radioValue(item.key)}
              >
                <item.icon />
                {item.text}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
}

/**
 * The card's bell, wired to the server.
 *
 * Reads its current value from the stored settings (mutesQuery), not from
 * `issue.muted`: only list responses compute that field, and it is today's
 * verdict — "project" for a card quiet only because its project is muted,
 * a reason this control cannot set or clear.
 *
 * Not part of IssueMoreActions: that menu is gone for a reader who can change
 * nothing, and muting is every reader's, the trash's included.
 */
export function MuteMenu({
  slug,
  issueNumber,
}: {
  slug: string;
  issueNumber: number;
}) {
  const { data } = useQuery(mutesQuery);
  const muteIssue = useMuteIssue();
  const unmuteIssue = useUnmuteIssue();
  const mode = muteOf(data ?? { issues: [], projects: [] }, slug, issueNumber);

  return (
    <MuteControl
      mode={mode}
      onPick={(next) => {
        if (next === null) {
          unmuteIssue.mutate({ slug, number: issueNumber });
          return;
        }
        muteIssue.mutate({ slug, number: issueNumber, mode: next });
      }}
    />
  );
}
