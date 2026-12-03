import type { AuthMode, AuthProvider } from "@todou/shared";

/**
 * The providers a person can hold a sign-in under on this deployment, in
 * configuration order (T-909). Forward mode has one, named as the server
 * files it; single mode has none an admin manages.
 */
export function configuredProviders(
  mode: AuthMode | undefined,
): AuthProvider[] {
  if (mode?.mode === "oidc") return mode.providers ?? [];
  if (mode?.mode === "forward") return [{ id: "forward", label: "forward" }];
  return [];
}
