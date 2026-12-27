import { useRef } from "react";

/**
 * The account whose page this address is. A rename reaches the list before the
 * address, and in between the old login names nobody: the account it named is
 * still the one shown, so an edit open on the page is not taken down (T-1126).
 */
export function useAccountAt<T extends { id: number; login: string }>(
  accounts: readonly T[],
  login: string,
): T | undefined {
  const shown = useRef<{ login: string; id: number } | null>(null);
  const account =
    accounts.find((a) => a.login === login) ??
    (shown.current?.login === login
      ? accounts.find((a) => a.id === shown.current?.id)
      : undefined);
  if (account !== undefined) shown.current = { login, id: account.id };
  return account;
}
