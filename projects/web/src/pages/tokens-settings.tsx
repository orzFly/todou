import { Frame } from "@orz/ui/components/frame";
import { GroupHeading } from "@orz/ui/components/group-heading";
import {
  SegmentedControl,
  SegmentedControlCount,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { TokenListItem, TokenScope } from "@todou/shared";
import { useState } from "react";
import { toast } from "sonner";
import { agentsQuery, api, meQuery, myTokensQuery } from "@/api/queries.ts";
import {
  IssueTokenForm,
  type IssueTokenInput,
} from "@/components/settings/issue-token-form.tsx";
import {
  type CreatedToken,
  TokenCreatedDialog,
} from "@/components/settings/token-created-dialog.tsx";
import { TokenTable } from "@/components/shared/token-table.tsx";
import { toastFailure } from "@/lib/failure-toast.ts";

type HolderFilter = "user" | "agents" | "all";

const SEGMENTS: [HolderFilter, string][] = [
  ["user", "User"],
  ["agents", "Agents"],
  ["all", "All"],
];

/**
 * Personal access tokens for the signed-in user, and for the agents they own
 * (T-560). Revoking and issuing for an agent go through the agent token
 * endpoints, so the owner check stays where it already is.
 */
export function TokensSettingsPage() {
  const me = useSuspenseQuery(meQuery).data;
  const tokens = useSuspenseQuery(myTokensQuery).data;
  const agents = useSuspenseQuery(agentsQuery).data.filter(
    (agent) => agent.disabled_at === null,
  );
  // `strict: false` for the same shim-route reason as the Agents page.
  const { holder } = useSearch({ strict: false }) as { holder?: unknown };
  const navigate = useNavigate();

  const byFilter: Record<HolderFilter, TokenListItem[]> = {
    user: tokens.filter((token) => token.holder.id === me.id),
    agents: tokens.filter((token) => token.holder.id !== me.id),
    all: tokens,
  };
  // Without agents the segments could only ever say "Agents 0".
  const hasAgents = agents.length > 0 || byFilter.agents.length > 0;
  const filter: HolderFilter =
    hasAgents && (holder === "agents" || holder === "all") ? holder : "user";

  const [created, setCreated] = useState<CreatedToken | null>(null);
  const queryClient = useQueryClient();
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: myTokensQuery.queryKey });
    // Each agent's page lists its tokens under this prefix.
    queryClient.invalidateQueries({ queryKey: ["agent-tokens"] });
  };

  const issue = useMutation({
    mutationFn: async ({ agent, ...input }: IssueTokenInput) => ({
      token: agent
        ? await api.issueAgentToken(agent.id, {
            name: input.name,
            expires_at: input.expires_at,
          })
        : await api.createMyToken(input),
      holder: agent ? agent.login : null,
    }),
    onSuccess: (result) => {
      setCreated(result);
      invalidate();
    },
    onError: (error) => toastFailure("Couldn't create the token", error),
  });
  const revoke = useMutation({
    mutationFn: (token: TokenListItem) =>
      token.holder.id === me.id
        ? api.revokeMyToken(token.id)
        : api.revokeAgentToken(token.holder.id, token.id),
    onSuccess: (_data, token) => {
      invalidate();
      toast(`Token ${token.name} revoked`);
    },
    onError: (error, token) =>
      toastFailure(`Couldn't revoke the token ${token.name}`, error),
  });
  const rescope = useMutation({
    mutationFn: ({
      token,
      scopes,
    }: {
      token: TokenListItem;
      scopes: TokenScope[];
    }) => api.updateMyToken(token.id, { scopes }),
    onSuccess: (_data, { token }) => {
      queryClient.invalidateQueries({ queryKey: myTokensQuery.queryKey });
      toast(`Changed the scopes of ${token.name}`);
    },
    onError: (error, { token }) =>
      toastFailure(`Couldn't change the scopes of ${token.name}`, error),
  });

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <h1 className="todou-page-title">Personal access tokens</h1>

        {hasAgents && (
          <SegmentedControl
            aria-label="Token holder"
            value={filter}
            onValueChange={(next) =>
              navigate({
                to: ".",
                search:
                  next === "agents" || next === "all" ? { holder: next } : {},
                // Flipping a segment is a view of this page, not a place to
                // go back to.
                replace: true,
              })
            }
            className="w-fit"
          >
            {SEGMENTS.map(([value, label]) => (
              <SegmentedControlItem key={value} value={value}>
                {label}
                <SegmentedControlCount>
                  {(byFilter[value] ?? []).length}
                </SegmentedControlCount>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        )}

        <Frame>
          <TokenTable
            tokens={byFilter[filter] ?? byFilter.user}
            showHolder={filter !== "user"}
            showScopes
            onRevoke={(token) => revoke.mutateAsync(token)}
            onEditScopes={(token, scopes) =>
              rescope.mutateAsync({ token, scopes })
            }
            canEditScopes={(token) => token.holder.id === me.id}
          />
        </Frame>
      </section>

      <section
        className="todou-settings-group todou-settings-group--area-account"
        aria-labelledby="new-token-heading"
      >
        <GroupHeading asChild>
          <h2 id="new-token-heading">New token</h2>
        </GroupHeading>
        <IssueTokenForm
          holders={{ me, agents }}
          pending={issue.isPending}
          onIssue={(input) => issue.mutateAsync(input)}
        />
      </section>

      <TokenCreatedDialog created={created} onDone={() => setCreated(null)} />
    </div>
  );
}
