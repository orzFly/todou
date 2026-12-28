import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@orz/ui/components/dialog";
import { FieldDescription } from "@orz/ui/components/field";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminUser, AdminUserUpdateInput } from "@todou/shared";
import { useState } from "react";
import { toast } from "sonner";
import { adminUsersQuery, api } from "@/api/queries.ts";
import { AvatarEditor } from "@/components/shared/avatar-editor.tsx";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { LOGIN_PATTERN } from "@/lib/login-pattern.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/** Avatar, login and display name of anyone's account, as an agent's own
 *  page edits the agent's (T-909). */
export function AccountEditDialog({
  account,
  onRenamed,
}: {
  account: AdminUser;
  onRenamed: (login: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(account.login);
  const [displayName, setDisplayName] = useState(account.display_name);
  const queryClient = useQueryClient();

  // An account's identity is copied into issue, timeline and member
  // payloads everywhere: drop the whole cache instead of chasing keys.
  const applyUpdate = () => queryClient.invalidateQueries();

  const saved = useAnsweredSave(
    () => (open ? { login, displayName } : null),
    () => setOpen(false),
  );
  const refused = useRefusedSave({
    fields: ["login", "display_name"],
    about: { conflict: "login" },
    form: open ? account.id : null,
  });
  const save = useMutation({
    mutationFn: (sent: { login: string; displayName: string }) => {
      const patch: AdminUserUpdateInput = {};
      if (sent.login !== account.login) patch.login = sent.login;
      if (sent.displayName !== account.display_name) {
        patch.display_name = sent.displayName;
      }
      return api.updateAdminUser(account.id, patch);
    },
    onMutate: refused.sending,
    onSuccess: (updated, sent) => {
      // The page finds the account by its login, so the new one is in the list
      // before the address follows it.
      queryClient.setQueryData(adminUsersQuery.queryKey, (all) =>
        all?.map((each) => (each.id === updated.id ? updated : each)),
      );
      void applyUpdate();
      saved(sent);
      toast.success("Profile updated");
      if (updated.login !== account.login) onRenamed(updated.login);
    },
    onError: (error, _vars, sent) =>
      refused.refuse(sent, "Couldn't update the profile", error),
  });
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadAdminUserAvatar(account.id, file),
    onSuccess: () => {
      void applyUpdate();
      toast.success("Avatar updated");
    },
    onError: (error) => toastFailure("Couldn't upload the avatar", error),
  });
  const removeAvatar = useMutation({
    mutationFn: () => api.deleteAdminUserAvatar(account.id),
    onSuccess: () => {
      void applyUpdate();
      toast.success("Avatar removed");
    },
    onError: (error) => toastFailure("Couldn't remove the avatar", error),
  });

  const dirty = login !== account.login || displayName !== account.display_name;
  useDirtySource(() => open && dirty);

  function reset(next: boolean) {
    setOpen(next);
    if (next) {
      setLogin(account.login);
      setDisplayName(account.display_name);
    }
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Edit…
        </Button>
      </DialogTrigger>
      <DialogContent className="grid-cols-1 max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader className="min-w-0">
          <DialogTitle className="todou-account-dialog-title min-w-0 [overflow-wrap:anywhere]">
            Edit {account.login}
          </DialogTitle>
          <DialogDescription>
            The old login stops working at once, and someone else can take it.
            Scripts and CLI commands that spell it out need updating.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <AvatarEditor
            subject={{
              name: account.display_name,
              imageUrl: account.avatar_url,
            }}
            shape={account.kind === "machine" ? "hexagon" : "circle"}
            onUpload={(file) => upload.mutate(file)}
            onRemove={() => removeAvatar.mutateAsync()}
            removeTitle={`Remove ${account.login}'s avatar?`}
            pending={upload.isPending || removeAvatar.isPending}
          />
          <form
            className="min-w-0 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) save.mutate({ login, displayName });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="admin-user-edit-login">Login</Label>
              <Input
                id="admin-user-edit-login"
                {...VERBATIM_FIELD}
                {...refused.control("login", "admin-user-edit-login-rule")}
                value={login}
                onChange={(e) => {
                  setLogin(e.target.value);
                  refused.edited("login");
                }}
                pattern={LOGIN_PATTERN}
                maxLength={64}
                required
              />
              <FieldDescription id="admin-user-edit-login-rule">
                Lowercase letters, digits and dashes, not all digits.
              </FieldDescription>
              {refused.errorLine("login")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="admin-user-edit-display">Display name</Label>
              <Input
                id="admin-user-edit-display"
                {...refused.control("display_name")}
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  refused.edited("display_name");
                }}
                maxLength={200}
                required
              />
              {refused.errorLine("display_name")}
            </div>
            {refused.failures}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={!dirty || save.isPending}>
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
