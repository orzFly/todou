import { MEMBER_ROLES, type MemberRole } from "@todou/shared";

/**
 * The lines a failed command adds when the failure is "you have no access to
 * that project" (T-280): a link a person who can see the project opens, to
 * grant this account a role there, or to say no.
 *
 * Link construction happens here and nowhere else, so the invariant the
 * design rests on has exactly one object to be tested against:
 *
 * > the bytes the CLI writes to stderr because it cannot read a project are a
 * > function of the user's input, this machine's configuration, and this
 * > caller's own denial record — of nothing the server said about the target.
 *
 * Hence the conditional wording on the unreadable path: the target may be a
 * typo, and the alternative — probing whether it exists before deciding what
 * to print — is the leak this rules out. "Try" carries that.
 */

export type GrantAccessKind =
  /** 404: no such project, or none this account may read. */
  | "unreadable"
  /** 403: the project reads fine, the role is too low. */
  | "role";

/** Whom the link is about; the page looks the account up and shows its own. */
export type GrantAccessWho = { login: string; user_id: number };

/**
 * What a 403 says it takes, in the words `enforceMinRole` puts it in on the
 * server; undefined for a refusal that is about something else, or in a role
 * this version does not know. The page repeats it and picks nothing by it
 * (T-1225), and it is on a link only where the project reads fine, so the
 * invariant above stands.
 */
export function roleNeeded(message: string): MemberRole | undefined {
  const named = /^requires (\S+) role\b/.exec(message)?.[1];
  return MEMBER_ROLES.find((role) => role === named);
}

export function grantAccessUrl(
  webOrigin: string,
  target: string,
  who: GrantAccessWho,
  needs?: MemberRole,
): string {
  const url = new URL(`${webOrigin}/grant-access`);
  url.searchParams.set("target", target);
  // `uid` is what the page looks the account up by, and what a Decline is
  // recorded against; `login` is shown only where the opener may not see that
  // account. The opener can change the agent and the project before adding.
  url.searchParams.set("login", who.login);
  url.searchParams.set("uid", String(who.user_id));
  if (needs !== undefined) url.searchParams.set("role", needs);
  return url.toString();
}

export function grantAccessLines(
  webOrigin: string,
  target: string,
  who: GrantAccessWho,
  kind: GrantAccessKind,
  needs?: MemberRole,
): string[] {
  const link = `  ${grantAccessUrl(webOrigin, target, who, needs)}`;
  if (kind === "role") {
    return [`ask an admin to raise ${who.login}'s role in "${target}":`, link];
  }
  return [
    `"${target}" may not exist, or may not be readable by ${who.login}`,
    "if such a project does exist, you can try asking an admin for access:",
    link,
  ];
}
