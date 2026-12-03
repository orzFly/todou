import type { AdminUser, AuthMode } from "@todou/shared";

export type AccountGroup = { account: AdminUser; agents: AdminUser[] };

/** By display name in the reader's collation; the id breaks a tie. */
export function byDisplayName(a: AdminUser, b: AdminUser): number {
  return a.display_name.localeCompare(b.display_name) || a.id - b.id;
}

/**
 * People and owner-less agents at the top, each person's agents under them,
 * as Members draws a project's (T-909). An agent whose owner is not in the
 * list stands at the top rather than vanishing.
 */
export function groupAccounts(accounts: readonly AdminUser[]): AccountGroup[] {
  const ids = new Set(accounts.map((account) => account.id));
  const agentsOf = new Map<number, AdminUser[]>();
  const top: AdminUser[] = [];
  for (const account of accounts) {
    const owner = account.owner?.id;
    if (account.kind === "machine" && owner !== undefined && ids.has(owner)) {
      const list = agentsOf.get(owner) ?? [];
      list.push(account);
      agentsOf.set(owner, list);
    } else {
      top.push(account);
    }
  }
  return top.sort(byDisplayName).map((account) => ({
    account,
    agents: (agentsOf.get(account.id) ?? []).sort(byDisplayName),
  }));
}

/**
 * The labels of the configured providers an account holds a sign-in under,
 * in configuration order — or null where the list does not show them: only
 * under oidc with two providers or more is "who has not bound the new one
 * yet" a question worth a column.
 */
export function providerLabelsOf(
  account: AdminUser,
  mode: AuthMode | undefined,
): string[] | null {
  if (mode?.mode !== "oidc") return null;
  const providers = mode.providers ?? [];
  if (providers.length < 2) return null;
  const held = new Set(account.identities.map((identity) => identity.provider));
  return providers
    .filter((provider) => held.has(provider.id))
    .map((provider) => provider.label);
}
