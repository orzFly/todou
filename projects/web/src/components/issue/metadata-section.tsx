import { Button } from "@orz/ui/components/button";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useQuery } from "@tanstack/react-query";
import { PencilIcon } from "lucide-react";
import { useRef, useState } from "react";
import { groupMetadata, issueMetadataQuery } from "@/api/metadata.ts";
import { useCan } from "@/api/queries.ts";
import { MetadataDialog } from "@/components/issue/metadata-dialog.tsx";
import { SidebarSection } from "@/components/issue/sidebar-section.tsx";

export type MetadataPresence = {
  /**
   * `failed` is a failed read with nothing read before it; a failure after a
   * good read keeps what that read found.
   */
  state: "loading" | "failed" | "empty" | "present";
  /** The capability alone: a trashed card is the caller's to rule out. */
  canWrite: boolean;
};

/**
 * Whether the card's metadata has anything to show (T-891). The sidebar asks
 * it whether to draw the block and offer "+ Metadata", the block asks it what
 * to draw, and both reading one answer keeps them from disagreeing.
 */
export function useMetadataPresence(
  slug: string,
  issueNumber: number,
): MetadataPresence {
  const metadata = useQuery(issueMetadataQuery(slug, issueNumber));
  const canWrite = useCan(slug, "metadata.write");
  const groups = groupMetadata(metadata.data?.entries ?? []);
  const state =
    groups.length > 0
      ? "present"
      : metadata.isError
        ? "failed"
        : metadata.isSuccess
          ? "empty"
          : "loading";
  return { state, canWrite };
}

/**
 * The "Metadata" block of the sidebar (T-282): one line per namespace, and
 * the whole block opens the same full dialog.
 *
 * Every line leads to the one dialog rather than to a filtered view of its
 * own namespace — these lines are a summary, not navigation.
 *
 * Drawn only with something to show (T-891): entries, or the failure that
 * kept them from being read. A card with none has no block, and the sidebar's
 * ⋯ offers to add some instead. The dialog stays mounted either way, so the
 * ⋯ can open it on an empty card and deleting the last entry does not take
 * it away from under the reader.
 *
 * `open` and `onOpenChange` hand the dialog to the sidebar; left out, the
 * block keeps it to itself. `opener` is what opened it from outside the
 * block, and `fallbackFocus` where focus goes once nothing in the block is
 * left to take it.
 */
export function MetadataSection({
  slug,
  issueNumber,
  readOnly = false,
  open: openProp,
  onOpenChange,
  opener,
  fallbackFocus,
}: {
  slug: string;
  issueNumber: number;
  /** A trashed card: its metadata can be read and not written. */
  readOnly?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  opener?: HTMLElement | null;
  fallbackFocus?: () => HTMLElement | null;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  // Two controls in the block open the same dialog, so the one to hand focus
  // back to is whichever was clicked, not a ref bound to either of them.
  const clicked = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const metadata = useQuery(issueMetadataQuery(slug, issueNumber));
  const { state } = useMetadataPresence(slug, issueNumber);
  const groups = groupMetadata(metadata.data?.entries ?? []);

  const dialog = (
    <MetadataDialog
      slug={slug}
      issueNumber={issueNumber}
      readOnly={readOnly}
      open={open}
      onOpenChange={setOpen}
      restoreFocusTo={() => {
        const from = clicked.current ?? opener ?? null;
        clicked.current = null;
        // The clicked node may have unmounted after deleting every entry.
        // Unlike it, heading is managed by React and cleared on unmount.
        if (from?.isConnected === true) return from;
        if (heading.current?.isConnected === true) return heading.current;
        // Both doors gone, which the next read failing does on its own.
        // Retry is then the whole of what this block still offers, and it
        // is the control that brings the doors back (T-430).
        const retryButton = retry.current;
        // A refetch already in flight renders Retry disabled, and focus()
        // on a disabled button does nothing at all — taking it would put the
        // focus back on body, the state T-430 exists to remove.
        if (retryButton?.isConnected === true && !retryButton.disabled) {
          return retryButton;
        }
        // The block itself is gone: the card has no entries left, or someone
        // else took the last of a reader's.
        return fallbackFocus?.() ?? null;
      }}
    />
  );

  return (
    <>
      {(state === "present" || state === "failed") && (
        <SidebarSection
          name="metadata"
          title="Metadata"
          testId="metadata-sidebar"
          action={
            // A second door into the same dialog, under the same rule as the
            // summary: a failed read offers no way in, since a write made
            // past one would be blind (T-365, T-376).
            state === "present" &&
            !readOnly && (
              <Button
                ref={heading}
                variant="ghost"
                size="icon-xs"
                aria-label="Edit metadata"
                onClick={(event) => {
                  clicked.current = event.currentTarget;
                  setOpen(true);
                }}
              >
                <PencilIcon />
              </Button>
            )
          }
        >
          {state === "failed" ? (
            // The exit for a state that will not heal itself: refetch this
            // one query, and both ways into the dialog come back on their own.
            <LoadFailure
              message="Couldn't load metadata."
              detail={metadata.error?.message}
              onRetry={() => metadata.refetch()}
              retrying={metadata.isFetching}
              retryRef={retry}
            />
          ) : (
            <button
              type="button"
              data-testid="metadata-open"
              onClick={(event) => {
                clicked.current = event.currentTarget;
                setOpen(true);
              }}
              className="todou-sidebar-file todou-sidebar-file--kind-metadata w-full text-left"
              title="Show every key"
            >
              {groups.map((group) => (
                <span
                  key={group.namespace}
                  className="todou-sidebar-file-line flex items-baseline"
                >
                  <span className="todou-sidebar-file-name truncate">
                    {group.namespace}
                  </span>
                  <span className="todou-sidebar-file-count shrink-0">
                    {group.entries.length}
                  </span>
                  {/* Relative, because the column is 240px wide and a date
                      and time do not fit beside a name and a count. */}
                  <Timestamp
                    value={group.updatedAt}
                    format="relative"
                    className="todou-sidebar-file-time ml-auto shrink-0"
                  />
                </span>
              ))}
            </button>
          )}
        </SidebarSection>
      )}
      {/* Beside the block, never in it: the block going away with the last
          entry must not take the open dialog with it. */}
      {dialog}
    </>
  );
}
