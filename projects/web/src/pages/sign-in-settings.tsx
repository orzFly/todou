import { Button } from "@orz/ui/components/button";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import type { AuthProvider, Identity } from "@todou/shared";
import { LogInIcon } from "lucide-react";
import { api, authModeQuery, myIdentitiesQuery } from "@/api/queries.ts";
import { PageHead } from "@/components/shared/page-head.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { oidcErrorText } from "@/pages/login.tsx";

/** Human-readable face of the link flow's ?error= codes (T-675). */
export function linkErrorText(code: string, label: string | undefined): string {
  if (label === undefined) return oidcErrorText(code);
  switch (code) {
    case "identity_taken":
      return `That ${label} account is already linked to another todou account.`;
    case "already_linked":
      return `This account is already linked to ${label}.`;
    case "session_changed":
      return `Your todou session changed while linking ${label}. Try again.`;
    case "admission_denied":
      return `${label} signed you in, but this deployment does not admit that account.`;
    case "provider_unavailable":
      return `Couldn't reach ${label}.`;
    default:
      return oidcErrorText(code);
  }
}

export function oidcLinkUrl(provider: string): string {
  return new URL(
    `/api/auth/link/${encodeURIComponent(provider)}`,
    window.location.origin,
  ).toString();
}

/**
 * Linking is a browser trip through the provider, so Link is a plain link to
 * the server's endpoint, and the outcome comes back to this page — as
 * `?error=` when it failed.
 */
export function SignInSettingsPage() {
  const authMode = useQuery(authModeQuery);
  const oidc = authMode.data?.mode === "oidc";
  const identities = useQuery({ ...myIdentitiesQuery, enabled: oidc });
  // `strict: false` for the same shim-route reason as the Agents page.
  const search = useSearch({ strict: false }) as {
    error?: unknown;
    provider?: unknown;
  };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { replace, notice } = useReadFailure(
    [
      authMode.isError ? authMode.error : null,
      identities.isError ? identities.error : null,
    ],
    identities.data !== undefined,
    myIdentitiesQuery.queryKey,
  );

  const errorCode = typeof search.error === "string" ? search.error : null;
  const unlink = useMutation({
    mutationFn: (provider: AuthProvider) => api.unlinkMyIdentity(provider.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: myIdentitiesQuery.queryKey });
      // An error from an earlier link attempt no longer describes the page.
      if (errorCode !== null) {
        navigate({ to: ".", search: {}, replace: true });
      }
    },
    onError: (error, provider) =>
      toastFailure(`Couldn't unlink ${provider.label}`, error),
  });

  if (authMode.data !== undefined && !oidc) {
    return <Navigate to="/settings/profile" replace />;
  }

  const providers = authMode.data?.providers ?? [];
  const errorProvider =
    typeof search.provider === "string" ? search.provider : undefined;
  const errorLabel =
    errorProvider === undefined
      ? undefined
      : (providers.find((p) => p.id === errorProvider)?.label ?? errorProvider);

  // Only providers configured now count: a sign-in left behind under one the
  // deployment dropped can no longer sign anybody in.
  const byProvider = new Map(
    (identities.data?.identities ?? []).map((identity) => [
      identity.provider,
      identity,
    ]),
  );
  const linkedCount = providers.filter((p) => byProvider.has(p.id)).length;

  return (
    <>
      <PageHead title="Sign-in" />
      <div className="space-y-4">
        {errorCode !== null && (
          <p role="alert" className="todou-sign-in-settings-error">
            {linkErrorText(errorCode, errorLabel)}
          </p>
        )}
        {replace !== null ? (
          <LoadFailure
            orientation="horizontal"
            icon={LogInIcon}
            message="Couldn't load your sign-ins"
            detail={replace}
            onRetry={() => {
              if (authMode.isError) authMode.refetch();
              identities.refetch();
            }}
            retrying={authMode.isFetching || identities.isFetching}
          />
        ) : authMode.data === undefined ? null : (
          <>
            {notice !== null && (
              <RefreshFailure
                what="sign-ins"
                detail={notice}
                onRetry={() => identities.refetch()}
                retrying={identities.isFetching}
              />
            )}
            <List variant="collection" framed>
              <ul>
                {providers.map((provider) => (
                  <ProviderRow
                    key={provider.id}
                    provider={provider}
                    loading={identities.data === undefined}
                    identity={byProvider.get(provider.id)}
                    lastOne={linkedCount <= 1}
                    unlinking={unlink.isPending}
                    onUnlink={() => unlink.mutate(provider)}
                  />
                ))}
              </ul>
            </List>
          </>
        )}
      </div>
    </>
  );
}

function ProviderRow({
  provider,
  loading,
  identity,
  lastOne,
  unlinking,
  onUnlink,
}: {
  provider: AuthProvider;
  loading: boolean;
  identity: Identity | undefined;
  lastOne: boolean;
  unlinking: boolean;
  onUnlink: () => void;
}) {
  return (
    <ListItem asChild>
      <li className="todou-account-row flex items-center">
        <span className="todou-account-row-body flex min-w-0 flex-1 items-baseline">
          <span className="todou-account-row-name truncate">
            {provider.label}
          </span>
          {identity?.upstream_name ? (
            <span className="todou-account-row-note truncate">
              {identity.upstream_name}
            </span>
          ) : null}
        </span>
        {loading ? (
          <DelayedSkeleton className="shrink-0">
            <Skeleton className="h-7 w-16" />
          </DelayedSkeleton>
        ) : identity ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Unlink ${provider.label}`}
            disabled={lastOne || unlinking}
            onClick={onUnlink}
          >
            Unlink
          </Button>
        ) : (
          <Button asChild size="sm">
            {/* biome-ignore lint/a11y/noAmbiguousAnchorText: the rule reads
            only the visible word; the accessible name is the aria-label,
            which carries the provider the row is about. */}
            <a
              href={oidcLinkUrl(provider.id)}
              aria-label={`Link ${provider.label}`}
            >
              Link
            </a>
          </Button>
        )}
      </li>
    </ListItem>
  );
}
