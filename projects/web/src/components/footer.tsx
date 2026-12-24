import { useQuery } from "@tanstack/react-query";
import { clsx } from "clsx";
import { versionQuery } from "@/api/queries.ts";
import { REPO_URL, WEB_VERSION } from "@/lib/version.ts";

/**
 * A mismatch is the normal, transient state of a half-finished deploy
 * (static assets updated but the server not yet restarted, or the reverse),
 * so it changes color only — no border, no icon, no toast. While the server
 * version is unknown (old server, request in flight, offline) the footer
 * shows just the web version rather than alarming anyone.
 *
 * No explanation beside or behind it — no (i), no `title`: the user turned
 * both down (T-809). AGENTS.md, "Interface text says what the screen cannot".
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
    <footer className={clsx("todou-footer text-center", className)}>
      <a
        href={REPO_URL}
        target="_blank"
        rel="noreferrer"
        data-mismatch={mismatch ? "" : undefined}
        className="todou-footer-version"
      >
        {mismatch
          ? `todou web ${WEB_VERSION} · server ${serverVersion}`
          : `todou ${WEB_VERSION}`}
      </a>
    </footer>
  );
}
