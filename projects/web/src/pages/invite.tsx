import { Avatar } from "@orz/ui/components/avatar";
import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import type { AuthMode, InviteOpened, InvitePreview, Me } from "@todou/shared";
import type { ReactNode } from "react";
import { PREF_DEFAULTS } from "@/api/prefs.ts";
import { api, authModeQuery, meQuery, projectQuery } from "@/api/queries.ts";
import { WindowScrollbar } from "@/components/layout/window-scrollbar.tsx";
import { InviteCardSkeleton } from "@/components/page-skeleton.tsx";
import {
  AccessNames,
  AccessPair,
  AccessSlot,
} from "@/components/shared/access-pair.tsx";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import { FallbackGlyph } from "@/components/shared/fallback-glyph.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { SiteLogo } from "@/components/shared/site-logo.tsx";
import {
  displayNameOf,
  initialsOf,
  UserAvatar,
} from "@/components/shared/user-chip.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";
import { isMissing, statusOf } from "@/lib/http-status.ts";
import { slugify } from "@/lib/slugify.ts";
import { oidcLoginUrl } from "@/pages/login.tsx";

/**
 * Where an invite link lands (T-674): who invites you, into which project and
 * as what, and under it the one thing there is to press. It stands outside the
 * shell, like the login page, because whoever opens it may have no account.
 *
 * Looking at it uses nothing up. A link is used by pressing Join, so a chat
 * that opens the address to preview it leaves the link as it was.
 */
export function InvitePage() {
  const { token } = useParams({ from: "/invite/$token" });
  const me = useQuery(meQuery);
  const stranger = me.isError && statusOf(me.error) === 401;
  const mode = useQuery(authModeQuery);
  const open = useQuery({
    queryKey: ["invite", token, "open", me.data?.id],
    queryFn: () => api.openInvite(token),
    enabled: me.data !== undefined && !stranger,
  });
  const preview = useQuery({
    queryKey: ["invite", token, "preview"],
    queryFn: () => api.previewInvite(token),
    enabled: stranger,
  });
  const invite = stranger ? preview : open;

  // Told of nothing is what this is about: a link that does not work is an
  // answer, and what was read before stays through a passing failure.
  const failed = [stranger ? null : me, mode, invite].find(
    (read) =>
      read?.isError &&
      read.data === undefined &&
      !(read === invite && isMissing(read.error)),
  );
  if (failed) {
    return (
      <Sheet>
        <Card className="w-full">
          <CardContent className="todou-auth-page-body flex flex-col">
            <LoadFailure
              orientation="vertical"
              message="Couldn't load this invite"
              detail={failed.error?.message}
              onRetry={() => void failed.refetch()}
              retrying={failed.isFetching}
            />
          </CardContent>
        </Card>
      </Sheet>
    );
  }
  if (isMissing(invite.error)) return <Dead />;
  if (mode.data === undefined) return <Waiting />;
  if (stranger) {
    return preview.data === undefined ? (
      <Waiting />
    ) : (
      <SignIn invite={preview.data} token={token} mode={mode.data} />
    );
  }
  if (me.data === undefined || open.data === undefined) return <Waiting />;
  if (open.data.member !== null) {
    return <Already me={me.data} project={open.data.member} />;
  }
  if (open.data.invite === null) return <Dead />;
  return (
    <Confirm
      me={me.data}
      invite={open.data.invite}
      token={token}
      mayLeave={mode.data.mode !== "forward"}
    />
  );
}

/** The page's own ground, with the site's mark over the one card on it. */
function Sheet({ children }: { children: ReactNode }) {
  return (
    <div className="todou-page todou-auth-page todou-auth-page--kind-invite flex min-h-dvh items-center justify-center">
      <WindowScrollbar headless />
      <div className="todou-auth-page-sheet flex w-full max-w-lg flex-col items-center">
        <span className="todou-auth-page-logo" aria-hidden>
          <SiteLogo />
        </span>
        {children}
      </div>
    </div>
  );
}

const Waiting = () => (
  <Sheet>
    <InviteCardSkeleton />
  </Sheet>
);

function InviteCard({
  pair,
  title,
  children,
}: {
  pair?: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <Sheet>
      <Card className="w-full">
        <CardContent className="todou-auth-page-body flex flex-col">
          {pair}
          {/* What the card says can change under the button that was pressed,
              and a screen reader hears it. */}
          <div
            aria-live="polite"
            className="todou-auth-page-head flex flex-col text-center text-balance"
          >
            <h1 className="todou-auth-page-title wrap-anywhere">{title}</h1>
          </div>
          {children}
        </CardContent>
      </Card>
    </Sheet>
  );
}

const invited = (invite: InvitePreview) =>
  `${invite.invited_by} invited you to ${invite.project_name}`;

const RoleGiven = ({ invite }: { invite: InvitePreview }) => (
  <span className="todou-grant-access-as">{invite.role}</span>
);

function Account({ me, children }: { me: Me; children?: ReactNode }) {
  return (
    <>
      <UserAvatar user={me} className="todou-grant-access-face" aria-hidden />
      <AccessNames>
        <span className="todou-grant-access-name">{displayNameOf(me)}</span>
        <span className="todou-grant-access-login">@{me.login}</span>
      </AccessNames>
      {children}
    </>
  );
}

const ProjectName = ({ name }: { name: string }) => (
  <AccessNames>
    <span className="todou-grant-access-name">{name}</span>
  </AccessNames>
);

/**
 * A project to somebody outside it: its initials, drawn the way they are by
 * default. Its picture and its prefix are for its members, and whoever has not
 * signed in has no preference to go by.
 */
function ProjectOutside({ name }: { name: string }) {
  return (
    <>
      <Avatar
        shape="square"
        className="todou-grant-access-face inline-flex"
        aria-hidden
      >
        <FallbackGlyph
          text={initialsOf(name)}
          generator={PREF_DEFAULTS.project_icon_fallback}
          // Its colour comes from its slug, which the invite does not say;
          // most projects have the one their name makes.
          seed={slugify(name)}
        />
      </Avatar>
      <ProjectName name={name} />
    </>
  );
}

function SignIn({
  invite,
  token,
  mode: { mode, providers = [] },
}: {
  invite: InvitePreview;
  token: string;
  mode: AuthMode;
}) {
  const back = `/invite/${token}`;
  const [first, ...others] = providers;
  return (
    <InviteCard
      title={invited(invite)}
      pair={
        <AccessPair
          who={
            <>
              <AccessSlot of="account" />
              <AccessNames>
                <span className="todou-grant-access-name">You</span>
              </AccessNames>
            </>
          }
          as={<RoleGiven invite={invite} />}
          to={<ProjectOutside name={invite.project_name} />}
        />
      }
    >
      {mode === "oidc" && others.length > 0 ? (
        <div className="todou-auth-page-actions flex w-full flex-col">
          {providers.map(({ id, label }) => (
            <Button key={id} asChild variant="outline" className="w-full">
              <a href={oidcLoginUrl(back, id)}>Sign in with {label}</a>
            </Button>
          ))}
        </div>
      ) : (
        <Button asChild size="lg" className="w-full">
          {mode === "oidc" ? (
            <a href={oidcLoginUrl(back, first?.id)}>Sign in to join</a>
          ) : (
            // Where a proxy that sent nobody's name is reported.
            <Link to="/login" search={{ redirect: back }}>
              Sign in to join
            </Link>
          )}
        </Button>
      )}
    </InviteCard>
  );
}

function Confirm({
  me,
  invite,
  token,
  mayLeave,
}: {
  me: Me;
  invite: InvitePreview;
  token: string;
  /** Not where a proxy holds the sign-in: leaving would change nothing. */
  mayLeave: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const join = useMutation({
    mutationFn: () => api.joinByInvite(token),
    onSuccess: async ({ slug }) => {
      // Whatever was read before was read by somebody who was not in there.
      await queryClient.invalidateQueries({ refetchType: "none" });
      await navigate({
        to: "/projects/$slug",
        params: { slug },
        replace: true,
      });
    },
    onError: (error) => {
      // An admin has added them in the meantime, and this page says so.
      if (statusOf(error) === 409) {
        void queryClient.invalidateQueries({ queryKey: ["invite", token] });
      }
    },
  });
  const leave = useMutation({
    mutationFn: () => api.logout(),
    onSuccess: () => {
      queryClient.clear();
      navigate({
        to: "/login",
        search: { logged_out: true, redirect: `/invite/${token}` },
      });
    },
    onError: (error) => toastFailure("Couldn't sign out", error),
  });
  const status = statusOf(join.error);
  if (status === 404) return <Dead />;
  const busy = join.isPending || leave.isPending;

  return (
    <InviteCard
      title={invited(invite)}
      pair={
        <AccessPair
          who={
            <Account me={me}>
              {mayLeave && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-auto"
                  disabled={busy}
                  onClick={() => leave.mutate()}
                >
                  Switch account
                </Button>
              )}
            </Account>
          }
          as={<RoleGiven invite={invite} />}
          to={<ProjectOutside name={invite.project_name} />}
        />
      }
    >
      {join.isError && status !== 409 && (
        <ActionFailure
          className="todou-grant-access-failure"
          message="Couldn't join."
          detail={join.error}
        />
      )}
      <Button
        size="lg"
        className="todou-auth-page-act w-full"
        disabled={busy}
        onClick={() => join.mutate()}
      >
        Join {invite.project_name}
      </Button>
    </InviteCard>
  );
}

function Already({
  me,
  project: { slug, name },
}: {
  me: Me;
  project: NonNullable<InviteOpened["member"]>;
}) {
  // For its picture and prefix, which are a member's to see. Without them it
  // is still the right project.
  const project = useQuery(projectQuery(slug));
  if (project.isPending) return <Waiting />;
  return (
    <InviteCard
      title={`You are already in ${name}`}
      pair={
        <AccessPair
          who={<Account me={me} />}
          mark="done"
          to={
            <>
              <ProjectIcon
                project={{
                  slug,
                  name,
                  prefix: project.data?.ref_prefix,
                  icon_url: project.data?.icon_url,
                }}
                className="todou-grant-access-face"
                aria-hidden
              />
              <ProjectName name={name} />
            </>
          }
        />
      }
    >
      <Button
        asChild
        size="lg"
        variant="outline"
        className="todou-auth-page-act w-full"
      >
        <Link to="/projects/$slug" params={{ slug }}>
          Open {name}
        </Link>
      </Button>
    </InviteCard>
  );
}

/**
 * Expired, revoked, used up, mistyped, or not theirs since they were removed:
 * the server says no more than that, so neither does this.
 */
function Dead() {
  return (
    <InviteCard title="This invite link no longer works">
      <p className="todou-auth-page-text todou-auth-page-text--size-ui text-center text-balance">
        Ask whoever sent it for a new one.
      </p>
    </InviteCard>
  );
}
