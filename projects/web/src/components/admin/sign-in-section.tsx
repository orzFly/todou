import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@orz/ui/components/dialog";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { List, ListItem } from "@orz/ui/components/list";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminUser, AuthProvider, Identity } from "@todou/shared";
import { Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { adminUsersQuery, api, authModeQuery } from "@/api/queries.ts";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { configuredProviders } from "@/lib/providers.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/** The single-mode sentinel an account migrated out of single keeps; not
 *  a sign-in anybody manages here. */
const SINGLE = "single";

/**
 * The person's sign-ins, one row per configured provider, then any left
 * under a provider the deployment no longer configures (T-909). Absent in
 * single mode, where nobody signs in through a provider.
 */
export function SignInSection({
  account,
  self,
}: {
  account: AdminUser;
  self: boolean;
}) {
  const authMode = useQuery(authModeQuery).data;
  const queryClient = useQueryClient();
  const providers = configuredProviders(authMode);
  const configured = new Set(providers.map((provider) => provider.id));
  const labelOf = (id: string) =>
    providers.find((provider) => provider.id === id)?.label ?? id;
  const held = new Map(
    account.identities.map((identity) => [identity.provider, identity]),
  );
  const leftover = account.identities.filter(
    (identity) =>
      !configured.has(identity.provider) && identity.provider !== SINGLE,
  );
  // The server refuses to take your own last way in, so the button that
  // would ask it is greyed rather than left to fail.
  const lastOwn =
    self &&
    account.identities.filter((identity) => configured.has(identity.provider))
      .length <= 1;

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: adminUsersQuery.queryKey });
  const rebind = useMutation({
    mutationFn: (identity: Identity) =>
      api.bindAdminUserIdentity(
        account.id,
        identity.provider,
        identity.subject,
      ),
    onSuccess: (_saved, identity) => {
      void invalidate();
      toast.success(`Added the ${labelOf(identity.provider)} sign-in`);
    },
    onError: (error) => toastFailure("Couldn't add the sign-in", error),
  });
  const remove = useMutation({
    mutationFn: (identity: Identity) =>
      api.unbindAdminUserIdentity(account.id, identity.provider),
    onSuccess: (_saved, identity) => {
      void invalidate();
      // Put back by binding the same subject again, which the server only
      // takes under a configured provider.
      toast(
        `Removed the ${labelOf(identity.provider)} sign-in`,
        configured.has(identity.provider)
          ? {
              action: {
                label: "Undo",
                onClick: () => rebind.mutate(identity),
              },
            }
          : undefined,
      );
    },
    onError: (error, identity) =>
      toastFailure(
        `Couldn't remove the ${labelOf(identity.provider)} sign-in`,
        error,
      ),
  });

  if (providers.length === 0) return null;

  const removeButton = (identity: Identity, disabled: boolean) => (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`Remove the ${labelOf(identity.provider)} sign-in`}
      disabled={disabled || remove.isPending}
      onClick={() => remove.mutate(identity)}
    >
      <Trash2Icon />
    </Button>
  );

  return (
    <section
      aria-labelledby="admin-user-sign-in"
      className="todou-settings-group todou-settings-group--area-account"
    >
      <GroupHeading asChild>
        <h2 id="admin-user-sign-in">Sign-in</h2>
      </GroupHeading>
      <List variant="collection" framed>
        <ul>
          {providers.map((provider) => {
            const identity = held.get(provider.id);
            return (
              <SignInRow
                key={provider.id}
                label={provider.label}
                identity={identity}
                action={
                  identity === undefined ? (
                    <AddSignInDialog account={account} provider={provider} />
                  ) : (
                    removeButton(identity, lastOwn)
                  )
                }
              />
            );
          })}
          {leftover.map((identity) => (
            <SignInRow
              key={identity.provider}
              label={identity.provider}
              identity={identity}
              action={removeButton(identity, false)}
            />
          ))}
        </ul>
      </List>
    </section>
  );
}

function SignInRow({
  label,
  identity,
  action,
}: {
  label: string;
  identity: Identity | undefined;
  action: ReactNode;
}) {
  return (
    <ListItem asChild>
      <li className="todou-account-row todou-account-row--list-identity flex items-center">
        <span className="todou-account-row-name w-28 shrink-0 truncate">
          {label}
        </span>
        <span className="todou-account-row-body flex min-w-0 flex-1 flex-wrap items-baseline">
          {identity !== undefined && (
            <>
              <code className="todou-account-row-subject min-w-0 break-all">
                {identity.subject}
              </code>
              {identity.upstream_name !== null && (
                <span className="todou-account-row-note min-w-0 truncate">
                  {identity.upstream_name}
                </span>
              )}
            </>
          )}
        </span>
        <span className="flex shrink-0 items-center">{action}</span>
      </li>
    </ListItem>
  );
}

function AddSignInDialog({
  account,
  provider,
}: {
  account: AdminUser;
  provider: AuthProvider;
}) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const queryClient = useQueryClient();
  const refused = useRefusedSave({
    fields: ["subject"],
    about: { identity_taken: "subject" },
    form: open ? provider.id : null,
  });
  const bind = useMutation({
    mutationFn: () =>
      api.bindAdminUserIdentity(account.id, provider.id, subject),
    onMutate: refused.sending,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: adminUsersQuery.queryKey,
      });
      setOpen(false);
      toast.success(`Added the ${provider.label} sign-in`);
    },
    onError: (error, _vars, sent) =>
      refused.refuse(sent, "Couldn't add the sign-in", error),
  });

  function reset(next: boolean) {
    setOpen(next);
    if (next) setSubject("");
  }

  const inputId = `admin-user-add-${provider.id}-subject`;

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Add…
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader className="min-w-0">
          <DialogTitle className="todou-account-dialog-title min-w-0 [overflow-wrap:anywhere]">
            Add a {provider.label} sign-in
          </DialogTitle>
        </DialogHeader>
        <form
          className="min-w-0 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (subject !== "" && !bind.isPending) bind.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={inputId}>Subject</Label>
            <Input
              id={inputId}
              {...VERBATIM_FIELD}
              {...refused.control("subject")}
              // Once added, the row has no Add left for a second subject.
              readOnly={bind.isPending}
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                refused.edited("subject");
              }}
              maxLength={255}
              required
              className="todou-code"
            />
            {refused.errorLine("subject")}
          </div>
          {refused.failures}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={subject === "" || bind.isPending}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
