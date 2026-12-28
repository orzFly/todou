import { vi } from "vitest";
import { queryClient } from "../src/api/queries.ts";
import { router } from "../src/router.tsx";
import { renderOnTheAppRouter } from "./app-router.tsx";
import { testQueryClient } from "./render.tsx";

/** The app's own pages, on its own router, over a small server of one project. */

const PROJECT = {
  id: 1,
  slug: "p",
  name: "Potato field",
  description: "",
  former_slugs: [],
  created_at: "2026-01-01T00:00:00Z",
};

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const COUNTING = /^[1-9]\d{0,14}$/;

/** An address the real server refuses to look up at all (T-1248). */
function malformed(path: string): boolean {
  const [, slug, issue] =
    /^\/projects\/([^/]+)(?:\/issues\/([^/]+))?/.exec(path) ?? [];
  return (
    (slug !== undefined && !SLUG.test(slug)) ||
    (issue !== undefined && !COUNTING.test(issue))
  );
}

/**
 * The server as `role` finds it: `guest`, `reader` and up are roles in the one
 * project there is, `operator` administers the instance, and `nobody` is not
 * signed in. `broken` decides what it cannot answer. Returns what was asked.
 */
export function servePages(
  role: string,
  broken: (path: string) => boolean = () => false,
): string[] {
  const refused = role === "guest" ? 403 : 200;
  const table: Record<string, [status: number, body: unknown]> = {
    "/me": [
      role === "nobody" ? 401 : 200,
      {
        id: 9,
        login: "newcomer",
        display_name: "Newcomer",
        kind: "human",
        avatar_url: null,
        owner: null,
        email: null,
        is_instance_admin: role === "operator",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    "/auth/mode": [200, { mode: "local" }],
    "/me/prefs": [200, {}],
    "/me/mutes": [200, { issues: [], projects: [] }],
    "/me/inbox": [200, { items: [], truncated: false, unread_counts: {} }],
    "/me/tokens": [200, []],
    "/me/macros": [200, []],
    "/agents": [200, []],
    "/admin/users": [200, []],
    "/projects": [200, [{ ...PROJECT, viewer_role: role }]],
    "/projects/p": [200, { ...PROJECT, viewer_role: role }],
    "/projects/p/statuses": [200, []],
    "/projects/p/labels": [200, []],
    "/projects/p/members": [refused, []],
    "/projects/p/access-denials": [refused, []],
    "/projects/p/insights/settings": [refused, { roles: [] }],
    "/projects/p/macros": [refused, []],
  };
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const raw = input instanceof Request ? input.url : String(input);
      const path = new URL(raw, "http://localhost").pathname.replace(
        /^\/api/,
        "",
      );
      asked.push(path);
      const [status, body] = broken(path)
        ? [500, null]
        : malformed(path)
          ? [422, null]
          : (table[path] ?? [404, null]);
      const error =
        status === 200
          ? body
          : { error: { code: "failed", message: `${status} at ${path}` } };
      return new Response(JSON.stringify(error), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return asked;
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/**
 * Each at a hash of its own: the app's one router takes a navigation to the
 * address the last test left it at for no navigation at all.
 */
let opened = 0;
export async function openPage(url: string) {
  opened++;
  // What `/admin` asks who is asking, which would remember the last test's.
  queryClient.clear();
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  void router
    .navigate({
      href: `${url}#test-${opened}`,
      replace: true,
      ignoreBlocker: true,
    })
    .catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  renderOnTheAppRouter(testQueryClient());
}
