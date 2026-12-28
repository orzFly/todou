import { Button } from "@orz/ui/components/button";
import { stagedKeysIn } from "@orz/ui-codemirror/extensions/staged-tokens";
import type { CommentKind } from "@todou/shared";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { useMemo } from "react";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import { type CommandSet, parseDraft } from "@/lib/slash-commands.ts";
import type { UnsentComment } from "@/lib/unsent-comments.ts";

/** As much of a comment as two lines can show, however wide they are. */
const SHOWN = 400;

/**
 * What goes out if `text` is sent as it stands. Null where only the box can
 * send it: with files still to go up, or with commands to run.
 */
function asItStands(
  text: string,
  commands: CommandSet | null,
): { body: string; kind: CommentKind } | null {
  if (commands === null || stagedKeysIn(text, () => true).length > 0)
    return null;
  const read = parseDraft(text, commands);
  if (read.commands.length > 0 || read.invalid.length > 0) return null;
  return read.action === null
    ? { body: read.body, kind: "comment" }
    : { body: read.action, kind: "action" };
}

/**
 * A comment that did not get to the card, over a box with something else in it
 * (T-1231, T-1238).
 */
export function UnsentRow({
  entry,
  commands,
  onSend,
  onEdit,
  onDiscard,
}: {
  entry: UnsentComment;
  commands: CommandSet | null;
  onSend: (body: string, kind: CommentKind) => void;
  onEdit: () => void;
  onDiscard: () => void;
}) {
  const { text, refused } = entry;
  const whole = useMemo(() => asItStands(text, commands), [text, commands]);
  return (
    <div className="todou-composer-notice todou-composer-notice--kind-failed">
      <div className="todou-composer-unsent-head flex items-center justify-between">
        {refused !== undefined && (
          <ActionFailure
            className="min-w-0 wrap-anywhere"
            message={`${refused.message}.`}
            detail={refused.detail}
          />
        )}
        <div className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Edit unsent comment"
            title="Edit unsent comment"
            onClick={onEdit}
          >
            <PencilIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Discard unsent comment"
            title="Discard unsent comment"
            onClick={onDiscard}
          >
            <Trash2Icon />
          </Button>
          {whole !== null && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onSend(whole.body, whole.kind)}
            >
              Retry
            </Button>
          )}
        </div>
      </div>
      <p className="line-clamp-2 wrap-anywhere">{text.slice(0, SHOWN)}</p>
    </div>
  );
}
