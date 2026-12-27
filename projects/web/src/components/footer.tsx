import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { useQuery } from "@tanstack/react-query";
import { clsx } from "clsx";
import { RotateCwIcon } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { versionQuery } from "@/api/queries.ts";
import { REPO_URL, versionChange, WEB_VERSION } from "@/lib/version.ts";

/**
 * A mismatch is the normal state of every tab left open over a deploy, so it
 * takes the one line agreeing does, with a mark that reloads the page into the
 * new version (T-1146). While the server version is unknown (old server,
 * request in flight, offline) the footer shows just the web version rather
 * than alarming anyone.
 *
 * The tooltip is the two versions in full and nothing else, as the user asked
 * for it. No explanation beside or behind them, no (i) and no `title`: the
 * user turned both down (T-809). AGENTS.md, "Interface text says what the
 * screen cannot".
 */
export function VersionFooter({
  className = "mx-auto max-w-6xl",
}: {
  /** Where it stands: under `<main>`, or at the foot of the sidebar (T-936). */
  className?: string;
}) {
  const server = useQuery(versionQuery);
  const serverVersion = server.data?.version;
  const mismatch = serverVersion !== undefined && serverVersion !== WEB_VERSION;
  return (
    <footer className={clsx("todou-footer flex", className)}>
      {mismatch ? (
        <>
          <BothVersions server={serverVersion}>
            <VersionLink mismatch>
              todou {versionChange(WEB_VERSION, serverVersion)}
            </VersionLink>
          </BothVersions>
          <BothVersions server={serverVersion}>
            <button
              type="button"
              aria-label="Reload"
              className="todou-footer-reload relative -mr-1.5 flex shrink-0 items-center justify-center touch:hit-area"
              onClick={() => window.location.reload()}
            >
              <RotateCwIcon className="todou-footer-reload-icon" />
            </button>
          </BothVersions>
        </>
      ) : (
        <VersionLink>todou {WEB_VERSION}</VersionLink>
      )}
    </footer>
  );
}

function VersionLink({
  mismatch = false,
  ...props
}: ComponentProps<"a"> & { mismatch?: boolean }) {
  return (
    <a
      {...props}
      href={REPO_URL}
      target="_blank"
      rel="noreferrer"
      data-mismatch={mismatch ? "" : undefined}
      className="todou-footer-version min-w-0 truncate"
    />
  );
}

function BothVersions({
  server,
  children,
}: {
  server: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>
        <span className="todou-footer-versions grid">
          <span>web</span>
          <span>{WEB_VERSION}</span>
          <span>server</span>
          <span>{server}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
