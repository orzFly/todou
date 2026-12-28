import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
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
import { EmptyState } from "@orz/ui/components/empty-state";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import type { Agent, AgentUpdateInput } from "@todou/shared";
import { ArrowLeftIcon, BotIcon, KeyRoundIcon, PowerIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { agentsQuery, api, myTokensQuery } from "@/api/queries.ts";
import {
  IssueTokenForm,
  type IssueTokenInput,
} from "@/components/settings/issue-token-form.tsx";
import {
  type CreatedToken,
  TokenCreatedDialog,
} from "@/components/settings/token-created-dialog.tsx";
import { AgentProjectsSection } from "@/components/shared/agent-projects.tsx";
import { AvatarEditor } from "@/components/shared/avatar-editor.tsx";
import {
  TokenTable,
  TokenTableSkeleton,
} from "@/components/shared/token-table.tsx";
import { UserAvatar } from "@/components/shared/user-chip.tsx";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { NOT_CURRENT } from "@/lib/nav-current.ts";
import { useAccountAt } from "@/lib/use-account-at.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/**
 * One agent's own page (T-704): its projects, its tokens and switching it
 * off, all on one screen instead of behind three dialogs per list row.
 */
export function AgentSettingsPage() {
  const { login } = useParams({ from: "/authed/settings/agents/$login" });
  return <AgentSettings login={login} />;
}

/** The page below its route, so the tests can mount it without one. */
export function AgentSettings({ login }: { login: string }) {
  const agents = useSuspenseQuery(agentsQuery);
  const navigate = useNavigate();
  const agent = useAccountAt(agents.data, login);

  if (agent === undefined) {
    return (
      <div>
        <BackToAgents deactivated={false} />
        <EmptyState
          icon={BotIcon}
          title={`You have no agent called @${login}`}
        />
      </div>
    );
  }

  const disabled = agent.disabled_at !== null;
  return (
    <div className="space-y-8">
      <div>
        <BackToAgents deactivated={disabled} />
        <div className="todou-account-header flex min-w-0 flex-wrap items-center">
          <div className="todou-account-header-who flex min-w-0 flex-1 items-center">
            <UserAvatar
              user={agent}
              badge
              className="size-10 shrink-0"
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <div className="todou-account-header-line flex min-w-0 flex-wrap items-center">
                <h1 className="todou-account-header-name truncate">
                  <Link
                    to="/users/$ref"
                    params={{ ref: agent.login }}
                    className="todou-plain-link"
                  >
                    {agent.display_name}
                  </Link>
                </h1>
                {disabled && (
                  <Badge variant="secondary" className="shrink-0">
                    Deactivated
                  </Badge>
                )}
              </div>
              <div className="todou-account-header-login truncate">
                @{agent.login}
              </div>
            </div>
          </div>
          <div className="todou-account-header-actions flex shrink-0 items-center">
            {disabled ? (
              <EnableAgentButton agent={agent} />
            ) : (
              <DisableAgentButton agent={agent} />
            )}
            <EditAgentDialog
              agent={agent}
              // The URL is the login, so a rename has to carry the page along
              // or the next render finds no agent here.
              onRenamed={(next) =>
                navigate({
                  to: "/settings/agents/$login",
                  params: { login: next },
                  replace: true,
                  // The same page under its new address, unsaved words and all.
                  ignoreBlocker: true,
                })
              }
            />
          </div>
        </div>
      </div>

      <AgentProjectsSection agent={agent} />

      {!disabled && <AgentTokensSection key={agent.id} agent={agent} />}
    </div>
  );
}

function BackToAgents({ deactivated }: { deactivated: boolean }) {
  return (
    // Where the title of the page it leads to stands.
    <div className="todou-page-head flex items-center">
      <Button variant="ghost" size="sm" asChild>
        <Link
          to="/settings/agents"
          search={deactivated ? { state: "deactivated" } : {}}
          activeOptions={NOT_CURRENT}
        >
          <ArrowLeftIcon aria-hidden />
          Agents
        </Link>
      </Button>
    </div>
  );
}

function DisableAgentButton({ agent }: { agent: Agent }) {
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const disable = useMutation({
    mutationFn: () => api.disableAgent(agent.id),
    onSuccess: () => {
      setConfirming(false);
      queryClient.invalidateQueries({ queryKey: ["agents"] });
      toast.success(`${agent.login} deactivated; its tokens were revoked.`);
    },
    onError: (error) => {
      setConfirming(false);
      toastFailure(`Couldn't deactivate ${agent.login}`, error);
    },
  });
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        intent="danger"
        onClick={() => setConfirming(true)}
      >
        Deactivate…
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Deactivate ${agent.login}?`}
        description="Deactivating revokes every token at once. Reactivating does not bring them back."
        confirmLabel="Deactivate"
        destructive
        pending={disable.isPending}
        onConfirm={() => disable.mutate()}
      />
    </>
  );
}

function EnableAgentButton({ agent }: { agent: Agent }) {
  const queryClient = useQueryClient();
  const enable = useMutation({
    mutationFn: () => api.enableAgent(agent.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["agents"] });
      toast.success(
        `${agent.login} reactivated. Old tokens stay revoked — generate a new one.`,
      );
    },
    onError: (error) =>
      toastFailure(`Couldn't reactivate ${agent.login}`, error),
  });
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={enable.isPending}
      onClick={() => enable.mutate()}
    >
      <PowerIcon /> Reactivate
    </Button>
  );
}

function EditAgentDialog({
  agent,
  onRenamed,
}: {
  agent: Agent;
  onRenamed: (login: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(agent.login);
  const [displayName, setDisplayName] = useState(agent.display_name);
  const queryClient = useQueryClient();

  // The agent's identity is denormalized into issue/timeline payloads
  // everywhere — drop the whole cache instead of chasing keys.
  const applyUpdate = () => queryClient.invalidateQueries();

  const saved = useAnsweredSave(
    () => (open ? { login, displayName } : null),
    () => setOpen(false),
  );
  const refused = useRefusedSave({
    fields: ["login", "display_name"],
    about: { conflict: "login" },
    form: open ? agent.id : null,
  });
  const save = useMutation({
    mutationFn: (sent: { login: string; displayName: string }) => {
      const patch: AgentUpdateInput = {};
      if (sent.login !== agent.login) patch.login = sent.login;
      if (sent.displayName !== agent.display_name) {
        patch.display_name = sent.displayName;
      }
      return api.updateAgent(agent.id, patch);
    },
    onMutate: refused.sending,
    onSuccess: (updated, sent) => {
      // The page finds the agent by its login, so the new one is in the list
      // before the address follows it.
      queryClient.setQueryData(agentsQuery.queryKey, (all) =>
        all?.map((each) => (each.id === updated.id ? updated : each)),
      );
      void applyUpdate();
      saved(sent);
      toast.success("Agent profile updated.");
      if (updated.login !== agent.login) onRenamed(updated.login);
    },
    onError: (error, _vars, sent) =>
      refused.refuse(sent, "Couldn't update the agent profile", error),
  });
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadAgentAvatar(agent.id, file),
    onSuccess: () => {
      applyUpdate();
      toast.success("Avatar updated.");
    },
    onError: (error) => toastFailure("Couldn't upload the avatar", error),
  });
  const removeAvatar = useMutation({
    mutationFn: () => api.deleteAgentAvatar(agent.id),
    onSuccess: () => {
      applyUpdate();
      toast.success("Avatar removed.");
    },
    onError: (error) => toastFailure("Couldn't remove the avatar", error),
  });

  const dirty = login !== agent.login || displayName !== agent.display_name;
  useDirtySource(() => open && dirty);

  function reset(next: boolean) {
    setOpen(next);
    if (next) {
      setLogin(agent.login);
      setDisplayName(agent.display_name);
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
            Edit {agent.login}
          </DialogTitle>
          <DialogDescription>
            Its old login stops working at once. CLI profiles that act as it,
            and scripts that name it, need updating.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <AvatarEditor
            subject={{
              name: agent.display_name,
              imageUrl: agent.avatar_url,
            }}
            shape="hexagon"
            onUpload={(file) => upload.mutate(file)}
            onRemove={() => removeAvatar.mutateAsync()}
            removeTitle={`Remove ${agent.login}'s avatar?`}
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
              <Label htmlFor="agent-edit-login">Login</Label>
              <Input
                id="agent-edit-login"
                {...VERBATIM_FIELD}
                {...refused.control("login")}
                value={login}
                onChange={(e) => {
                  setLogin(e.target.value);
                  refused.edited("login");
                }}
                pattern="[a-z0-9][a-z0-9-]*"
                maxLength={64}
                required
              />
              {refused.errorLine("login")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="agent-edit-display">Display name</Label>
              <Input
                id="agent-edit-display"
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

/**
 * Keyed by the agent's id at the call site: an issued token's plaintext and
 * a latched refresh failure belong to one agent and must not survive a move
 * to another one's page.
 */
export function AgentTokensSection({ agent }: { agent: Agent }) {
  // The plaintext exists only on this page — leaving it forgets it.
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const queryClient = useQueryClient();
  const tokenQueryKey = ["agent-tokens", agent.id] as const;

  const tokens = useQuery({
    queryKey: tokenQueryKey,
    queryFn: () => api.listAgentTokens(agent.id),
  });
  const { replace, notice } = useReadFailure(
    [tokens.isError ? tokens.error : null],
    tokens.data !== undefined,
    tokenQueryKey,
  );
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: tokenQueryKey });
    // Personal tokens lists this agent's tokens as well (T-560).
    queryClient.invalidateQueries({ queryKey: myTokensQuery.queryKey });
  };

  const issue = useMutation({
    mutationFn: (input: IssueTokenInput) =>
      api.issueAgentToken(agent.id, {
        name: input.name,
        expires_at: input.expires_at,
      }),
    onSuccess: (token) => {
      setCreated({ token, holder: agent.login });
      invalidate();
    },
  });
  const revoke = useMutation({
    mutationFn: (token: { id: number; name: string }) =>
      api.revokeAgentToken(agent.id, token.id),
    onSuccess: (_data, token) => {
      invalidate();
      toast(`Token ${token.name} revoked`);
    },
    onError: (error, token) =>
      toastFailure(`Couldn't revoke the token ${token.name}`, error),
  });

  return (
    <section aria-label={`Tokens for ${agent.login}`} className="space-y-8">
      <div className="todou-settings-group todou-settings-group--area-account">
        <GroupHeading asChild>
          <h2>Tokens</h2>
        </GroupHeading>
        {replace !== null ? (
          <LoadFailure
            orientation="horizontal"
            icon={KeyRoundIcon}
            message="Couldn't load the tokens"
            detail={replace}
            onRetry={() => tokens.refetch()}
            retrying={tokens.isFetching}
          />
        ) : tokens.data === undefined ? (
          <TokenTableSkeleton />
        ) : (
          <>
            {notice !== null && (
              <RefreshFailure
                what={`tokens for ${agent.login}`}
                detail={notice}
                onRetry={() => tokens.refetch()}
                retrying={tokens.isFetching}
              />
            )}
            <TokenTable
              tokens={tokens.data}
              onRevoke={(token) => revoke.mutateAsync(token)}
            />
          </>
        )}
      </div>

      <section
        className="todou-settings-group todou-settings-group--area-account"
        aria-labelledby="new-token-heading"
      >
        <GroupHeading asChild>
          <h2 id="new-token-heading">New token</h2>
        </GroupHeading>
        <IssueTokenForm
          pending={issue.isPending}
          onIssue={(input) => issue.mutateAsync(input)}
        />
      </section>
      <TokenCreatedDialog created={created} onDone={() => setCreated(null)} />
    </section>
  );
}
