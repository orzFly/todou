import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { isSameSitePath } from "@todou/shared";
import { useEffect, useRef } from "react";
import { api, authModeQuery } from "@/api/queries.ts";
import { ActionFailure } from "@/components/shared/action-failure.tsx";

/** Only same-site paths may be resumed after login (no open redirects). */
export function safeRedirect(value: unknown): string | undefined {
  return isSameSitePath(value) ? value : undefined;
}

/** Human-readable face of the oidc callback's ?error= codes. */
export function oidcErrorText(code: string): string {
  switch (code) {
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
    default:
      return "Couldn't sign in.";
  }
}

export function oidcLoginUrl(redirect: string | undefined): string {
  const url = new URL("/api/auth/login", window.location.origin);
  if (redirect) url.searchParams.set("redirect", redirect);
  return url.toString();
}

/**
 * Login is always explicit, but never interactive: single mode exchanges
 * nothing for a session, oidc navigates to the IdP. The page only really
 * shows itself on errors — or in forward mode, where reaching it at all
 * means the proxy did not do its job. The exception is oidc right after a
 * logout: going straight back to the IdP would sign the same account in
 * again, so the page waits for a click (T-636).
 */
export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const attempted = useRef(false);
  const mode = useQuery(authModeQuery);

  const redirect = safeRedirect(search.redirect);
  const oidcError = typeof search.error === "string" ? search.error : null;
  const oidcSubject =
    typeof search.subject === "string" && search.subject !== ""
      ? search.subject
      : null;
  const loggedOut = search.logged_out === true;

  const login = useMutation({
    mutationFn: () => api.login(),
    onSuccess: (me) => {
      queryClient.setQueryData(["me"], me);
      if (redirect) {
        // A plain href, not a typed route (it carries arbitrary search
        // params like /cli-auth?port=…); a full navigation is fine here.
        window.location.assign(redirect);
      } else {
        navigate({ to: "/projects" });
      }
    },
  });

  const modeName = mode.data?.mode;
  useEffect(() => {
    if (attempted.current || modeName === undefined) return;
    attempted.current = true;
    if (modeName === "single") {
      login.mutate();
    } else if (modeName === "oidc" && !oidcError && !loggedOut) {
      window.location.assign(oidcLoginUrl(redirect));
    }
  }, [modeName, oidcError, loggedOut, redirect, login.mutate]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background">
      <Card className="w-80">
        <CardContent className="flex flex-col items-center gap-4 pt-6">
          <span className="text-4xl" aria-hidden>
            🥔
          </span>
          {mode.isError ? (
            <LoadFailure
              orientation="vertical"
              message="Couldn't reach the todou server"
              detail={mode.error.message}
              onRetry={() => mode.refetch()}
              retrying={mode.isFetching}
            />
          ) : modeName === "forward" ? (
            <p className="text-center text-ui text-destructive">
              The reverse proxy did not send an identity header. Check the
              forward-auth setup (auth.forward.user_header and
              http.trusted_proxies).
            </p>
          ) : modeName === "oidc" && oidcError ? (
            <>
              <p className="text-center text-ui text-destructive">
                {oidcErrorText(oidcError)}
              </p>
              {oidcSubject ? (
                <div className="flex w-full flex-col items-center gap-1">
                  <code className="block w-full rounded-md bg-muted px-2 py-1 font-mono text-ui-sm break-all">
                    {oidcSubject}
                  </code>
                  <p className="text-center text-ui-sm text-muted-foreground">
                    This is the subject your identity provider asserted. If you
                    believe you should have access, send it to your
                    administrator — it is what they need to link or create your
                    account.
                  </p>
                </div>
              ) : null}
              <Button
                onClick={() => window.location.assign(oidcLoginUrl(redirect))}
              >
                Try again
              </Button>
            </>
          ) : modeName === "oidc" && loggedOut ? (
            <>
              <p className="text-center text-ui text-muted-foreground">
                Your identity provider may still have you signed in. On a shared
                computer, sign out there too.
              </p>
              <Button asChild>
                <a href={oidcLoginUrl(redirect)}>Sign in</a>
              </Button>
            </>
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
            <p className="text-ui text-muted-foreground">
              Signing in to todou…
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
