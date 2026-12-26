import { Outlet } from "@tanstack/react-router";
import { ADMIN_SETTINGS } from "@/components/settings-categories.ts";
import { SettingsLayout } from "@/components/settings-layout.tsx";

/** Everything under /admin: the deployment's own settings (T-660). */
export function AdminLayout() {
  return (
    <SettingsLayout
      ownSidebar
      label="Administration"
      categories={ADMIN_SETTINGS}
    >
      <Outlet />
    </SettingsLayout>
  );
}
