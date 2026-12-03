import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type {
  AdminUser,
  AuthMode,
  Identity,
  Me,
  ProjectCreationSettings,
  UserProjectLimit,
} from "@todou/shared";
import { meQuery, queryClient } from "../src/api/queries.ts";
import { router } from "../src/router.tsx";
// The shell opens the user's event stream on mount; this installs the inert
// EventSource happy-dom lacks.
import "./render.tsx";

/** An account as `GET /api/admin/users` returns it (T-909). */
export function adminAccount(
  id: number,
  login: string,
  displayName: string,
  over: Partial<AdminUser> = {},
): AdminUser {
  return {
    id,
    login,
    display_name: displayName,
    kind: "human",
    avatar_url: null,
    owner: null,
    email: null,
    is_instance_admin: false,
    created_at: "2026-01-01T00:00:00Z",
    disabled_at: null,
    identities: [],
    ...over,
  };
}

/** `owner`'s agent. */
export function adminAgent(
  id: number,
  login: string,
  displayName: string,
  owner: AdminUser | null,
  over: Partial<AdminUser> = {},
): AdminUser {
  return adminAccount(id, login, displayName, {
    kind: "machine",
    owner: owner === null ? null : { id: owner.id, login: owner.login },
    ...over,
  });
}

/** The account as `/api/me` returns it. */
export function meOf(account: AdminUser): Me {
  const { disabled_at: _disabled, identities: _identities, ...me } = account;
  return me;
}

export function identity(
  provider: string,
  subject: string,
  upstream: string | null = null,
): Identity {
  return {
    provider,
    subject,
    upstream_name: upstream,
    linked_at: "2026-01-01T00:00:00Z",
  };
}

export type Reply = { status: number; body?: unknown };
export type Sent = { method: string; path: string; body: unknown };

/**
 * The server Administration → Users talks to. `accounts` is read on every
 * request, so a case that changes it changes what the next read answers.
 * `handle` answers first; anything it leaves (`undefined`) falls through to
 * the reads, and a write to an account answers with that account as it is.
 */
export function serveAdmin({
  me,
  accounts,
  authMode = { mode: "single" },
  creation = { who: "everyone", per_user_limit: null },
  limits = {},
  handle,
}: {
  me: AdminUser;
  accounts: () => AdminUser[];
  authMode?: AuthMode;
  creation?: ProjectCreationSettings;
  limits?: Record<number, UserProjectLimit>;
  handle?: (sent: Sent) => Reply | undefined;
}): Sent[] {
  const sent: Sent[] = [];
  const reply = ({ status, body }: Reply) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const request = { method, path: url.pathname, body };
    sent.push(request);
    const custom = handle?.(request);
    if (custom !== undefined) return reply(custom);
    if (url.pathname === "/api/me") {
      return reply({ status: 200, body: meOf(me) });
    }
    if (url.pathname === "/api/auth/mode") {
      return reply({ status: 200, body: authMode });
    }
    if (url.pathname === "/api/admin/users") {
      return reply({ status: 200, body: accounts() });
    }
    if (url.pathname === "/api/admin/project-creation") {
      return reply({ status: 200, body: creation });
    }
    const limit = url.pathname.match(
      /^\/api\/admin\/users\/(\d+)\/project-limit$/,
    );
    if (limit) {
      if (method === "PUT") return reply({ status: 200, body });
      return reply({
        status: 200,
        body: limits[Number(limit[1])] ?? { override: null },
      });
    }
    const write = url.pathname.match(/^\/api\/admin\/users\/(\d+)(\/.*)?$/);
    if (write && method !== "GET") {
      const target = accounts().find((a) => a.id === Number(write[1]));
      if (target) return reply({ status: 200, body: target });
    }
    return reply({
      status: 404,
      body: { error: { code: "not_found", message: "not stubbed" } },
    });
  };
  return sent;
}

/**
 * The app's own router at `path`, on the module's query client: the one
 * `/admin`'s `beforeLoad` reads the account from, as `main.tsx` provides it.
 */
export function mountAdminAt(path: string, me: AdminUser) {
  queryClient.setQueryData(meQuery.queryKey, meOf(me));
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  void router.navigate({ href: path, replace: true }).catch(() => undefined);
  return view;
}
