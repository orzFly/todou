import { Button } from "@orz/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import type { BlockRef } from "@todou/shared";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { issueRefQuery } from "@/api/issue-refs.ts";
import { useAddBlockMutation, useRemoveBlockMutation } from "@/api/issues.ts";
import { RefPicker } from "@/components/issue/ref-picker.tsx";
import {
  FieldValue,
  SidebarSection,
} from "@/components/issue/sidebar-section.tsx";
import { StatusPill } from "@/components/issue/status-pill.tsx";
import { IssueLink } from "@/components/shared/issue-link.tsx";
import { TrashedBlocker } from "@/components/shared/trashed-blocker.tsx";
import { holds } from "@/lib/blocks.ts";

export type BlockDirection = "blocked_by" | "blocks";

/** The section name and title each direction has always had. */
export const blockSectionOf = (direction: BlockDirection) =>
  direction === "blocked_by"
    ? { name: "blocked-by", title: "Blocked by" }
    : { name: "blocks", title: "Blocks" };

/** The collapsed row's words for the edges that no longer hold. */
const clearedLine = (direction: BlockDirection, n: number) =>
  direction === "blocked_by"
    ? `${n} no longer blocking`
    : `${n} no longer blocked by this`;

/**
 * One direction's block of the sidebar (T-377): the edges still holding, a
 * row each, and the rest — cleared, or blocking a card that is closed
 * (T-886) — folded behind a single line that opens them in place (T-701).
 * No strikethrough, which made a card past its clear line a column of
 * crossed-out cards. Folded on every visit; the choice is not kept.
 *
 * The refs themselves say what the block is, so there is no sentence
 * explaining it. The one line that earns its place is the trash note on a
 * blocker — the reader cannot see from the ref that this edge will never
 * clear itself.
 *
 * Only drawn with an edge in it, or while `startAdding` (T-891): the sidebar's
 * ⋯ adds the first edge, and the block stands with its picker open until
 * that picker closes, which `onPickerClose` reports with whether a card was
 * taken in the meantime.
 */
export function BlockSection({
  slug,
  issueNumber,
  direction,
  refs,
  editable,
  startAdding = false,
  onPickerClose,
}: {
  slug: string;
  issueNumber: number;
  direction: BlockDirection;
  refs: BlockRef[];
  editable: boolean;
  startAdding?: boolean;
  onPickerClose?: (picked: boolean) => void;
}) {
  const add = useAddBlockMutation();
  const remove = useRemoveBlockMutation();
  const [showCleared, setShowCleared] = useState(false);
  // Set by a write that landed; read and cleared as the picker closes.
  const picked = useRef(false);
  if (refs.length === 0 && !startAdding) return null;

  const { name, title } = blockSectionOf(direction);

  const holding = refs.filter(holds);
  const released = refs.filter((ref) => !holds(ref));
  const row = (ref: BlockRef) => (
    <BlockRow
      key={ref.edge_id}
      slug={slug}
      blockRef={ref}
      direction={direction}
      remove={
        editable && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove this ${title.toLowerCase()} entry`}
            className="shrink-0 text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate({
                slug,
                issueNumber,
                direction,
                edgeId: ref.edge_id,
              })
            }
          >
            <XIcon />
          </Button>
        )
      }
    />
  );

  return (
    <SidebarSection name={name} title={title} testId={`blocks-${direction}`}>
      {holding.length > 0 && <ul className="space-y-2">{holding.map(row)}</ul>}
      {released.length > 0 && (
        <>
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={showCleared}
            onClick={() => setShowCleared((open) => !open)}
            className="-mx-2 font-normal text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
            data-testid={`blocks-${direction}-cleared`}
          >
            {showCleared ? <ChevronDownIcon /> : <ChevronRightIcon />}
            {clearedLine(direction, released.length)}
          </Button>
          {showCleared && <ul className="space-y-2">{released.map(row)}</ul>}
        </>
      )}
      {editable && (
        <RefPicker
          slug={slug}
          exclude={[
            { slug, number: issueNumber },
            ...refs.flatMap((ref) =>
              ref.project !== null && ref.number !== null
                ? [{ slug: ref.project, number: ref.number }]
                : [],
            ),
          ]}
          pending={add.isPending}
          onPick={async (ref) => {
            await add.mutateAsync({ slug, issueNumber, direction, ref });
            picked.current = true;
          }}
          defaultOpen={startAdding}
          onOpenChange={(open) => {
            if (open) {
              picked.current = false;
              return;
            }
            onPickerClose?.(picked.current);
            picked.current = false;
          }}
          trigger={
            <FieldValue
              // Not plain "Add": both sections carry one, and a list of the
              // page's controls does not say which section each sits in.
              aria-label={`Add a ${title.toLowerCase()} entry`}
              className="text-muted-foreground"
            >
              <PlusIcon />
              Add
            </FieldValue>
          }
        />
      )}
    </SidebarSection>
  );
}

/**
 * One edge, described by the card at its other end and nothing else: the
 * link to it, and under it the status it is in — a row says what that card
 * is, never whether the edge is cleared. The status comes from the
 * reference lookup `IssueLink` already made, so it costs no request.
 */
function BlockRow({
  slug,
  blockRef: ref,
  direction,
  remove,
}: {
  slug: string;
  blockRef: BlockRef;
  direction: BlockDirection;
  remove: ReactNode;
}) {
  const visible = !(ref.hidden || ref.project === null || ref.number === null);
  const resolved = useQuery({
    ...issueRefQuery(ref.project ?? "", ref.number ?? 0),
    enabled: visible,
  }).data;
  return (
    <li className="flex items-start gap-1">
      {/* The hanging indent is the leading status glyph's width (size-3.5 +
          mr-0.5), so a wrapped title continues under its own text rather
          than under the glyph. */}
      <span className="min-w-0 flex-1 space-y-0.5 pl-4 -indent-4">
        <span className="block">
          {!visible || ref.project === null || ref.number === null ? (
            <span className="text-muted-foreground italic">
              a card you cannot see
            </span>
          ) : direction === "blocked_by" && ref.blocker_deleted ? (
            <TrashedBlocker
              slug={ref.project}
              number={ref.number}
              spelling={ref.ref}
              pageSlug={slug}
            />
          ) : (
            <IssueLink slug={ref.project} number={ref.number} pageSlug={slug} />
          )}
          {direction === "blocked_by" && ref.blocker_deleted && holds(ref) && (
            <span className="text-ui-sm whitespace-nowrap text-muted-foreground">
              {" "}
              (in the trash)
            </span>
          )}
        </span>
        {resolved != null && (
          <span className="block indent-0 text-muted-foreground">
            <StatusPill status={resolved.status} />
          </span>
        )}
      </span>
      {remove}
    </li>
  );
}
