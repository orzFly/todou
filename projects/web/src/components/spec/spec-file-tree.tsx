import { cn } from "@orz/ui";
import { FileTree, FileTreeItem } from "@orz/ui/components/file-tree";
import { TreeCount } from "@orz/ui/components/tree";
import type { FileStatus } from "@orz/ui/lib/file-tree";
import { isPlainClick } from "@orz/ui/lib/link";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { FileTreeSkeleton } from "@/components/page-skeleton.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { CHANGE_STEPPED } from "@/lib/spec-change-nav.ts";
import type { SpecSearch } from "@/lib/spec-search.ts";

/** Every folder on the way to each path, as `FileTree` names them. */
function foldersOf(paths: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      folders.add(`${parts.slice(0, i).join("/")}/`);
    }
  }
  return [...folders].sort();
}

/**
 * Follows `locate` as the page scrolls, coalesced to a frame, re-rendering
 * only when the answer changes: the page around it renders the whole
 * document, and must not re-render with every file the reader scrolls past
 * (T-601).
 */
function useLocated(
  locate: (() => string | undefined) | undefined,
  stepped: EventTarget | undefined,
) {
  const [located, setLocated] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (locate === undefined) return;
    let frame = 0;
    const sync = () => {
      frame = 0;
      setLocated(locate());
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    stepped?.addEventListener(CHANGE_STEPPED, schedule);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      stepped?.removeEventListener(CHANGE_STEPPED, schedule);
    };
  }, [locate, stepped]);
  return locate === undefined ? undefined : located;
}

/**
 * The spec's files: the rail beside the document from lg up, and the Files
 * sheet below it. Each row is a link to that file in the same version,
 * baseline and presentation.
 */
export function SpecFileTree({
  paths,
  status,
  renamedFrom,
  unresolved,
  current,
  locate,
  stepped,
  params,
  searchFor,
  loading = false,
  skeletonRows,
  onNavigate,
  className,
}: {
  paths: readonly string[];
  /** Only while comparing. */
  status?: Readonly<Record<string, FileStatus>>;
  renamedFrom: ReadonlyMap<string, string>;
  unresolved: ReadonlyMap<string, number>;
  /** The file on screen. */
  current?: string;
  /**
   * In the source diff, where every file is on screen at once: the one at
   * the top line, which follows the reader's scrolling instead of `current`.
   */
  locate?: () => string | undefined;
  /** Hears ↓ step onto a file at the bottom of the page, which scrolls nothing. */
  stepped?: EventTarget;
  params: { slug: string; number: string };
  /** Carries the version, baseline and presentation across a file switch. */
  searchFor: (path: string) => SpecSearch;
  /**
   * While the baseline's files are on their way: rows drawn before them
   * would gain a removed file and lose a renamed one's old row once they
   * came.
   */
  loading?: boolean;
  skeletonRows: number;
  /** A plain click on a row, which the sheet closes on. */
  onNavigate?: () => void;
  className?: string;
}) {
  // Read here rather than threaded down: the rail is the page's busiest way
  // of staying on the page, and a file switch that dropped the origin would
  // cost the reader the collection they came from (T-407).
  const returnState = useReturnLinkState();
  const located = useLocated(locate, stepped);
  const folders = useMemo(() => foldersOf(paths), [paths]);

  return (
    // `pb-1`: orz draws each row's drop line 3px past the row even with no
    // drag going, so the last row's reaches 3px under the tree, and the rail
    // and the Files sheet, both scrollers, scrolled by that much with every
    // file on screen (T-890). TODO: drop once orzui UI-432 keeps it inside.
    <nav aria-label="Files" className={cn("pb-1", className)}>
      {loading ? (
        <FileTreeSkeleton rows={skeletonRows} />
      ) : (
        <FileTree
          // A folder that comes with another version opens as the rest did.
          key={folders.join("\n")}
          aria-label="Files"
          paths={paths}
          status={status}
          defaultExpanded={folders}
          current={locate === undefined ? current : located}
          currentToken={locate === undefined ? "page" : "location"}
        >
          {(file) => {
            if (file.directory) return <FileTreeItem />;
            const from = renamedFrom.get(file.path);
            const count = unresolved.get(file.path) ?? 0;
            return (
              <FileTreeItem asChild>
                <Link
                  to="/projects/$slug/issues/$number/spec"
                  params={params}
                  search={searchFor(file.path)}
                  state={returnState}
                  onClick={(event) => {
                    // A modified click opens a tab behind the sheet; the
                    // reader is still choosing here, so it stays.
                    if (isPlainClick(event)) onNavigate?.();
                  }}
                >
                  {from !== undefined && (
                    // Gives way before the file's own name does: the old
                    // path is the one the reader already knows less well.
                    <span className="min-w-0 shrink-[4] truncate text-ui-sm text-muted-foreground">
                      ← {from}
                    </span>
                  )}
                  {count > 0 && (
                    // Grown rather than pushed with `ml-auto`: the status
                    // letter after it is pushed that way too, and two auto
                    // margins would split the room and strand the count
                    // halfway along the row.
                    <TreeCount className="grow text-right">
                      {count}
                      <span className="sr-only">
                        {count === 1
                          ? " unresolved comment"
                          : " unresolved comments"}
                      </span>
                    </TreeCount>
                  )}
                </Link>
              </FileTreeItem>
            );
          }}
        </FileTree>
      )}
    </nav>
  );
}
