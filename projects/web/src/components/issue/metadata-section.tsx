import { Button } from "@orz/ui/components/button";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useQuery } from "@tanstack/react-query";
import { PencilIcon } from "lucide-react";
import { useRef, useState } from "react";
import { groupMetadata, issueMetadataQuery } from "@/api/metadata.ts";
import { useCan } from "@/api/queries.ts";
import { MetadataDialog } from "@/components/issue/metadata-dialog.tsx";
import { SidebarSection } from "@/components/issue/sidebar-section.tsx";

/**
 * The "Metadata" sidebar section (T-282): one line per namespace, and the
 * whole block opens the same full dialog.
 *
 * Every line leads to the one dialog rather than to a filtered view of its
 * own namespace — these lines are a summary, not navigation.
 *
 * An empty card keeps the section, heading and all, rather than hiding it, so
 * "this card has none" and "this feature does not exist" stay tellable apart.
 */
export function MetadataSection({
  slug,
  issueNumber,
  readOnly = false,
}: {
  slug: string;
  issueNumber: number;
  /** A trashed card: its metadata can be read and not written. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Two controls open the same dialog, so the one to hand focus back to is
  // whichever was clicked, not a ref bound to either of them.
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLElement>(null);
  const metadata = useQuery(issueMetadataQuery(slug, issueNumber));
  const canWrite = useCan(slug, "metadata.write") && !readOnly;
  const groups = groupMetadata(metadata.data?.entries ?? []);
  const loading = !metadata.isSuccess && !metadata.isError;
  const failed = metadata.isError && groups.length === 0;
  // A bare section on this surface means "this card has none", so it renders
  // only once the query has said so — while in flight the section waits, and
  // a failure says itself instead (T-365).
  const empty = metadata.isSuccess && groups.length === 0;
  // The same gate the summary block below carries, because this button is a
  // second door into the same dialog: an unsettled or failed read offers no
  // way in, since a write made past one would be blind (T-365, T-376).
  const canOpen = !loading && !failed && (canWrite || groups.length > 0);
  // Read-only and empty, the section has nothing to show and nothing to
  // offer: a bare heading in the trash says nothing.
  if (readOnly && empty) return null;

  return (
    <SidebarSection
      name="metadata"
      title="Metadata"
      testId="metadata-sidebar"
      focusRef={section}
      action={
        canOpen &&
        !readOnly && (
          <Button
            ref={heading}
            variant="ghost"
            size="icon-xs"
            aria-label="Edit metadata"
            onClick={(event) => {
              opener.current = event.currentTarget;
              setOpen(true);
            }}
          >
            <PencilIcon />
          </Button>
        )
      }
    >
      {loading ? (
        <DelayedSkeleton>
          <Skeleton className="h-4 w-16" data-testid="metadata-loading" />
        </DelayedSkeleton>
      ) : failed ? (
        // The exit for a state that will not heal itself: refetch this one
        // query, and both ways into the dialog come back on their own.
        <LoadFailure
          message="Couldn't load metadata."
          detail={metadata.error.message}
          onRetry={() => metadata.refetch()}
          retrying={metadata.isFetching}
          retryRef={retry}
        />
      ) : empty ? null : (
        <button
          type="button"
          data-testid="metadata-open"
          onClick={(event) => {
            opener.current = event.currentTarget;
            setOpen(true);
          }}
          className="w-full space-y-1 rounded-md px-1.5 py-1 text-left hover:bg-muted"
          title="Show every key"
        >
          {groups.map((group) => (
            <span key={group.namespace} className="flex items-baseline gap-1.5">
              <span className="truncate font-mono text-xs">
                {group.namespace}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {group.entries.length}
              </span>
              {/* Relative, because the column is 240px wide and a date and
                  time do not fit beside a name and a count. */}
              <Timestamp
                value={group.updatedAt}
                format="relative"
                className="ml-auto shrink-0 text-ui-xs text-muted-foreground"
              />
            </span>
          ))}
        </button>
      )}
      <MetadataDialog
        slug={slug}
        issueNumber={issueNumber}
        readOnly={readOnly}
        open={open}
        onOpenChange={setOpen}
        restoreFocusTo={() => {
          // The clicked node may have unmounted after deleting every entry.
          // Unlike opener, heading is managed by React and cleared on unmount.
          const clicked = opener.current;
          if (clicked?.isConnected === true) return clicked;
          if (heading.current !== null) return heading.current;
          // Both doors gone, which the next read failing does on its own.
          // Retry is then the whole of what this section still offers, and it
          // is the control that brings the doors back; the read-only card
          // whose last entry someone else deleted keeps neither and is left
          // with the section itself (T-430).
          const retryButton = retry.current;
          // A refetch already in flight renders Retry disabled, and focus()
          // on a disabled button does nothing at all — taking it would put the
          // focus back on body, the state this card exists to remove.
          if (retryButton !== null && !retryButton.disabled) return retryButton;
          return section.current;
        }}
      />
    </SidebarSection>
  );
}
