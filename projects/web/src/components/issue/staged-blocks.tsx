import { Button } from "@orz/ui/components/button";
import { useQueryClient } from "@tanstack/react-query";
import { PlusIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { invalidateAfterBlock } from "@/api/issues.ts";
import { api } from "@/api/queries.ts";
import {
  type BlockDirection,
  blockSectionOf,
} from "@/components/issue/blocks-section.tsx";
import { RefPicker } from "@/components/issue/ref-picker.tsx";
import {
  FieldValue,
  SidebarSection,
} from "@/components/issue/sidebar-section.tsx";
import { IssueLink } from "@/components/shared/issue-link.tsx";

type Direction = BlockDirection;

export type StagedBlock = {
  key: number;
  direction: Direction;
  /** What the picker handed over, and what the server is sent verbatim. */
  ref: string;
  /**
   * Where that ref points, so the row can be drawn as the card it names
   * rather than as the string that was typed. Null for a hand-typed ref the
   * picker matched to no candidate — those rows show the ref as written, and
   * whether it resolves to anything is the server's answer at submit time.
   */
  target: { slug: string; number: number } | null;
};

let stagedKey = 0;

export type StagedBlocks = {
  staged: StagedBlock[];
  stage: (
    direction: Direction,
    ref: string,
    target: { slug: string; number: number } | null,
  ) => void;
  remove: (key: number) => void;
  clear: () => void;
  createAll: (slug: string, issueNumber: number) => Promise<void>;
};

/**
 * Block edges picked before the card that carries them exists (T-458), held
 * locally until `createAll` hangs them on the number the server hands back.
 *
 * Same shape as `useStagedFiles`, and for the same reason: a draft that is
 * abandoned must leave nothing behind, and a submit that fails halfway must
 * be resumable by pressing the button again. Edges drop out of the list as
 * they land, so the retry after a failure further down only sends what is
 * still here.
 */
export function useStagedBlocks(): StagedBlocks {
  const [staged, setStaged] = useState<StagedBlock[]>([]);
  const queryClient = useQueryClient();
  const stagedRef = useRef(staged);
  stagedRef.current = staged;

  function stage(
    direction: Direction,
    ref: string,
    target: { slug: string; number: number } | null,
  ) {
    setStaged((prev) => [
      ...prev,
      { key: stagedKey++, direction, ref, target },
    ]);
  }

  function remove(key: number) {
    setStaged((prev) => prev.filter((p) => p.key !== key));
  }

  function clear() {
    setStaged([]);
  }

  /**
   * Declare every staged edge on the created card. Throws on the first
   * failure, naming the ref that failed: the card itself is already written
   * by then, so the message has to say which edge is missing from it rather
   * than only that something went wrong.
   */
  async function createAll(slug: string, issueNumber: number): Promise<void> {
    let touchedServer = false;
    try {
      for (const item of stagedRef.current) {
        try {
          if (item.direction === "blocked_by") {
            await api.addIssueBlockedBy(slug, issueNumber, item.ref);
          } else {
            await api.addIssueBlocks(slug, issueNumber, item.ref);
          }
        } catch (error) {
          throw new Error(`${item.ref}: ${(error as Error).message}`);
        }
        touchedServer = true;
        setStaged((prev) => prev.filter((p) => p.key !== item.key));
      }
    } finally {
      if (touchedServer) invalidateAfterBlock(queryClient, slug, issueNumber);
    }
  }

  return { staged, stage, remove, clear, createAll };
}

/**
 * One direction's block of the new-issue sidebar, in the card page's own
 * place and shape. Not `BlockSection`: that one renders `BlockRef`s, whose
 * `edge_id`, `cleared_at`, `blocker_deleted` and `hidden` all describe an
 * edge the server has already stored, and none of the four can exist here.
 *
 * Drawn as `BlockSection` is (T-891): with a staged edge in it, or while
 * `startAdding` holds it up for the picker the ⋯ opened.
 */
export function StagedBlockSection({
  slug,
  blocks,
  direction,
  disabled,
  startAdding = false,
  onPickerClose,
}: {
  slug: string;
  blocks: StagedBlocks;
  direction: BlockDirection;
  disabled: boolean;
  startAdding?: boolean;
  onPickerClose?: (picked: boolean) => void;
}) {
  const picked = useRef(false);
  const rows = blocks.staged.filter((row) => row.direction === direction);
  if (rows.length === 0 && !startAdding) return null;
  const { name, title } = blockSectionOf(direction);
  return (
    <SidebarSection
      name={name}
      title={title}
      testId={`staged-blocks-${direction}`}
    >
      {rows.length > 0 && (
        <ul className="space-y-1">
          {rows.map((row) => (
            <li key={row.key} className="flex items-start gap-1">
              <span className="min-w-0 flex-1">
                {row.target === null ? (
                  <span className="font-mono">{row.ref}</span>
                ) : (
                  <IssueLink
                    slug={row.target.slug}
                    number={row.target.number}
                    pageSlug={slug}
                  />
                )}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove this ${title.toLowerCase()} entry`}
                className="shrink-0 text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
                disabled={disabled}
                onClick={() => blocks.remove(row.key)}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <RefPicker
        slug={slug}
        // Both directions at once, unlike the card page's per-section
        // exclusion: one card named in both lists is a two-card cycle, and
        // the server refuses it at submit time — by which point this card
        // exists and the reader is looking at a failure instead of a form.
        exclude={blocks.staged.flatMap((row) =>
          row.target === null ? [] : [row.target],
        )}
        pending={disabled}
        onPick={async (ref, target) => {
          blocks.stage(direction, ref, target);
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
            aria-label={`Add a ${title.toLowerCase()} entry`}
            className="text-muted-foreground"
          >
            <PlusIcon />
            Add
          </FieldValue>
        }
      />
    </SidebarSection>
  );
}
