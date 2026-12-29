import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { formatRef } from "@todou/shared";
import { useEffect } from "react";
import { attachmentQuery } from "@/api/attachments.ts";
import { issueQuery } from "@/api/issues.ts";
import { prefsQuery, useRefPlacement } from "@/api/prefs.ts";
import { projectQuery } from "@/api/queries.ts";
import { referenceConfigQuery, useRefPrefix } from "@/api/references.ts";
import { userQuery } from "@/api/users.ts";
import { issueTitleText } from "@/components/shared/issue-title.tsx";
import { displayNameOf } from "@/components/shared/user-chip.tsx";
import { SITE_NAME, useBranding } from "@/lib/branding.ts";
import { drawnMatches } from "@/lib/layout.ts";
import { readStagedTab } from "@/lib/staged-preview.ts";

/** `undefined` marks a part whose query has not settled yet. */
export type TitleParts = {
  /** The site's own name, where an instance admin gave it one (T-1203). */
  site?: string;
  /** The slug when the project itself could not be loaded. */
  projectName: string | undefined;
  /** Missing where the address holds no number a card could have. */
  issueNumber?: number;
  /** Null when the issue could not be loaded: the tab names it by its ref. */
  issueTitle: string | null | undefined;
  refPrefix: string | null | undefined;
  refLeads: boolean | undefined;
  login?: string;
  /** Null when the account could not be loaded: the tab names it by `userRef`. */
  user: { name: string; login: string } | null | undefined;
  /** The user page's address, by login or by id. */
  userRef?: string;
  /** Null when the attachment could not be loaded. */
  filename?: string | null;
  /** The file name an address names a card's file by (T-873). */
  attachmentName?: string;
  /** The name of a file not sent yet, open in a tab of its own (T-1080). */
  stagedName?: string;
};

/**
 * A title only once every part in it has arrived. Filling a missing part in
 * with a stand-in (the slug for the project's name, `#` for its prefix) puts
 * one title in the tab and then replaces it with another.
 */
function whole(
  text: TemplateStringsArray,
  ...parts: (string | undefined)[]
): string | undefined {
  if (parts.includes(undefined)) return undefined;
  return text.reduce((title, piece, i) => `${title}${parts[i - 1]}${piece}`);
}

/** The tab's title for a route, or `undefined` while a part of it is loading. */
export function titleFor(
  routeId: string | undefined,
  ctx: TitleParts,
): string | undefined {
  const ref =
    ctx.refPrefix === undefined
      ? undefined
      : formatRef(ctx.refPrefix, ctx.issueNumber ?? 0);
  const issueLabel =
    ctx.issueTitle === null
      ? ref
      : ctx.refLeads === undefined
        ? undefined
        : ctx.refLeads
          ? whole`${ref} ${ctx.issueTitle}`
          : whole`${ctx.issueTitle} ${ref}`;
  // An account with no display name of its own is shown under its login, and
  // the login is not said twice.
  const userLabel =
    ctx.user === null
      ? ctx.userRef
      : ctx.user === undefined
        ? undefined
        : ctx.user.name === ctx.user.login
          ? `@${ctx.user.login}`
          : `${ctx.user.name} (@${ctx.user.login})`;
  const site = ctx.site ?? SITE_NAME;
  switch (routeId) {
    // Home is the inbox (T-904).
    case "/authed/":
      return `Inbox · ${site}`;
    case "/authed/projects":
      return `Projects · ${site}`;
    case "/authed/projects/$slug/":
      return whole`${ctx.projectName} · issues`;
    case "/authed/projects/$slug/board":
      return whole`${ctx.projectName} · board`;
    case "/authed/projects/$slug/insights":
      return whole`${ctx.projectName} · insights`;
    case "/authed/projects/$slug/search":
      return whole`${ctx.projectName} · search`;
    case "/authed/projects/$slug/settings/":
      return whole`${ctx.projectName} · settings`;
    case "/authed/projects/$slug/settings/members":
      return whole`${ctx.projectName} · members`;
    case "/authed/projects/$slug/settings/statuses":
      return whole`${ctx.projectName} · statuses`;
    case "/authed/projects/$slug/settings/labels":
      return whole`${ctx.projectName} · labels`;
    case "/authed/projects/$slug/settings/macros":
      return whole`${ctx.projectName} · macros`;
    case "/authed/projects/$slug/settings/references":
      return whole`${ctx.projectName} · references`;
    case "/authed/projects/$slug/issues/new":
      return whole`New issue · ${ctx.projectName}`;
    case "/authed/projects/$slug/issues/$number":
      return ctx.issueNumber === undefined
        ? ctx.projectName
        : whole`${issueLabel} · ${ctx.projectName}`;
    case "/authed/projects/$slug/issues/$number/spec":
      return ctx.issueNumber === undefined
        ? ctx.projectName
        : whole`${ref} spec · ${ctx.projectName}`;
    case "/authed/projects/$slug/attachments/$id":
      return ctx.filename === null
        ? site
        : whole`${ctx.filename} · ${ctx.projectName}`;
    // The shell page's title, which this address gives way to.
    case "/authed/projects/$slug/issues/$number/attachments/$name":
      return whole`${ctx.attachmentName} · ${ctx.projectName}`;
    case "/authed/staged-file":
    case "/authed/mail-part":
      return ctx.stagedName || site;
    case "/authed/inbox/muted":
      return `Muted · ${site}`;
    case "/authed/settings/profile":
      return `Profile · ${site}`;
    case "/authed/settings/appearance":
      return `Appearance · ${site}`;
    case "/authed/settings/inbox":
      return `Inbox settings · ${site}`;
    case "/authed/settings/macros":
      return `Macros · ${site}`;
    case "/authed/settings/sign-in":
      return `Sign-in · ${site}`;
    case "/authed/settings/agents":
      return `Agents · ${site}`;
    case "/authed/settings/agents/$login":
      return `${ctx.login ?? ""} · Agents · ${site}`;
    case "/authed/settings/tokens":
      return `Personal tokens · ${site}`;
    case "/authed/admin/projects":
      return `Projects · Administration · ${site}`;
    case "/authed/admin/users":
      return `Users · Administration · ${site}`;
    case "/authed/admin/branding":
      return `Branding · Administration · ${site}`;
    case "/authed/admin/users/$login":
      return `${ctx.login ?? ""} · Users · Administration · ${site}`;
    case "/authed/users/$ref":
      return whole`${userLabel} · ${site}`;
    case "/authed/cli-auth":
      return `CLI auth · ${site}`;
    case "/authed/grant-access":
      return `Give an agent access · ${site}`;
    case "/login":
      return `Log in · ${site}`;
    // The tab says whose site it is, and nothing of who invites whom.
    case "/invite/$token":
      return site;
    default:
      return site;
  }
}

/** A query's value once its first fetch has settled, either way. */
function settled<T>(query: { isLoading: boolean }, value: T): T | undefined {
  return query.isLoading ? undefined : value;
}

/**
 * Keeps document.title in step with the route (T-62). Centralized here (not
 * per-page) so every route is covered from one table, and reads through the
 * same query cache the pages render from — SSE-driven renames of issues or
 * projects reach the browser tab with no extra fetches.
 *
 * While a title's parts are loading the tab keeps the title it has, so it
 * changes once per page.
 */
export function TitleController() {
  const match = useRouterState({
    select: (s) => drawnMatches(s.matches).at(-1),
  });
  const {
    slug,
    number: numberParam,
    login,
    ref,
    id,
    name,
  } = (match?.params ?? {}) as {
    slug?: string;
    number?: string;
    login?: string;
    ref?: string;
    id?: string;
    name?: string;
  };
  // Only what could be a card's number: the tab would name `/issues/abc` by
  // "#NaN" (T-1248).
  const asNumber = Number(numberParam);
  const issueNumber =
    Number.isSafeInteger(asNumber) && asNumber > 0 ? asNumber : undefined;
  const hash = useRouterState({ select: (s) => s.location.hash });

  const project = useQuery({
    ...projectQuery(slug ?? ""),
    enabled: slug != null,
  });
  const issue = useQuery({
    ...issueQuery(slug ?? "", issueNumber ?? 0),
    enabled: slug != null && issueNumber != null,
  });
  // Named from the account rather than the address: `/users/12` reads the
  // same account as the `/users/<login>` it replaces itself with, so the
  // redirect leaves the tab alone.
  //
  // Never fetches: the page does. The authed layout holds the page back until
  // the session is known, so a read started here can fail before the page's
  // observer mounts — and mounting onto a failed read with no data reads
  // again (`retryOnMount`).
  const user = useQuery({ ...userQuery(ref ?? ""), enabled: false });
  // Never fetches either, for the same reason: the page does.
  const attachment = useQuery({
    ...attachmentQuery(slug ?? "", Number(id)),
    enabled: false,
  });

  // Second observers on the queries these hooks read: the hooks hand back a
  // default while loading, indistinguishable from the settled value.
  const refConfig = useQuery({
    ...referenceConfigQuery(slug ?? ""),
    enabled: slug != null,
  });
  const prefs = useQuery(prefsQuery);
  const refPrefix = useRefPrefix(slug ?? undefined);
  const refLeads = useRefPlacement("detail") === "before";
  const brand = useBranding();
  const title = titleFor(match?.routeId, {
    site: brand.name ?? undefined,
    projectName: settled(project, project.data?.name ?? slug ?? ""),
    issueNumber,
    issueTitle: settled(issue, issue.data ? issueTitleText(issue.data) : null),
    refPrefix: settled(refConfig, refPrefix),
    refLeads: settled(prefs, refLeads),
    login,
    // `isPending`, not `settled`: a disabled observer is never `isLoading`, so
    // that would name the page by its address before the page had asked.
    user: user.isPending
      ? undefined
      : user.data
        ? { name: displayNameOf(user.data), login: user.data.login }
        : null,
    userRef: ref,
    filename: attachment.isPending
      ? undefined
      : (attachment.data?.filename ?? null),
    attachmentName: name,
    stagedName: readStagedTab(hash)?.name,
  });

  useEffect(() => {
    if (title !== undefined) document.title = title;
  }, [title]);

  return null;
}
