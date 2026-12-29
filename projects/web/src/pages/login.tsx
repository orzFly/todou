import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { isSameSitePath } from "@todou/shared";
import { useEffect, useRef } from "react";
import { api, authModeQuery } from "@/api/queries.ts";
import { WindowScrollbar } from "@/components/layout/window-scrollbar.tsx";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import { SiteLogo } from "@/components/shared/site-logo.tsx";
import { SITE_NAME, useBranding } from "@/lib/branding.ts";

/** Only same-site paths may be resumed after login (no open redirects). */
export function safeRedirect(value: unknown): string | undefined {
  return isSameSitePath(value) ? value : undefined;
}

/** Human-readable face of the oidc callback's ?error= codes. */
export function oidcErrorText(code: string, label?: string): string {
  switch (code) {
    case "provider_unavailable":
      return label === undefined
        ? "Couldn't sign in."
        : `Couldn't reach ${label}.`;
    case "state_mismatch":
      return "The sign-in attempt expired or was tampered with. Try again.";
    case "exchange_failed":
      return "The identity provider rejected the sign-in. Try again, and check the server logs if it persists.";
    case "claim_missing":
      return "The identity provider sent no usable username. Check the login_claim configuration.";
    case "admission_denied":
      return "Signed in, but this deployment does not admit that account. Ask an administrator to check its admission settings.";
    case "provision_denied":
      return "Signed in, but no account exists here for that identity (and auto-creation is off).";
    case "account_disabled":
      return "This account is deactivated.";
    default:
      return "Couldn't sign in.";
  }
}

export function oidcLoginUrl(
  redirect: string | undefined,
  provider?: string,
): string {
  const path =
    provider === undefined
      ? "/api/auth/login"
      : `/api/auth/login/${encodeURIComponent(provider)}`;
  const url = new URL(path, window.location.origin);
  if (redirect) url.searchParams.set("redirect", redirect);
  return url.toString();
}

/**
 * Login is always explicit, but never interactive: single mode exchanges
 * nothing for a session, oidc navigates to the IdP. The page only really
 * shows itself on errors — or in forward mode, where reaching it at all
 * means the proxy did not do its job. The exceptions are oidc right after a
 * logout: going straight back to the IdP would sign the same account in
 * again, so the page waits for a click (T-636); and oidc with several
 * providers, where there is a choice to make (T-675).
 */
export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const attempted = useRef(false);
  const mode = useQuery(authModeQuery);

  const redirect = safeRedirect(search.redirect);
  const oidcError = typeof search.error === "string" ? search.error : null;
  const loggedOut = search.logged_out === true;
  const brand = useBranding();
  const providers = mode.data?.providers ?? [];
  // With a choice to make, the page waits for it: going straight to one
  // provider would shut the door whenever that one is down.
  const choosing = providers.length > 1;
  const onlyProvider = choosing ? undefined : providers[0]?.id;
  // What the page names is what the server answered. The address only says
  // which of those it is about.
  const failedProvider = providers.find((p) => p.id === search.provider);
  const refused = mode.data?.refused_sign_in;
  // The address and the answer can be of two sign-ins, one in another tab.
  const refusedSubject =
    oidcError === "provision_denied" && refused?.provider === search.provider
      ? refused?.subject
      : undefined;

  const login = useMutation({
    mutationFn: () => api.login(),
    onSuccess: (me) => {
      queryClient.setQueryData(["me"], me);
      if (redirect) {
        // A plain href, not a typed route (it carries arbitrary search
        // params like /cli-auth?port=…); a full navigation is fine here.
        window.location.assign(redirect);
      } else {
        navigate({ to: "/" });
      }
    },
  });

  const modeName = mode.data?.mode;
  useEffect(() => {
    if (attempted.current || modeName === undefined) return;
    attempted.current = true;
    if (modeName === "single") {
      login.mutate();
    } else if (modeName === "oidc" && !oidcError && !loggedOut && !choosing) {
      window.location.assign(oidcLoginUrl(redirect, onlyProvider));
    }
  }, [
    modeName,
    oidcError,
    loggedOut,
    choosing,
    onlyProvider,
    redirect,
    login.mutate,
  ]);

  const providerButtons = (
    <div className="todou-auth-page-actions flex w-full flex-col">
      {providers.map(({ id, label }) => (
        <Button key={id} asChild variant="outline" className="w-full">
          <a href={oidcLoginUrl(redirect, id)}>Sign in with {label}</a>
        </Button>
      ))}
    </div>
  );

  return (
    <div className="todou-page todou-auth-page todou-auth-page--kind-sign-in flex min-h-dvh items-center justify-center">
      <WindowScrollbar headless />
      <Card className="w-80">
        <CardContent className="todou-auth-page-body flex flex-col items-center">
          <h1 className="sr-only">Sign in to {brand.name ?? SITE_NAME}</h1>
          {/* As the heading has it, so it is not said twice. */}
          <div
            className="todou-auth-page-brand flex max-w-full flex-col items-center"
            aria-hidden
          >
            <span className="todou-auth-page-logo">
              <SiteLogo />
            </span>
            {brand.name !== null && (
              <span className="todou-auth-page-title max-w-full text-center break-words">
                {brand.name}
              </span>
            )}
          </div>
          {mode.isError ? (
            <LoadFailure
              orientation="vertical"
              message="Couldn't reach the todou server"
              detail={mode.error.message}
              onRetry={() => mode.refetch()}
              retrying={mode.isFetching}
            />
          ) : modeName === "forward" ? (
            <p className="todou-auth-page-error todou-auth-page-error--size-ui text-center">
              The reverse proxy did not send an identity header. Check the
              forward-auth setup (auth.forward.user_header and
              http.trusted_proxies).
            </p>
          ) : modeName === "oidc" && oidcError ? (
            <>
              <p className="todou-auth-page-error todou-auth-page-error--size-ui text-center">
                {oidcErrorText(oidcError, failedProvider?.label)}
              </p>
              {refusedSubject !== undefined ? (
                <div className="todou-auth-page-subject-group flex w-full flex-col items-center">
                  <code className="todou-auth-page-subject block w-full break-all">
                    {refusedSubject}
                  </code>
                  <p className="todou-auth-page-text todou-auth-page-text--size-ui-sm text-center">
                    This is the subject your identity provider asserted. If you
                    believe you should have access, send it to your
                    administrator — it is what they need to link or create your
                    account.
                  </p>
                </div>
              ) : null}
              {oidcError === "provision_denied" && choosing ? (
                <p className="todou-auth-page-text todou-auth-page-text--size-ui-sm text-center">
                  Already have an account? Sign in with another provider, then
                  link this one under Settings → Sign-in.
                </p>
              ) : null}
              {choosing ? (
                providerButtons
              ) : (
                <Button
                  onClick={() =>
                    window.location.assign(oidcLoginUrl(redirect, onlyProvider))
                  }
                >
                  Try again
                </Button>
              )}
            </>
          ) : modeName === "oidc" && loggedOut ? (
            <>
              <p className="todou-auth-page-text todou-auth-page-text--size-ui text-center">
                Your identity provider may still have you signed in. On a shared
                computer, sign out there too.
              </p>
              {choosing ? (
                providerButtons
              ) : (
                <Button asChild>
                  <a href={oidcLoginUrl(redirect, onlyProvider)}>Sign in</a>
                </Button>
              )}
            </>
          ) : modeName === "oidc" && choosing ? (
            providerButtons
          ) : login.isError ? (
            <>
              <ActionFailure
                message="Couldn't sign in."
                detail={login.error}
                className="text-center"
              />
              <Button onClick={() => login.mutate()}>Try again</Button>
            </>
          ) : (
            <p className="todou-auth-page-text todou-auth-page-text--size-ui">
              Signing in to todou…
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
