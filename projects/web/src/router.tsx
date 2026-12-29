import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { Toaster } from "@orz/ui/components/sonner";
import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  lazyRouteComponent,
  Navigate,
  notFound,
  Outlet,
  type ParsedLocation,
  redirect,
  rootRouteId,
  useNavigate,
} from "@tanstack/react-router";
import { clsx } from "clsx";
import { ServerOffIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  boardSearchSchema,
  issueSearchSchema,
  newIssueSearchSchema,
} from "@/api/issues.ts";
import { meQuery, queryClient } from "@/api/queries.ts";
import { searchPageSchema } from "@/api/search.ts";
import { userSearchParams, userSearchSchema } from "@/api/users.ts";
import { BrandIcons } from "@/components/brand-icons.tsx";
import { ConnectionBanner } from "@/components/connection-banner.tsx";
import {
  PageMissing,
  RouteFailure,
  useNoticeMargin,
} from "@/components/page-failure.tsx";
import {
  PagePending,
  type PageSkeletonKind,
} from "@/components/page-skeleton.tsx";
import { RefusedPage, refusalTitle } from "@/components/refused-page.tsx";
import type { BackControlKind } from "@/components/shared/return-link.tsx";
import { AppShell } from "@/components/shell.tsx";
import { TitleController } from "@/components/title-controller.tsx";
import { activityDateSearchMiddleware } from "@/lib/activity-calendar-search.ts";
import { useSiteName } from "@/lib/branding.ts";
import { openingOf, readOpeningCard } from "@/lib/card-reads.ts";
import { expectSettle, holdCommits } from "@/lib/card-transition.ts";
import { statusOf } from "@/lib/http-status.ts";
import { parseInsightsSearch } from "@/lib/insights-search.ts";
import {
  cardMove,
  collectionShift,
  type Place,
  tierOf,
  transitionTypes,
} from "@/lib/layout.ts";
import { readLayoutWidth } from "@/lib/layout-width.ts";
import { refusedBy } from "@/lib/refused.ts";
import { INBOX_TABS, type InboxTab } from "@/lib/return-view.ts";
import { readSkinShell } from "@/lib/skin-shell.ts";
import { parseSpecSearch } from "@/lib/spec-search.ts";
import { useAccountWatch } from "@/lib/use-account-watch.ts";
import { draftOnPage } from "@/lib/use-kept-draft.ts";
import { parseViewerSearch } from "@/lib/viewer-history.ts";
import { AdminBrandingPage } from "@/pages/admin-branding.tsx";
import { AdminLayout } from "@/pages/admin-layout.tsx";
import { AdminProjectsPage } from "@/pages/admin-projects.tsx";
import { AdminUserPage } from "@/pages/admin-user.tsx";
import { AdminUsersPage } from "@/pages/admin-users.tsx";
import { AgentSettingsPage } from "@/pages/agent-settings.tsx";
import { AgentsSettingsPage } from "@/pages/agents-settings.tsx";
import {
  AttachmentByNamePage,
  AttachmentFramePage,
} from "@/pages/attachment-frame.tsx";
import { BoardRoute } from "@/pages/board.tsx";
import { CliAuthPage } from "@/pages/cli-auth.tsx";
import { GrantAccessPage } from "@/pages/grant-access.tsx";
import { HomePage } from "@/pages/home.tsx";
import { InvitePage } from "@/pages/invite.tsx";
import { IssueDetailPage } from "@/pages/issue-detail.tsx";
import { IssueListPage } from "@/pages/issue-list.tsx";
import { IssueRouteError, SpecRouteError } from "@/pages/issue-route-error.tsx";
import { LoginPage } from "@/pages/login.tsx";
import { MacrosSettingsPage } from "@/pages/macros-settings.tsx";
import { MailPartPage } from "@/pages/mail-part.tsx";
import { MutedPage } from "@/pages/muted.tsx";
import { NewIssuePage } from "@/pages/new-issue.tsx";
import {
  AppearanceSettingsPage,
  InboxSettingsPage,
  ProfileSettingsPage,
} from "@/pages/profile-settings.tsx";
import { ProjectLayout, ProjectRouteError } from "@/pages/project-layout.tsx";
import {
  ProjectGeneralSettingsPage,
  ProjectLabelsSettingsPage,
  ProjectMacrosSettingsPage,
  ProjectMembersSettingsPage,
  ProjectReferencesSettingsPage,
  ProjectSettingsLayout,
  ProjectStatusesSettingsPage,
} from "@/pages/project-settings.tsx";
import { AllProjectsPage } from "@/pages/projects.tsx";
import { SearchPage } from "@/pages/search.tsx";
import { SignInSettingsPage } from "@/pages/sign-in-settings.tsx";
import { StagedFilePage } from "@/pages/staged-file.tsx";
import { TokensSettingsPage } from "@/pages/tokens-settings.tsx";
import { UserProfilePage } from "@/pages/user-profile.tsx";
import { UserSettingsLayout } from "@/pages/user-settings-layout.tsx";

const rootRoute = createRootRoute({
  // An address no route has, and `/admin` to whoever may not see it. The
  // shell is `authed`'s, which such an address never reaches, so it is drawn
  // here (T-1248).
  notFoundComponent: () => (
    <AuthedLayout>
      <PageMissing />
    </AuthedLayout>
  ),
  component: () => (
    <>
      <TitleController />
      <BrandIcons />
      <Outlet />
      {/* sonner hides all but the newest three, and an Undo with them (T-1123). */}
      <Toaster position="bottom-right" visibleToasts={Infinity} />
    </>
  ),
});

/**
 * For a route with pages of its own: an address under it that no page has is
 * answered where the page would stand, with the rest of the route around it.
 * The router looks for the nearest route that says so itself; one default for
 * them all would leave every such address to the root.
 */
const answersUnder = { notFoundComponent: () => <PageMissing /> };

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
  validateSearch: (
    search,
  ): { redirect?: string; error?: string; logged_out?: true } => ({
    ...(typeof search.redirect === "string"
      ? { redirect: search.redirect }
      : {}),
    // The oidc callback reports its failures as /login?error=<code>.
    ...(typeof search.error === "string" ? { error: search.error } : {}),
    ...(search.logged_out === true ? { logged_out: true as const } : {}),
  }),
});

// Beside /login, because whoever opens one may have no account yet (T-674).
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  component: InvitePage,
});

/** Everything below requires a session; 401 bounces to /login. */
const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  component: AuthedLayout,
});

function AuthedLayout({ children = <Outlet /> }: { children?: ReactNode }) {
  // The 15s retry interval is what retires the warm-state banner without
  // user action: meQuery only refetches on window focus otherwise, so the
  // banner would outlive the outage by minutes. 401 is excluded — a dead
  // session stays dead, and retrying it only multiplies the 401s.
  const me = useQuery({
    ...meQuery,
    refetchInterval: (query) =>
      query.state.status === "error" && statusOf(query.state.error) !== 401
        ? 15_000
        : false,
  });
  const margin = useNoticeMargin();
  const site = useSiteName();
  useAccountWatch();

  // Read once, on the render the 401 arrived in: this is the last moment the
  // content is known to still exist (T-317's premise). Later renders reuse
  // it — re-reading would flip a kept page into a Navigate the moment the
  // user cleared their draft, destroying what the dialog promised to protect.
  // Derived during render, not in an effect: the 401 branch below redirects
  // on the very render the error arrives in, and an effect would only run
  // after that render has replaced the tree — the recorded entry would never
  // get a chance to exist.
  const [sessionLoss, setSessionLoss] = useState<{
    hadUnsavedWork: boolean;
    announced: boolean;
  } | null>(null);
  const errored401 = me.isError && statusOf(me.error) === 401;
  // A 401 does not know who is asking; a refusal knows, and says no (T-1300).
  const shutOut = errored401 || refusedBy(me.error) !== null;
  if (shutOut && sessionLoss === null) {
    setSessionLoss({
      hadUnsavedWork: hasUnsavedWork() || draftOnPage(),
      announced: false,
    });
  } else if (!shutOut && me.isSuccess && sessionLoss !== null) {
    // The session came back (re-login in another tab): back to a clean
    // slate, so a later loss can be announced again.
    setSessionLoss(null);
  }

  // Latched, because the panel below has to outlive its own refetch. With no
  // cached account, query-core resets the query to pending the instant a
  // fetch starts (query.js, `fetchState`), so `me.isError` drops and
  // `me.error` goes null for the length of every attempt. Read live, the
  // condition would therefore be false exactly while a retry is running, and
  // the whole failure screen would flip to page skeletons and back — every
  // 15s unattended, and again under the click of the Retry button the user is
  // aiming at. Derived during render for the same reason `sessionLoss` is.
  //
  // An account that was shut out, with nothing of theirs on screen to keep, is
  // no account to show saved data to, whatever the next attempt runs into.
  const [coldStartFailure, setColdStartFailure] = useState<Error | null>(null);
  const account = sessionLoss?.hadUnsavedWork === false ? undefined : me.data;
  if (me.isError && !errored401 && account === undefined) {
    if (me.error !== coldStartFailure) setColdStartFailure(me.error);
  } else if (me.data !== undefined && coldStartFailure !== null) {
    // The account arrived, so the latch is what retires the panel — and the
    // only thing that does. Reading `me.data === undefined` at the branch
    // below as well would put two guards on one condition, each passing the
    // suite with the other deleted; one of them has to be the guard. Delete
    // this branch and "drops the panel when a retry finally brings the
    // account" goes red.
    setColdStartFailure(null);
  }

  const refused = refusedBy(me.error ?? coldStartFailure);
  if (refused !== null && account === undefined) {
    return (
      <RefusedPage
        refused={refused}
        onRetry={() => me.refetch()}
        retrying={me.isFetching}
      />
    );
  }

  if (coldStartFailure !== null && !errored401) {
    // Cold-start failure: there is no cached account, so nothing to keep —
    // but the shell still frames the answer, and the account slot says
    // "unavailable" instead of spinning a skeleton forever.
    return (
      <AppShell accountUnavailable>
        <LoadFailure
          orientation="vertical"
          icon={ServerOffIcon}
          message="Couldn't reach the todou server"
          detail={coldStartFailure.message}
          onRetry={() => me.refetch()}
          retrying={me.isFetching}
          className={clsx("py-16", margin)}
        />
      </AppShell>
    );
  }

  if (me.isError && statusOf(me.error) === 401 && sessionLoss?.hadUnsavedWork) {
    // Session lost with unsaved work on screen: keep the page mounted (the
    // guard stays armed; writes fail their own way) and explain instead of
    // throwing the draft away. One dialog per lost session — window-focus
    // refetches keep failing and must not re-open it.
    const here = window.location.pathname + window.location.search;
    return (
      <>
        <AppShell me={me.data}>{children}</AppShell>
        <Dialog
          open={!sessionLoss.announced}
          onOpenChange={(open) => {
            if (!open) setSessionLoss({ ...sessionLoss, announced: true });
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Your session has ended</DialogTitle>
              <DialogDescription>
                The server no longer accepts this session, so nothing on this
                page can be submitted right now. Copy anything you need, or keep
                working and sign in elsewhere — the page stays as it is.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() =>
                  setSessionLoss({ ...sessionLoss, announced: true })
                }
              >
                Stay on this page
              </Button>
              {/* A real link (resolved at render), styled as a button —
                  middle-click and the status-bar preview keep working. Going
                  to /login still crosses the unsaved-changes guard, which
                  asks once more: deliberately, because that prompt is the
                  one thing standing between the draft and a discarded tab. */}
              <Button asChild>
                <Link
                  to="/login"
                  search={here === "/" ? {} : { redirect: here }}
                >
                  Go to login
                </Link>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  if (me.isError && statusOf(me.error) === 401) {
    // Carry the interrupted location (e.g. /cli-auth?...) through login.
    // Read window.location (the last COMMITTED url), never live router
    // state: that updates mid-transition, so Navigate would re-fire with
    // an ever-nesting redirect param and wedge the main thread.
    const here = window.location.pathname + window.location.search;
    return (
      <Navigate to="/login" search={here === "/" ? {} : { redirect: here }} />
    );
  }

  const warmFailure = me.isError && statusOf(me.error) !== 401;
  return (
    <AppShell
      me={me.data}
      notice={
        warmFailure ? (
          <ConnectionBanner
            message={me.error?.message ?? "network error"}
            refusal={refused ? refusalTitle(refused.reason, site) : undefined}
            onRetry={() => me.refetch()}
          />
        ) : undefined
      }
    >
      {/* Deliberately not `<Outlet/>` while the account is in flight (T-265).
          Mounting the page here would fire its queries alongside /api/me, and
          a visitor without a session can take the page's 401 first — long
          enough to flash that route's errorComponent before <Navigate> sends
          them to /login. The cost is that first-paint fetching stays serial. */}
      {me.isPending ? <PagePending /> : children}
    </AppShell>
  );
}

/** `?new=1`, from the switcher's, the sidebar's and All projects' New project. */
const newSearch = (search: Record<string, unknown>): { new?: boolean } =>
  search.new === true || search.new === 1 || search.new === "1"
    ? { new: true }
    : {};

/** The inbox's tab; All is the default and stays out of the address. */
const tabSearch = (search: Record<string, unknown>): { tab?: InboxTab } => {
  const tab = INBOX_TABS.find((key) => key === search.tab);
  return tab && tab !== "all" ? { tab } : {};
};

// Home is the inbox beside the places and the projects, and a card opened
// from it opens beside them (T-904).
const indexRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/",
  component: HomePage,
  validateSearch: (search): { tab?: InboxTab; new?: boolean } => ({
    ...tabSearch(search),
    ...newSearch(search),
  }),
  staticData: { pageSkeleton: "home" },
});

// Every project the sidebar lists, as a card each (T-936).
const projectsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/projects",
  component: AllProjectsPage,
  validateSearch: newSearch,
});

const projectRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/projects/$slug",
  component: ProjectLayout,
  ...answersUnder,
  errorComponent: ProjectRouteError,
  // A move between two projects' copies of one route changes only a param,
  // and the router keeps the page mounted across that: every input the page
  // seeded from the first project would carry over to the second (T-973).
  remountDeps: ({ params }) => params.slug,
});

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/",
  component: IssueListPage,
  validateSearch: (search) => issueSearchSchema.parse(search),
  staticData: { pageSkeleton: "list", backControl: "projects" },
});

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** The page is handed `<main>` as a flex box holding the height left
     * under the header and the full width, a surface with no padding,
     * instead of the centred max-width column; the shell appends no flow
     * content (the version footer) below it. */
    fillsViewport?: boolean;
    /** This route's own boundary answers when the project lookup misses: a
     * card's old address outlives the reader's access to the project that
     * once held it, and only this route knows where the card went. */
    resolvesProjectMiss?: boolean;
    /**
     * Which shape `AppShell` draws inside `<main>` while this route's data is
     * in flight. A declaration rather than a `pendingComponent` on purpose —
     * see the note over `createRouter` (T-265).
     */
    pageSkeleton?: PageSkeletonKind;
    /**
     * Which back control the header wears on a phone, where no page has a
     * gutter or a heading to hang one beside (T-461).
     *
     * The *kind* is static; the destination is not. A card's back goes
     * wherever this history entry was opened from, which only
     * `ReturnViewProvider` knows — so the control named here resolves that
     * itself, exactly as it does on the page.
     */
    backControl?: BackControlKind;
    /**
     * The shell draws neither its header nor its footer: the page owns the
     * whole viewport. For a page whose top edge has to be its own (T-652).
     */
    chromeless?: boolean;
    /** The page brings the sidebar it stands beside, from `md` up. */
    ownSidebar?: boolean;
  }
}

const projectBoardRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "board",
  component: BoardRoute,
  validateSearch: (search) => boardSearchSchema.parse(search),
  staticData: {
    fillsViewport: true,
    pageSkeleton: "board",
    backControl: "projects",
  },
});

const projectInsightsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "insights",
  component: lazyRouteComponent(
    () => import("@/pages/insights.tsx"),
    "InsightsPage",
  ),
  validateSearch: parseInsightsSearch,
  search: { middlewares: [activityDateSearchMiddleware] },
  staticData: { pageSkeleton: "insights", backControl: "projects" },
});

const projectSearchRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "search",
  component: SearchPage,
  validateSearch: (search) => searchPageSchema.parse(search),
  staticData: { pageSkeleton: "search", backControl: "project" },
});

// Registered before issues/$number so the static segment wins the match.
const newIssueRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "issues/new",
  component: NewIssuePage,
  validateSearch: (search) => newIssueSearchSchema.parse(search),
  staticData: { pageSkeleton: "new-issue", backControl: "project" },
});

const issueRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "issues/$number",
  component: IssueDetailPage,
  validateSearch: parseViewerSearch,
  errorComponent: IssueRouteError,
  staticData: {
    resolvesProjectMiss: true,
    pageSkeleton: "detail",
    backControl: "issue",
  },
});

// Lazy: the spec view drags @pierre/diffs and the annotation layer along —
// none of which the rest of the app needs on first paint (T-24 direction).
// The search parser lives in its own module so the page stays unreachable
// from the route table.
const specViewRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "issues/$number/spec",
  component: lazyRouteComponent(
    () => import("@/pages/spec-view.tsx"),
    "SpecViewPage",
  ),
  validateSearch: parseSpecSearch,
  // Not lazy, unlike the component above: an error boundary that arrived in
  // the spec page's own chunk could not answer for a spec that is not here.
  errorComponent: SpecRouteError,
  staticData: { pageSkeleton: "spec", backControl: "spec" },
});

// Where the server sends a top-level visit to an HTML, XML or SVG file's
// `/view` (T-652): the file framed under a bar of todou's own.
const attachmentFrameRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "attachments/$id",
  component: AttachmentFramePage,
  staticData: {
    chromeless: true,
    // A file that moved with its card answers from where it is now, for a
    // reader who can read only that project.
    resolvesProjectMiss: true,
    pageSkeleton: "attachment-frame",
  },
});

// Where the user content site sends a tab that opened a card's file by name
// (T-873); it gives way to the shell page above.
const attachmentByNameRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "issues/$number/attachments/$name",
  component: AttachmentByNamePage,
  staticData: {
    chromeless: true,
    resolvesProjectMiss: true,
    pageSkeleton: "attachment-frame",
  },
});

const projectSettingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "settings",
  component: ProjectSettingsLayout,
  ...answersUnder,
  staticData: { pageSkeleton: "sections", backControl: "projects" },
});

const projectSettingsIndexRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "/",
  component: ProjectGeneralSettingsPage,
});

const projectMembersSettingsRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "members",
  component: ProjectMembersSettingsPage,
});

const projectStatusesSettingsRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "statuses",
  component: ProjectStatusesSettingsPage,
});

const projectLabelsSettingsRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "labels",
  component: ProjectLabelsSettingsPage,
});

const projectMacrosSettingsRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "macros",
  component: ProjectMacrosSettingsPage,
});

const projectReferencesSettingsRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "references",
  component: ProjectReferencesSettingsPage,
});

// Chart roles moved into each status's editor (T-712); old links and
// bookmarks still land on the page that holds them.
const projectInsightsSettingsRoute = createRoute({
  getParentRoute: () => projectSettingsRoute,
  path: "insights",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$slug/settings/statuses",
      params,
      replace: true,
    });
  },
});

// The page home replaced (T-904). Its old links land on home, with the tab
// they asked for, and Back does not return to an address that only redirects.
const inboxRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/inbox",
  validateSearch: tabSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search, replace: true });
  },
});

const mutedRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/inbox/muted",
  component: MutedPage,
  staticData: { pageSkeleton: "muted" },
});

// One path, two spellings: `$ref` all-digits is the permanent id form
// stored text links on, anything else is a login. The page component
// dispatches; the id half redirects to the login half after one lookup.
const userRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/users/$ref",
  staticData: { pageSkeleton: "user" },
  component: UserPage,
  validateSearch: userSearchSchema,
  search: { middlewares: [activityDateSearchMiddleware] },
});

function UserPage() {
  const { ref } = userRoute.useParams();
  // TanStack merges raw search into validated search. Reparse to derive
  // notice metadata exclusively from date fields, never a supplied flag.
  const search = userSearchSchema(userRoute.useSearch());
  const { role = "any", state = "open" } = search;
  const navigate = useNavigate();
  // T-414: keep one userQuery subscriber for either address spelling. A
  // separate numeric-address observer mounting this page after a failed read
  // makes retryOnMount alternate pending/error and repeatedly remount it.
  // The same page owns the read and redirects once the account resolves.
  return (
    <UserProfilePage
      ref={ref}
      redirectToLogin={/^\d{1,15}$/.test(ref)}
      role={role}
      state={state}
      activity_day={search.activity_day}
      activity_invalid={search.activity_invalid}
      onActivityDateChange={(next, options) =>
        void navigate({
          to: "/users/$ref",
          params: { ref },
          search: userSearchParams({
            ...search,
            ...next,
          }),
          replace: options?.replace ?? false,
        })
      }
      // Filter controls rewriting their own page's search params: the case
      // AGENTS.md leaves to navigate() rather than requiring a link.
      onFilters={(next) =>
        void navigate({
          to: "/users/$ref",
          params: { ref },
          // Defaults and validation metadata stay out of shared addresses.
          search: userSearchParams({
            ...search,
            role: next.role ?? role,
            state: next.state ?? state,
          }),
          replace: true,
        })
      }
    />
  );
}

const userSettingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/settings",
  component: UserSettingsLayout,
  ...answersUnder,
  staticData: { pageSkeleton: "sections", ownSidebar: true },
});

const userSettingsIndexRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/settings/profile", replace: true });
  },
});

const profileSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "profile",
  component: ProfileSettingsPage,
});

const appearanceSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "appearance",
  component: AppearanceSettingsPage,
});

const inboxSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "inbox",
  component: InboxSettingsPage,
});

const macrosSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "macros",
  component: MacrosSettingsPage,
});

const signInSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "sign-in",
  component: SignInSettingsPage,
});

const agentsSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "agents",
  component: AgentsSettingsPage,
  // ?state=deactivated selects the Deactivated segment; Active is the default
  // and stays out of the URL.
  validateSearch: (search): { state?: "deactivated" } =>
    search.state === "deactivated" ? { state: "deactivated" } : {},
});

const agentSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "agents/$login",
  component: AgentSettingsPage,
});

const tokensSettingsRoute = createRoute({
  getParentRoute: () => userSettingsRoute,
  path: "tokens",
  component: TokensSettingsPage,
  // User is the default and stays out of the URL, as on the Agents page.
  validateSearch: (search): { holder?: "agents" | "all" } =>
    search.holder === "agents" || search.holder === "all"
      ? { holder: search.holder }
      : {},
});

const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/admin",
  component: AdminLayout,
  ...answersUnder,
  staticData: { pageSkeleton: "sections", ownSidebar: true },
  // In `beforeLoad` rather than in the component, so none of the page's own
  // reads go out. Aimed at the root, because that is where an address the
  // router does not know ends up, and this is to look like one. An account
  // that cannot be read is left to `AuthedLayout`, which already knows what a
  // 401 or an outage means.
  //
  // The module's client is the one `main.tsx` provides, so this reads the
  // cache the page renders from; a test that visits /admin mounts it too.
  beforeLoad: async () => {
    const me = await queryClient
      .ensureQueryData(meQuery)
      .catch(() => undefined);
    if (me !== undefined && !me.is_instance_admin) {
      throw notFound({ routeId: rootRouteId });
    }
  },
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/admin/projects", replace: true });
  },
});

const adminProjectsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "projects",
  component: AdminProjectsPage,
});

const adminBrandingRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "branding",
  component: AdminBrandingPage,
});

const adminUsersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "users",
  component: AdminUsersPage,
});

const adminUserRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "users/$login",
  component: AdminUserPage,
});

const cliAuthRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/cli-auth",
  component: CliAuthPage,
  staticData: { pageSkeleton: "cli-auth" },
});

// Under the authed layout, so a visitor without a session is sent to /login
// and back (T-280) — the page's whole answer depends on who is asking.
const grantAccessRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/grant-access",
  component: GrantAccessPage,
  staticData: { pageSkeleton: "grant-access" },
});

// Where a new tab shows a file still in the composer of another (T-1080).
const stagedFileRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/staged-file",
  component: StagedFilePage,
  staticData: { chromeless: true, pageSkeleton: "attachment-frame" },
});

// Where a new tab shows a part of a mail open in another (T-1062).
const mailPartRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/mail-part",
  component: MailPartPage,
  staticData: { chromeless: true, pageSkeleton: "attachment-frame" },
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  inviteRoute,
  authedRoute.addChildren([
    indexRoute,
    inboxRoute,
    mutedRoute,
    projectsRoute,
    projectRoute.addChildren([
      projectIndexRoute,
      projectBoardRoute,
      projectInsightsRoute,
      projectSearchRoute,
      newIssueRoute,
      issueRoute,
      specViewRoute,
      attachmentFrameRoute,
      attachmentByNameRoute,
      projectSettingsRoute.addChildren([
        projectSettingsIndexRoute,
        projectMembersSettingsRoute,
        projectStatusesSettingsRoute,
        projectLabelsSettingsRoute,
        projectMacrosSettingsRoute,
        projectReferencesSettingsRoute,
        projectInsightsSettingsRoute,
      ]),
    ]),
    userSettingsRoute.addChildren([
      userSettingsIndexRoute,
      profileSettingsRoute,
      appearanceSettingsRoute,
      inboxSettingsRoute,
      macrosSettingsRoute,
      signInSettingsRoute,
      agentsSettingsRoute,
      agentSettingsRoute,
      tokensSettingsRoute,
    ]),
    adminRoute.addChildren([
      adminIndexRoute,
      adminProjectsRoute,
      adminUsersRoute,
      adminBrandingRoute,
      adminUserRoute,
    ]),
    cliAuthRoute,
    grantAccessRoute,
    stagedFileRoute,
    mailPartRoute,
    userRoute,
  ]),
]);

/**
 * Do not add `pendingComponent` to a route here, and do not add
 * `defaultPendingComponent` to this call. Either one makes the router build a
 * Suspense boundary of its own per route (`Match.js:39`, v1.170.25), nested
 * deeper than the one `AppShell` draws inside `<main>` and therefore the one
 * that actually catches — with the route's fallback, not the shell's. Which
 * of the two wins then takes reading the router's source to work out. An
 * app-drawn boundary above the page (the shell's own, inside `<main>`)
 * plus `staticData.pageSkeleton` leaves exactly one possible behaviour
 * (T-265). The router's root-route one (`Match.js:144`) wraps the
 * `<Outlet/>` and outranks anything declared here.
 */
export const router = createRouter({
  routeTree,
  defaultErrorComponent: RouteFailure,
  defaultViewTransition: cardTransitions(),
});

holdCommits(router);

/**
 * A card opening beside or over the collection it was opened from, and
 * closing back to it, animate (T-936, T-965); nothing else does.
 *
 * Only where the browser takes view transition types. Without them the
 * router would still start a view transition for every navigation, with the
 * browser's own cross-fade of the whole page, so there it is left off.
 */
function cardTransitions(): { types: TypesOf } | undefined {
  if (
    typeof window === "undefined" ||
    window.CSS?.supports?.("selector(:active-view-transition-type(a))") !== true
  ) {
    return undefined;
  }
  // A Back or Forward the browser has already animated, as a swipe does:
  // a second animation on top of its own would play the move twice.
  let animatedByBrowser = false;
  window.addEventListener(
    "popstate",
    (event) => {
      animatedByBrowser =
        (event as PopStateEvent & { hasUAVisualTransition?: boolean })
          .hasUAVisualTransition === true;
    },
    { capture: true },
  );
  // The move a transition is playing, until the router has resolved where it
  // went. Landing on an entry can rewrite that entry's state (T-407's restore
  // does, on Back), and each rewrite loads the same address again while the
  // router still says it came from the card: a transition started for each
  // would cut the one playing short and start it over.
  let playing: string | null = null;
  return {
    types: ({ fromLocation, toLocation }) => {
      const skip = animatedByBrowser;
      animatedByBrowser = false;
      if (skip || fromLocation === undefined) return false;
      const move = `${fromLocation.href} ${toLocation.href}`;
      if (move === playing) return false;
      const previous = placeAt(fromLocation);
      const next = placeAt(toLocation);
      const width = readLayoutWidth();
      const shell = readSkinShell();
      const tier = tierOf(width, shell);
      const types = transitionTypes(previous, next, tier);
      if (types !== false) {
        playing = move;
        const resolved = router.subscribe("onResolved", () => {
          playing = null;
          resolved();
        });
        // By the move rather than by the type's name, so a type added for
        // another tier waits the same way.
        const card = cardMove(previous, next);
        if (card !== null) {
          // The card's reads go out from here, the first place that knows the
          // move opens a card: left to the card's render, they would leave
          // only after the old screen is captured, too late to be in by the
          // switch (T-971).
          const opening =
            card === "open" ? openingOf(next, toLocation.hash) : null;
          expectSettle(
            card === "open" ? "card" : "collection",
            opening === null
              ? undefined
              : readOpeningCard(queryClient, opening),
          );
          document.documentElement.style.setProperty(
            "--vt-collection-shift",
            `${collectionShift(width, tier, shell)}px`,
          );
        }
      }
      return types;
    },
  };
}

type TypesOf = (change: {
  fromLocation?: ParsedLocation;
  toLocation: ParsedLocation;
}) => string[] | false;

function placeAt(location: ParsedLocation): Place {
  const [, params, found] = router.getMatchedRoutes(location.pathname);
  return {
    routeId: found?.id,
    params: params as Place["params"],
    search: location.search as { from?: unknown },
  };
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
