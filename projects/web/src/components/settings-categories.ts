import { useQuery } from "@tanstack/react-query";
import {
  type AuthMode,
  type CapabilityId,
  can,
  type MemberRole,
} from "@todou/shared";
import {
  BotIcon,
  CircleDotIcon,
  FolderIcon,
  HashIcon,
  InboxIcon,
  KeyRoundIcon,
  LogInIcon,
  type LucideIcon,
  PaletteIcon,
  SettingsIcon,
  TagIcon,
  UserIcon,
  UsersIcon,
  ZapIcon,
} from "lucide-react";
import { authModeQuery } from "@/api/queries.ts";

/** What a category's visibility may depend on; grows a field per need. */
export interface SettingsVisibilityContext {
  authMode: AuthMode | undefined;
}

export interface SettingsCategory {
  to: string;
  params?: Record<string, string>;
  label: string;
  icon: LucideIcon;
  /** Neighbours sharing a group are drawn under one heading; `undefined` heads none. */
  group?: string;
  /** Current only on its own address: every other category lives under it. */
  exact: boolean;
  /** Absent: always shown. */
  visible?: (ctx: SettingsVisibilityContext) => boolean;
}

/**
 * The account's settings (T-557). The settings nav and the account menu both
 * read them through `useAccountSettings`, so the menu never offers fewer
 * categories than the page has.
 */
export const ACCOUNT_SETTINGS: readonly SettingsCategory[] = [
  { to: "/settings/profile", label: "Profile", icon: UserIcon, exact: false },
  {
    to: "/settings/appearance",
    label: "Appearance",
    icon: PaletteIcon,
    group: "Preferences",
    exact: false,
  },
  {
    to: "/settings/inbox",
    label: "Inbox",
    icon: InboxIcon,
    group: "Preferences",
    exact: false,
  },
  {
    to: "/settings/macros",
    label: "Macros",
    icon: ZapIcon,
    group: "Preferences",
    exact: false,
  },
  {
    to: "/settings/sign-in",
    label: "Sign-in",
    icon: LogInIcon,
    group: "Access",
    exact: false,
    // With one provider there is nothing to link and nothing to unlink.
    visible: ({ authMode }) =>
      authMode?.mode === "oidc" && (authMode.providers?.length ?? 0) > 1,
  },
  {
    to: "/settings/agents",
    label: "Agents",
    icon: BotIcon,
    group: "Access",
    exact: false,
  },
  {
    to: "/settings/tokens",
    label: "Personal tokens",
    icon: KeyRoundIcon,
    group: "Access",
    exact: false,
  },
];

/** The account's settings this deployment offers. */
export function useAccountSettings(): readonly SettingsCategory[] {
  const authMode = useQuery(authModeQuery).data;
  return ACCOUNT_SETTINGS.filter(
    (category) => category.visible?.({ authMode }) ?? true,
  );
}

/** The deployment's own settings, for instance admins (T-660). */
export const ADMIN_SETTINGS: readonly SettingsCategory[] = [
  { to: "/admin/projects", label: "Projects", icon: FolderIcon, exact: false },
  { to: "/admin/users", label: "Users", icon: UsersIcon, exact: false },
  {
    to: "/admin/branding",
    label: "Branding",
    icon: PaletteIcon,
    exact: false,
  },
];

interface ProjectSettingsCategory extends SettingsCategory {
  /** The read its page is nothing without. Absent: every member's. */
  cap?: CapabilityId;
}

/**
 * A project's settings, less the pages `role` may not read (T-1247): a guest
 * is refused the member list, the chart roles a status is shown with and the
 * shared macros. `undefined` is "not known yet" and lists them all, as the
 * project's tabs do.
 */
export function projectSettings(
  slug: string,
  role: MemberRole | null | undefined,
): SettingsCategory[] {
  return projectCategories(slug).filter(
    ({ cap }) => cap === undefined || role === undefined || can(role, cap),
  );
}

function projectCategories(slug: string): ProjectSettingsCategory[] {
  const params = { slug };
  return [
    {
      to: "/projects/$slug/settings",
      params,
      label: "General",
      icon: SettingsIcon,
      exact: true,
    },
    {
      to: "/projects/$slug/settings/members",
      params,
      label: "Members",
      icon: UsersIcon,
      group: "Access",
      exact: false,
      cap: "member.list",
    },
    {
      to: "/projects/$slug/settings/statuses",
      params,
      label: "Statuses",
      icon: CircleDotIcon,
      group: "Issues",
      exact: false,
      cap: "insights.read",
    },
    {
      to: "/projects/$slug/settings/labels",
      params,
      label: "Labels",
      icon: TagIcon,
      group: "Issues",
      exact: false,
    },
    {
      to: "/projects/$slug/settings/macros",
      params,
      label: "Macros",
      icon: ZapIcon,
      group: "Issues",
      exact: false,
      cap: "macro.list",
    },
    {
      to: "/projects/$slug/settings/references",
      params,
      label: "References",
      icon: HashIcon,
      group: "Issues",
      exact: false,
    },
  ];
}

/** Runs of neighbours sharing a `group`, in order. */
export function groupCategories(
  categories: readonly SettingsCategory[],
): { group?: string; items: SettingsCategory[] }[] {
  const runs: { group?: string; items: SettingsCategory[] }[] = [];
  for (const category of categories) {
    const last = runs.at(-1);
    if (last && last.group === category.group) last.items.push(category);
    else runs.push({ group: category.group, items: [category] });
  }
  return runs;
}
