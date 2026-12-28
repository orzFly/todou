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
import { EmptyState } from "@orz/ui/components/empty-state";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { List, ListItem } from "@orz/ui/components/list";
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
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { Agent } from "@todou/shared";
import {
  BotIcon,
  ChevronRightIcon,
  PlusIcon,
  PowerIcon,
  PowerOffIcon,
} from "lucide-react";
import { useState } from "react";
import { agentsQuery, api } from "@/api/queries.ts";
import {
  AgentProjectsNotice,
  AgentProjectsSummary,
} from "@/components/shared/agent-projects.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

type AgentSegment = "active" | "deactivated";

export function AgentsSettingsPage() {
  const agents = useSuspenseQuery(agentsQuery);
  // `strict: false` because the tests mount this page under a shim route tree
  // where a `from:` path does not exist (same reason as cli-auth / login).
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const segment: AgentSegment =
    search.state === "deactivated" ? "deactivated" : "active";

  const active = agents.data.filter((a) => a.disabled_at === null);
  const deactivated = agents.data.filter((a) => a.disabled_at !== null);
  const shown = segment === "active" ? active : deactivated;

  return (
    <>
      <PageHead title="Agents">
        <CreateAgentDialog />
      </PageHead>
      {agents.data.length === 0 ? (
        <EmptyState icon={BotIcon} title="No agents yet">
          Build one to help dig the potatoes 🤖🥔
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <SegmentedControl
            aria-label="Agent state"
            value={segment}
            onValueChange={(next) =>
              navigate({
                to: ".",
                // Active is the default, so it maps to a clean URL.
                search: next === "active" ? {} : { state: "deactivated" },
                // Flipping a segment is a view state, not a place to go back to.
                replace: true,
              })
            }
            className="w-fit"
          >
            <SegmentedControlItem value="active">
              <PowerIcon />
              Active
              <SegmentedControlCount>{active.length}</SegmentedControlCount>
            </SegmentedControlItem>
            <SegmentedControlItem value="deactivated">
              <PowerOffIcon />
              Deactivated
              <SegmentedControlCount>
                {deactivated.length}
              </SegmentedControlCount>
            </SegmentedControlItem>
          </SegmentedControl>
          {shown.length === 0 ? (
            segment === "deactivated" ? (
              <EmptyState icon={BotIcon} title="No deactivated agents">
                Disabling an agent revokes its tokens and moves it here.
              </EmptyState>
            ) : (
              <EmptyState icon={BotIcon} title="No active agents" />
            )
          ) : (
            <>
              <AgentProjectsNotice />
              <List variant="collection" framed className="@container">
                <ul>
                  {shown.map((agent) => (
                    <AgentRow key={agent.id} agent={agent} />
                  ))}
                </ul>
              </List>
            </>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The whole row is one link to the agent's page, so its name, its projects
 * and a middle click anywhere on it all go the same place.
 */
function AgentRow({ agent }: { agent: Agent }) {
  return (
    <ListItem asChild>
      <li>
        <Link
          to="/settings/agents/$login"
          params={{ login: agent.login }}
          className="todou-account-row flex items-center"
        >
          <span className="min-w-0 flex-1 basis-0">
            <UserChip user={agent} showLogin link={false} />
          </span>
          <span className="flex min-w-0 flex-1 basis-0">
            <AgentProjectsSummary agent={agent} />
          </span>
          <ChevronRightIcon
            aria-hidden
            className="todou-account-row-arrow shrink-0"
          />
        </Link>
      </li>
    </ListItem>
  );
}

function CreateAgentDialog() {
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState("");
  const [displayName, setDisplayName] = useState("");
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const refused = useRefusedSave({
    fields: ["login", "display_name"],
    about: { conflict: "login" },
    form: open ? "new" : null,
  });
  const create = useMutation({
    mutationFn: () =>
      api.createAgent({ login, display_name: displayName || login }),
    onMutate: refused.sending,
    onSuccess: (agent) => {
      queryClient.invalidateQueries({ queryKey: ["agents"] });
      setOpen(false);
      setLogin("");
      setDisplayName("");
      navigate({
        to: "/settings/agents/$login",
        params: { login: agent.login },
      });
    },
    onError: (error, _vars, sent) =>
      refused.refuse(sent, "Couldn't create the agent", error),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <PlusIcon /> New agent
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>New agent</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="agent-login">Login</Label>
            <Input
              id="agent-login"
              {...VERBATIM_FIELD}
              {...refused.control("login")}
              // The answer leaves for the new agent's page, and nothing typed
              // until then would go along (T-1126).
              readOnly={create.isPending}
              value={login}
              onChange={(e) => {
                setLogin(e.target.value);
                refused.edited("login");
              }}
              placeholder="review-bot"
              pattern="[a-z0-9][a-z0-9-]*"
              required
            />
            {refused.errorLine("login")}
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-display">Display name</Label>
            <Input
              id="agent-display"
              {...refused.control("display_name")}
              readOnly={create.isPending}
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                refused.edited("display_name");
              }}
              placeholder="Review Bot"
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
            <Button type="submit" disabled={create.isPending}>
              Create agent
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
