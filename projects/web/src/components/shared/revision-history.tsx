import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogTitle,
  DialogTitleBar,
} from "@orz/ui/components/dialog";
import { List, ListItem } from "@orz/ui/components/list";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@orz/ui/components/popover";
import {
  DelayedSkeleton,
  DelayedSkeletonProvider,
  Skeleton,
} from "@orz/ui/components/skeleton";
import { formatTimestamp, Timestamp } from "@orz/ui/components/timestamp";
import { Toggle } from "@orz/ui/components/toggle";
import {
  LazyMultiFileDiff,
  PIERRE_HIGHLIGHTER,
  PIERRE_THEME_TYPE,
  redrawOnRemount,
  useSyntaxTheme,
} from "@orz/ui-code";
import { ContentLoading } from "@orz/ui-content";
import { hashKey, useQuery } from "@tanstack/react-query";
import type { Revision, RevisionPage } from "@todou/shared";
import { WrapTextIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { useReadFailure } from "@/lib/use-read-failure.ts";

/**
 * Its own key, not the spec diff's `todou-spec-diff-wrap`: the two surfaces
 * were asked to remember separately, so turning wrapping off here leaves a
 * spec comparison alone and the other way round (T-425).
 */
const HISTORY_WRAP_STORAGE_KEY = "todou-edit-history-wrap";

const HISTORY_SKELETON_ROWS = ["h1", "h2"];

// An edit history holds prose — a comment or a description — so wrapping,
// not horizontal scrolling, is the posture it opens in until the reader says
// otherwise, as the spec diff decided for the same reason (T-143).
function readHistoryWrap(): boolean {
  try {
    return localStorage.getItem(HISTORY_WRAP_STORAGE_KEY) !== "off";
  } catch {
    // storage may be unavailable (private mode); fall through
    return true;
  }
}

function writeHistoryWrap(wrap: boolean) {
  try {
    localStorage.setItem(HISTORY_WRAP_STORAGE_KEY, wrap ? "on" : "off");
  } catch {
    // preference just won't persist
  }
}

/** Both sides of one edit as diff inputs; .md names give markdown highlighting. */
export function toDiffFiles(revision: Revision, filename: string) {
  return {
    oldFile: { name: filename, contents: revision.body_before },
    newFile: { name: filename, contents: revision.body_after },
  };
}

type RevisionHistoryProps = {
  label: string;
  editedAt: string;
  filename: string;
  queryKey: Array<string | number>;
  fetchRevisions: () => Promise<RevisionPage>;
};

/**
 * GitHub-style edit history: a clickable "(edited)" marker opening the
 * revision list, each entry opening a diff dialog. History is fetched only
 * when the popover opens, so it is always fresh without invalidation
 * wiring. An edited item with no revisions predates history tracking.
 */
export function RevisionHistory(props: RevisionHistoryProps) {
  return <KeyedRevisionHistory key={hashKey(props.queryKey)} {...props} />;
}

function KeyedRevisionHistory({
  label,
  editedAt,
  filename,
  queryKey,
  fetchRevisions,
}: RevisionHistoryProps) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Revision | null>(null);
  const history = useQuery({
    queryKey,
    queryFn: fetchRevisions,
    enabled: open,
    staleTime: 0,
  });
  const data = history.data;
  const hasContent = data !== undefined;
  const { replace, notice } = useReadFailure(
    [history.isError ? history.error : null],
    hasContent,
    queryKey,
  );

  return (
    <DelayedSkeletonProvider>
      {/* Not the page's wait: see the shell's provider (T-877). */}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          className="shrink-0 cursor-pointer text-ui-sm whitespace-nowrap text-muted-foreground hover:underline"
          title={formatTimestamp(editedAt)}
        >
          (edited)
        </PopoverTrigger>
        <PopoverContent className="max-h-80 w-96 overflow-y-auto">
          {replace ? (
            <div className="px-2 py-1.5">
              <LoadFailure
                message="Couldn't load history."
                detail={replace}
                onRetry={() => history.refetch()}
                retrying={history.isFetching}
                size="xs"
              />
            </div>
          ) : data === undefined ? (
            <>
              <p role="status" className="sr-only">
                Loading history…
              </p>
              {/* Rows as tall as the real ones, name and time where theirs
                  sit: 28px (measured 2026-11-30). */}
              <DelayedSkeleton>
                <List
                  variant="menu"
                  aria-hidden
                  data-testid="revision-history-skeleton"
                >
                  <ul>
                    {HISTORY_SKELETON_ROWS.map((row) => (
                      <li
                        key={row}
                        className="flex min-h-row items-center gap-2 px-1.5 py-1"
                      >
                        <Skeleton className="h-5 w-28" />
                        <Skeleton className="ms-auto h-4 w-20" />
                      </li>
                    ))}
                  </ul>
                </List>
              </DelayedSkeleton>
            </>
          ) : (
            <>
              {notice && (
                <div className="px-2 py-1.5">
                  <RefreshFailure
                    what="this edit history"
                    detail={notice}
                    onRetry={() => history.refetch()}
                    retrying={history.isFetching}
                    size="xs"
                  />
                </div>
              )}
              {data.items.length === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground italic">
                  This edit history predates tracking.
                </p>
              ) : (
                <List variant="menu">
                  <ul>
                    {data.items.map((revision) => (
                      <li key={revision.id}>
                        <ListItem asChild>
                          <button
                            type="button"
                            className="flex min-h-row w-full items-baseline gap-2 px-1.5 py-1 text-left touch:min-h-touch"
                            onClick={() => setSelected(revision)}
                          >
                            <UserChip
                              user={revision.actor}
                              nameClassName="font-medium text-foreground text-sm"
                              link={false}
                            />
                            {/* The row is already the button; a session's
                                badge drawn as its own copy button would be a
                                button inside a button (T-870). */}
                            <AgentContextBadge
                              context={revision.agent_context}
                              interactive={false}
                              className="shrink self-center"
                            />
                            <Timestamp
                              value={revision.created_at}
                              className="ml-auto shrink-0 text-ui-sm text-muted-foreground"
                            />
                          </button>
                        </ListItem>
                      </li>
                    ))}
                  </ul>
                </List>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>
      <Dialog
        open={selected !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setSelected(null);
        }}
      >
        <DialogContent className="sm:max-w-3xl" showCloseButton={false}>
          {/* Mounted only while a revision is selected, which is what makes
              the saved wrapping choice a per-opening read: the `(edited)`
              marker outside this dialog stays mounted for the life of the
              comment, so reading there would pin the choice to whatever it
              was when the page loaded. The key covers one case the list
              cannot currently produce — one revision replacing another with
              no close in between; `U4b` in the tests says so and will fail
              if that stops being true. */}
          {selected && (
            <RevisionDialog
              key={selected.id}
              revision={selected}
              filename={filename}
              label={label}
            />
          )}
        </DialogContent>
      </Dialog>
    </DelayedSkeletonProvider>
  );
}

function RevisionDialog({
  revision,
  filename,
  label,
}: {
  revision: Revision;
  filename: string;
  label: string;
}) {
  const [wrap, setWrap] = useState(readHistoryWrap);
  return (
    <>
      <DialogTitleBar className="gap-3">
        <DialogTitle className="min-w-0 flex-1">
          Edit history — {label}
        </DialogTitle>
        {/* The close button's height, so the title bar's row keeps one
            centre and one height (T-562). */}
        <Toggle
          pressed={wrap}
          aria-label="wrap long lines"
          title="Wrap long lines instead of scrolling horizontally"
          onPressedChange={(next) => {
            // State first: a storage write that throws must not cost the
            // reader the toggle they just asked for.
            setWrap(next);
            writeHistoryWrap(next);
          }}
          className="h-control-sm shrink-0"
        >
          <WrapTextIcon />
          wrap
        </Toggle>
        <DialogCloseButton />
      </DialogTitleBar>
      <RevisionDiff revision={revision} filename={filename} wrap={wrap} />
    </>
  );
}

function RevisionDiff({
  revision,
  filename,
  wrap,
}: {
  revision: Revision;
  filename: string;
  wrap: boolean;
}) {
  const { oldFile, newFile } = useMemo(
    () => toDiffFiles(revision, filename),
    [revision, filename],
  );
  const syntaxTheme = useSyntaxTheme();
  const options = useMemo(
    () => ({
      theme: syntaxTheme,
      themeType: PIERRE_THEME_TYPE,
      diffStyle: "unified" as const,
      // pierre's own wrapping, which keeps gutter and content on one subgrid
      // so a soft-wrapped line still carries exactly one line number. Host
      // CSS could not do this: the lines live in pierre's shadow root.
      // "scroll" is pierre's default, so turning wrapping off is the diff
      // this dialog rendered before T-425, option for option.
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      onPostRender: redrawOnRemount,
    }),
    [syntaxTheme, wrap],
  );
  return (
    <div className="max-h-[70vh] overflow-auto rounded-md">
      <LazyMultiFileDiff
        fallback={
          <>
            <p role="status" className="sr-only">
              Loading diff…
            </p>
            <ContentLoading />
          </>
        }
        oldFile={oldFile}
        newFile={newFile}
        options={options}
      />
    </div>
  );
}
