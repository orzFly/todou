import { Button } from "@orz/ui/components/button";
import { Card, CardContent } from "@orz/ui/components/card";
import { Field } from "@orz/ui/components/field";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { InlineCode } from "@orz/ui/components/inline-code";
import { Input } from "@orz/ui/components/input";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type {
  Agent,
  CliAuthGrantCreated,
  CliAuthGrantCreateInput,
  CliAuthRequestInfo,
  Me,
} from "@todou/shared";
import {
  CliAuthChallenge,
  CliAuthCode,
  formatCliAuthCode,
  normalizeCliAuthCode,
} from "@todou/shared";
import { useRef, useState } from "react";
import {
  agentsQuery,
  api,
  cliAuthRequestQuery,
  meQuery,
} from "@/api/queries.ts";
import { PageSkeleton } from "@/components/page-skeleton.tsx";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import {
  type AuthTarget,
  AuthTargetFieldset,
  readLastAgentId,
  rememberLastAgent,
  useTargetSelection,
} from "@/components/shared/auth-target-picker.tsx";
import { classifyReadFailure } from "@/lib/http-status.ts";
import { useReadFailure } from "@/lib/use-read-failure.ts";

export type CliAuthRequest = {
  port: number;
  state: string;
  name: string;
  /** What the CLI has to show the other half of to redeem the grant. */
  challenge: string;
};

/**
 * Two ways in, and they never mix: the loopback link a same-machine login
 * prints, and the one-time code a `--no-browser` login prints (T-140). The
 * code is typed here and never read from the address: a link would then do
 * the one thing that shows whose login it is (T-1041).
 */
export type CliAuthSearch =
  | ({ kind: "loopback" } & CliAuthRequest)
  /** A CLI that cannot redeem a grant, and would need the token itself. */
  | { kind: "outdated" }
  | { kind: "code" };

const LOOPBACK_PARAMS = ["port", "state", "grant", "challenge"];

/** Reject anything malformed up front; the page renders an error instead. */
export function parseCliAuthSearch(
  search: Record<string, unknown>,
): CliAuthSearch | null {
  if (LOOPBACK_PARAMS.every((key) => search[key] === undefined)) {
    return { kind: "code" };
  }
  // Carrying both spellings is a broken link, not an order of preference.
  if (search.code !== undefined) return null;
  const port =
    typeof search.port === "number" ? search.port : Number(search.port);
  const state = typeof search.state === "string" ? search.state : "";
  if (!Number.isInteger(port) || port < 1 || port > 65535 || state === "") {
    return null;
  }
  // The router reads the `1` in an address as a number.
  if (search.grant !== 1 && search.grant !== "1") return { kind: "outdated" };
  const challenge = CliAuthChallenge.safeParse(search.challenge);
  if (!challenge.success) return null;
  const name =
    typeof search.name === "string" && search.name.trim() !== ""
      ? search.name
      : "todou CLI";
  return {
    kind: "loopback",
    port,
    state,
    name: name.slice(0, 100),
    challenge: challenge.data,
  };
}

export type CallbackDelivery = { url: string; fields: Record<string, string> };

/**
 * What the CLI's listener is posted. `issuer` tells it which site approved
 * the login: an https page's POST to http://127.0.0.1 carries no `Origin`
 * that would.
 */
export function callbackDelivery(
  request: CliAuthRequest,
  grant: CliAuthGrantCreated,
): CallbackDelivery {
  return {
    url: `http://127.0.0.1:${request.port}/callback`,
    fields: {
      state: request.state,
      issuer: window.location.origin,
      grant_id: String(grant.id),
      grant_secret: grant.secret,
    },
  };
}

/**
 * A top-level form POST, which leaves nothing in the browser's history
 * (T-634). Browsers stop a public page's `fetch` to the loopback.
 */
export function deliverToLoopback(delivery: CallbackDelivery) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = delivery.url;
  for (const [name, value] of Object.entries(delivery.fields)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="todou-auth-page todou-auth-page--kind-cli mx-auto max-w-lg">
      <Card>
        <CardContent className="todou-auth-page-body flex flex-col">
          <div className="todou-auth-page-head flex flex-col items-center text-center">
            <span className="todou-auth-page-emoji" aria-hidden>
              🥔
            </span>
            <h1 className="todou-auth-page-title">Authorize todou CLI</h1>
            {children}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function CliAuthCard({
  request,
  me,
  agents,
  lastAgentId = null,
  onCancel,
  grant = api.createCliAuthGrant,
  refreshFailure,
  deliver = deliverToLoopback,
}: {
  request: CliAuthRequest;
  me: Me;
  agents: Agent[];
  lastAgentId?: number | null;
  onCancel: () => void;
  /** Test seams; production uses the real API and a top-level navigation. */
  refreshFailure?: React.ReactNode;
  grant?: (input: CliAuthGrantCreateInput) => Promise<CliAuthGrantCreated>;
  deliver?: (delivery: CallbackDelivery) => void;
}) {
  const picker = useTargetSelection(agents, lastAgentId);

  const authorize = useMutation({
    mutationFn: (target: AuthTarget) =>
      grant({ name: request.name, target, challenge: request.challenge }),
    onSuccess: (granted) => {
      if (granted.agent_id !== null) rememberLastAgent(granted.agent_id);
      deliver(callbackDelivery(request, granted));
    },
  });

  const { target } = picker;

  return (
    <div className="todou-auth-page todou-auth-page--kind-cli mx-auto max-w-lg">
      <Card>
        <CardContent className="todou-auth-page-body flex flex-col">
          {refreshFailure}
          <div className="todou-auth-page-head flex flex-col items-center text-center">
            <span className="todou-auth-page-emoji" aria-hidden>
              🥔
            </span>
            <h1 className="todou-auth-page-title">Authorize todou CLI</h1>
            <p className="todou-auth-page-text todou-auth-page-text--size-sm">
              <span className="todou-emphasis todou-emphasis--tone-foreground">
                {request.name}
              </span>{" "}
              is asking for a personal access token. It will be delivered to a
              local process listening on port {request.port} of this machine.
            </p>
          </div>
          <AuthTargetFieldset me={me} picker={picker} />
          {authorize.isError ? (
            <ActionFailure
              message="Couldn't issue the token."
              detail={authorize.error}
              className="text-center"
            />
          ) : null}
          <div className="todou-auth-page-actions flex justify-center">
            <Button
              onClick={() => target !== null && authorize.mutate(target)}
              disabled={
                target === null || authorize.isPending || authorize.isSuccess
              }
            >
              {authorize.isSuccess
                ? "Delivered"
                : picker.selection?.kind === "new"
                  ? "Create & authorize"
                  : "Authorize"}
            </Button>
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

const minutesAgo = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/**
 * Where the request came from. A link someone else sent was started on
 * their machine, so this is the one line on the page they cannot make
 * match the user's own terminal (T-638).
 */
function RequesterLine({
  request,
  now,
}: {
  request: CliAuthRequestInfo;
  now: () => number;
}) {
  const minutes = Math.max(
    0,
    Math.floor((now() - Date.parse(request.created_at)) / 60_000),
  );
  const parts = [
    request.requester_ip,
    request.requester_user_agent,
    `started ${minutesAgo.format(-minutes, "minute")}`,
  ].filter((part): part is string => part !== null);
  return (
    <p className="todou-auth-page-requester break-all">{parts.join(" · ")}</p>
  );
}

/**
 * The `--no-browser` half: this browser and the waiting terminal never talk
 * to each other, so the one-time code is the only thing tying them together
 * — shown large, because comparing it against the terminal is what stops a
 * stranger's authorization request from being approved here. The host is the
 * other thing to compare: a request that another server opened here has a
 * terminal whose link leads to that server (T-1041).
 */
export function CliAuthCodeCard({
  request,
  me,
  agents,
  lastAgentId = null,
  approve = (code, target) => api.approveCliAuthRequest(code, { target }),
  refuse = (code) => api.denyCliAuthRequest(code),
  refreshFailures,
  now = Date.now,
}: {
  request: CliAuthRequestInfo;
  me: Me;
  agents: Agent[];
  lastAgentId?: number | null;
  /** Test seams; production talks to the API and the wall clock. */
  refreshFailures?: React.ReactNode;
  now?: () => number;
  approve?: (
    code: string,
    target: AuthTarget,
  ) => Promise<{ agent_id: number | null }>;
  refuse?: (code: string) => Promise<void>;
}) {
  const picker = useTargetSelection(agents, lastAgentId);

  const authorize = useMutation({
    mutationFn: (target: AuthTarget) => approve(request.code, target),
    onSuccess: (result, target) => {
      const agentId = target.kind === "agent" ? target.id : result.agent_id;
      if (agentId !== null && agentId !== undefined) rememberLastAgent(agentId);
    },
  });
  const deny = useMutation({ mutationFn: () => refuse(request.code) });

  if (authorize.isSuccess) {
    return (
      <AuthShell>
        <p className="todou-auth-page-text todou-auth-page-text--size-sm">
          Approved — return to the terminal, which now has its token.
        </p>
      </AuthShell>
    );
  }
  if (deny.isSuccess) {
    return (
      <AuthShell>
        <p className="todou-auth-page-text todou-auth-page-text--size-sm">
          Denied. Nothing was issued, and the terminal has been told.
        </p>
      </AuthShell>
    );
  }

  const { target } = picker;
  const busy = authorize.isPending || deny.isPending;

  return (
    <div className="todou-auth-page todou-auth-page--kind-cli mx-auto max-w-lg">
      <Card>
        <CardContent className="todou-auth-page-body flex flex-col">
          {refreshFailures}
          <div className="todou-auth-page-head flex flex-col items-center text-center">
            <span className="todou-auth-page-emoji" aria-hidden>
              🥔
            </span>
            <h1 className="todou-auth-page-title">Authorize todou CLI</h1>
            <div className="todou-auth-page-code-group flex flex-col items-center">
              <GroupHeading>One-time code</GroupHeading>
              <p className="todou-auth-page-code">
                {formatCliAuthCode(request.code)}
              </p>
            </div>
            <p className="todou-auth-page-text todou-auth-page-text--size-sm">
              <span className="todou-emphasis todou-emphasis--tone-foreground">
                {request.name}
              </span>{" "}
              is asking for a personal access token.
            </p>
            <RequesterLine request={request} now={now} />
            <p className="todou-auth-warning">
              Approve only a login you started yourself, in a terminal showing
              this same code and a link to {window.location.host}. If someone
              sent you this link, deny it — approving gives them a token that
              acts as the identity below until it is revoked.
            </p>
          </div>
          <AuthTargetFieldset me={me} picker={picker} />
          {authorize.isError ? (
            <ActionFailure
              message="Couldn't issue the token."
              detail={authorize.error}
              className="text-center"
            />
          ) : deny.isError ? (
            <ActionFailure
              message="Couldn't deny the request."
              detail={deny.error}
              className="text-center"
            />
          ) : null}
          <div className="todou-auth-page-actions flex justify-center">
            <Button
              onClick={() => target !== null && authorize.mutate(target)}
              disabled={target === null || busy}
            >
              {picker.selection?.kind === "new"
                ? "Create & authorize"
                : "Authorize"}
            </Button>
            <Button
              variant="outline"
              onClick={() => deny.mutate()}
              disabled={busy}
            >
              Deny
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function PageError({ children }: { children: React.ReactNode }) {
  return (
    <div className="todou-auth-page todou-auth-page--kind-cli todou-auth-page-error mx-auto max-w-lg text-center">
      <h1 className="sr-only">Authorize todou CLI</h1>
      {children}
    </div>
  );
}

function PageFailure({
  message,
  detail,
  onRetry,
  retrying,
}: {
  message: string;
  detail: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div className="todou-auth-page todou-auth-page--kind-cli mx-auto max-w-lg">
      <LoadFailure
        orientation="vertical"
        message={message}
        detail={detail}
        onRetry={onRetry}
        retrying={retrying}
      />
    </div>
  );
}

function LoopbackFlow({
  request,
  onCancel,
}: {
  request: CliAuthRequest;
  onCancel: () => void;
}) {
  const me = useQuery(meQuery);
  const agents = useQuery(agentsQuery);
  const meData = me.data;
  const agentsData = agents.data;
  const hasContent = meData !== undefined && agentsData !== undefined;
  const { replace, notice } = useReadFailure(
    [me.error, agents.error],
    hasContent,
    [meQuery.queryKey, agentsQuery.queryKey],
  );
  const retry = () => void Promise.all([me.refetch(), agents.refetch()]);
  const retrying = me.isFetching || agents.isFetching;

  if (replace) {
    return (
      <PageFailure
        message="Couldn't load your agents"
        detail={replace}
        onRetry={retry}
        retrying={retrying}
      />
    );
  }
  if (!hasContent) return <PageSkeleton kind="cli-auth" />;
  return (
    <CliAuthCard
      request={request}
      me={meData}
      agents={agentsData}
      lastAgentId={readLastAgentId()}
      onCancel={onCancel}
      refreshFailure={
        notice ? (
          <RefreshFailure
            what="your agents"
            detail={notice}
            onRetry={retry}
            retrying={retrying}
            className="justify-center"
          />
        ) : null
      }
    />
  );
}

/**
 * Where the code from the terminal is typed. `unknown` is one the server had
 * no request for; it is said under the field for as long as it stands there.
 */
function CodeEntry({
  typed,
  onType,
  unknown,
  onContinue,
}: {
  typed: string;
  onType: (typed: string) => void;
  unknown?: string;
  onContinue: (code: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [checked, setChecked] = useState(false);
  const code = normalizeCliAuthCode(typed);
  const valid = CliAuthCode.safeParse(code).success;

  return (
    <AuthShell>
      <form
        className="w-full text-left"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (valid) onContinue(code);
          else input.current?.focus();
        }}
      >
        <Field
          label="One-time code"
          description={
            <>
              Enter the code from the terminal where you ran{" "}
              <InlineCode className="whitespace-nowrap">
                todou login --no-browser
              </InlineCode>
              . A code that reached you any other way belongs to someone else's
              login.
            </>
          }
          error={
            code === unknown ? (
              <>
                This authorization request is unknown or has expired. Re-run{" "}
                <InlineCode className="whitespace-nowrap">
                  todou login --no-browser
                </InlineCode>{" "}
                in your terminal for a fresh code.
              </>
            ) : undefined
          }
        >
          {(control) => (
            <div className="todou-auth-page-entry flex">
              <Input
                {...control}
                ref={input}
                className="todou-auth-page-entry-input"
                placeholder="XXXX-XXXX"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                enterKeyHint="go"
                autoFocus
                aria-invalid={
                  (checked && !valid) || control["aria-invalid"] || undefined
                }
                value={typed}
                onChange={(event) => onType(event.target.value)}
              />
              <Button type="submit">Continue</Button>
            </div>
          )}
        </Field>
      </form>
    </AuthShell>
  );
}

/** The code is held in this page alone, so reloading asks for it again. */
function CodeFlow() {
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState({ code: "", attempt: 0 });
  const entry = (unknown?: string) => (
    <CodeEntry
      typed={typed}
      onType={setTyped}
      unknown={unknown}
      onContinue={(code) => setAsked({ code, attempt: asked.attempt + 1 })}
    />
  );
  if (asked.attempt === 0) return entry();
  return (
    // A new attempt asks the server again, for the same code too.
    <CodeApproval
      key={asked.attempt}
      code={asked.code}
      whenUnknown={() => entry(asked.code)}
    />
  );
}

function CodeApproval({
  code,
  whenUnknown,
}: {
  code: string;
  whenUnknown: () => React.ReactNode;
}) {
  const me = useQuery(meQuery);
  const agents = useQuery(agentsQuery);
  const request = useQuery(cliAuthRequestQuery(code));
  const requestData = request.data;
  const meData = me.data;
  const agentsData = agents.data;
  const hasRequest = requestData !== undefined;
  const requestError = request.isError ? request.error : null;
  const requestFailure = useReadFailure(
    [requestError],
    hasRequest,
    cliAuthRequestQuery(code).queryKey,
  );
  const hasAgents = meData !== undefined && agentsData !== undefined;
  const agentsFailure = useReadFailure([me.error, agents.error], hasAgents, [
    meQuery.queryKey,
    agentsQuery.queryKey,
  ]);
  const retryRequest = () => void request.refetch();
  const retryAgents = () => void Promise.all([me.refetch(), agents.refetch()]);
  const retryingAgents = me.isFetching || agents.isFetching;

  if (
    requestError !== null &&
    classifyReadFailure(requestError) === "refused"
  ) {
    return whenUnknown();
  }
  if (requestFailure.replace) {
    return (
      <PageFailure
        message="Couldn't load this request"
        detail={requestFailure.replace}
        onRetry={retryRequest}
        retrying={request.isFetching}
      />
    );
  }
  if (agentsFailure.replace) {
    return (
      <PageFailure
        message="Couldn't load your agents"
        detail={agentsFailure.replace}
        onRetry={retryAgents}
        retrying={retryingAgents}
      />
    );
  }
  if (!hasRequest || !hasAgents) {
    return <PageSkeleton kind="cli-auth" params={{ cliAuth: "approve" }} />;
  }
  return (
    <CliAuthCodeCard
      request={requestData}
      me={meData}
      agents={agentsData}
      lastAgentId={readLastAgentId()}
      refreshFailures={
        <>
          {requestFailure.notice ? (
            <RefreshFailure
              what="this request"
              detail={requestFailure.notice}
              onRetry={retryRequest}
              retrying={request.isFetching}
              className="justify-center"
            />
          ) : null}
          {agentsFailure.notice ? (
            <RefreshFailure
              what="your agents"
              detail={agentsFailure.notice}
              onRetry={retryAgents}
              retrying={retryingAgents}
              className="justify-center"
            />
          ) : null}
        </>
      }
    />
  );
}

export function CliAuthPage() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const parsed = parseCliAuthSearch(search);
  if (!parsed) {
    return (
      <PageError>
        Invalid CLI authorization request. Re-run{" "}
        <InlineCode>todou login</InlineCode> and follow the link it prints.
      </PageError>
    );
  }
  if (parsed.kind === "outdated") {
    return (
      <PageError>
        This todou CLI is too old to log in here. Run{" "}
        <InlineCode>todou upgrade</InlineCode>, then{" "}
        <InlineCode>todou login</InlineCode> again.
      </PageError>
    );
  }
  return parsed.kind === "code" ? (
    <CodeFlow />
  ) : (
    <LoopbackFlow request={parsed} onCancel={() => navigate({ to: "/" })} />
  );
}
