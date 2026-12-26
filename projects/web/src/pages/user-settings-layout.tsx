import { Outlet } from "@tanstack/react-router";
import { useAccountSettings } from "@/components/settings-categories.ts";
import { SettingsLayout } from "@/components/settings-layout.tsx";

/** Everything under /settings: the signed-in account's own settings (T-557). */
export function UserSettingsLayout() {
  const categories = useAccountSettings();
  return (
    <SettingsLayout ownSidebar label="Account settings" categories={categories}>
      <Outlet />
    </SettingsLayout>
  );
}
