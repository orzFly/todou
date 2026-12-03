import type { Config, OidcProvider } from "../config.ts";

/** The providers whose identities count in the running mode: the configured
 *  oidc ids in order, or the one the mode is named after — single mode
 *  files its sentinel under "single", forward mode its users under
 *  "forward". */
export function configuredProviderIds(config: Config): string[] {
  if (config.auth.mode === "oidc") {
    return config.oidcProviders.map((provider) => provider.id);
  }
  return [config.auth.mode];
}

export function findOidcProvider(
  config: Config,
  id: string,
): OidcProvider | undefined {
  return config.oidcProviders.find((provider) => provider.id === id);
}
