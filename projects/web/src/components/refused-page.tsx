import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import type { IdentityRefusal } from "@todou/shared";
import { WindowScrollbar } from "@/components/layout/window-scrollbar.tsx";
import { SiteLogo } from "@/components/shared/site-logo.tsx";
import { useSiteName } from "@/lib/branding.ts";
import type { Refused } from "@/lib/refused.ts";

/** What happened, in the site's name and never in the server's words. */
export function refusalTitle(reason: IdentityRefusal, site: string): string {
  switch (reason) {
    case "provision_denied":
      return `You do not have an account on ${site}`;
    case "account_disabled":
      return "This account is deactivated";
    default:
      return `You do not have access to ${site}`;
  }
}

/**
 * All there is to see for whoever the server knows and does not let in: the
 * login page's card, with none of the app's header, whose links all lead to
 * what they may not read.
 *
 * The server's message stays out of it: it is written for the administrator,
 * and names the settings that refused.
 */
export function RefusedPage({
  refused,
  onRetry,
  retrying,
}: {
  refused: Refused;
  onRetry: () => void;
  retrying: boolean;
}) {
  const site = useSiteName();
  return (
    <div className="todou-page todou-auth-page todou-auth-page--kind-sign-in flex min-h-dvh items-center justify-center">
      <WindowScrollbar headless />
      <Card className="w-80">
        <CardContent className="todou-auth-page-body flex flex-col items-center">
          <div className="todou-auth-page-head flex w-full flex-col items-center text-center">
            <span className="todou-auth-page-logo" aria-hidden>
              <SiteLogo />
            </span>
            <h1 className="todou-auth-page-title max-w-full break-words">
              {refusalTitle(refused.reason, site)}
            </h1>
            {refused.subject !== undefined && (
              <>
                <code className="todou-auth-page-subject block w-full break-all">
                  {refused.subject}
                </code>
                <p className="todou-auth-page-text todou-auth-page-text--size-ui-sm">
                  Send this to your administrator. They need it to link you to
                  an account.
                </p>
              </>
            )}
          </div>
          <Button onClick={onRetry} disabled={retrying}>
            Try again
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
