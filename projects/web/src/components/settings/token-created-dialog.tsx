import { Button } from "@orz/ui/components/button";
import { CopyButton } from "@orz/ui/components/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { Frame } from "@orz/ui/components/frame";
import type { TokenCreated } from "@todou/shared";

export type CreatedToken = {
  token: TokenCreated;
  /** The agent it was issued for; null for one of my own. */
  holder: string | null;
};

/**
 * The one place a token's plaintext is ever shown. Only Done closes it: an
 * Esc or a stray click outside would throw away a secret that cannot be
 * shown again. The caller drops `created` on `onDone`, so the plaintext
 * leaves the page with the dialog.
 */
export function TokenCreatedDialog({
  created,
  onDone,
}: {
  created: CreatedToken | null;
  onDone: () => void;
}) {
  return (
    <Dialog
      open={created !== null}
      onOpenChange={(open) => {
        if (!open) onDone();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        {created && (
          <>
            <DialogHeader>
              <DialogTitle>
                {created.holder
                  ? `Token generated for @${created.holder}`
                  : "Token generated"}
              </DialogTitle>
            </DialogHeader>
            <div className="todou-token-created-dialog-body min-w-0">
              <Frame
                inset
                className="todou-token-created-dialog-token break-all"
                data-testid="token-plaintext"
              >
                {created.token.token}
              </Frame>
              <CopyButton
                text={created.token.token}
                size="sm"
                variant="outline"
              >
                Copy token
              </CopyButton>
              <DialogDescription>
                Store it somewhere safe — only the prefix “
                {created.token.prefix}…” will be shown from now on.
              </DialogDescription>
            </div>
            <DialogFooter>
              <Button onClick={onDone}>Done</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
