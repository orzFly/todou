import type { MemberRole } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  type SwitchPlace,
  type SwitchTarget,
  switchTarget,
} from "../src/lib/project-switch.ts";

/**
 * T-973's table, "where a switch to another project goes", row by row and
 * for each role the reader may hold in the project switched to. Written out
 * rather than derived, so a change to the rules has to change this too.
 */

const LIST: SwitchTarget = { to: "/projects/$slug", search: {} };

type Role = Extract<MemberRole, "admin" | "reader" | "guest"> | "unsaid";
const ROLES: Role[] = ["admin", "reader", "guest", "unsaid"];

type Row = {
  name: string;
  routeId: string | undefined;
  search?: Record<string, unknown>;
  lands: Record<Role, SwitchTarget>;
};

/** The same target whatever the role. */
const any = (target: SwitchTarget): Record<Role, SwitchTarget> => ({
  admin: target,
  reader: target,
  guest: target,
  unsaid: target,
});

const settings = (to: SwitchTarget["to"]): Record<Role, SwitchTarget> => ({
  admin: { to, search: {} },
  reader: { to, search: {} },
  guest: LIST,
  unsaid: { to, search: {} },
});

const ROWS: Row[] = [
  {
    name: "the list, filtered",
    routeId: "/authed/projects/$slug/",
    search: { category: "closed", q: "x" },
    lands: any(LIST),
  },
  {
    name: "the trash",
    routeId: "/authed/projects/$slug/",
    search: { deleted: 1 },
    lands: any(LIST),
  },
  {
    name: "the board",
    routeId: "/authed/projects/$slug/board",
    lands: any({ to: "/projects/$slug/board", search: {} }),
  },
  {
    name: "Insights, a preset and a picked day",
    routeId: "/authed/projects/$slug/insights",
    search: { range: "90d", grain: "week", activity_day: "2026-12-01" },
    lands: {
      admin: {
        to: "/projects/$slug/insights",
        search: { range: "90d", grain: "week" },
      },
      reader: {
        to: "/projects/$slug/insights",
        search: { range: "90d", grain: "week" },
      },
      guest: LIST,
      unsaid: {
        to: "/projects/$slug/insights",
        search: { range: "90d", grain: "week" },
      },
    },
  },
  {
    name: "Insights, a custom range",
    routeId: "/authed/projects/$slug/insights",
    search: { range: "custom", from: "2026-11-01", to: "2026-11-30" },
    lands: {
      admin: {
        to: "/projects/$slug/insights",
        search: { range: "custom", from: "2026-11-01", to: "2026-11-30" },
      },
      reader: {
        to: "/projects/$slug/insights",
        search: { range: "custom", from: "2026-11-01", to: "2026-11-30" },
      },
      guest: LIST,
      unsaid: {
        to: "/projects/$slug/insights",
        search: { range: "custom", from: "2026-11-01", to: "2026-11-30" },
      },
    },
  },
  {
    name: "Settings, General",
    routeId: "/authed/projects/$slug/settings/",
    lands: settings("/projects/$slug/settings"),
  },
  {
    name: "Settings, Members",
    routeId: "/authed/projects/$slug/settings/members",
    lands: settings("/projects/$slug/settings/members"),
  },
  {
    name: "Settings, Statuses",
    routeId: "/authed/projects/$slug/settings/statuses",
    lands: settings("/projects/$slug/settings/statuses"),
  },
  {
    name: "Settings, Labels",
    routeId: "/authed/projects/$slug/settings/labels",
    lands: settings("/projects/$slug/settings/labels"),
  },
  {
    name: "Settings, References",
    routeId: "/authed/projects/$slug/settings/references",
    lands: settings("/projects/$slug/settings/references"),
  },
  {
    name: "New issue quoting a comment here",
    routeId: "/authed/projects/$slug/issues/new",
    search: { quote_issue: 5, quote_comment: 9, quote_part: "3-9" },
    lands: {
      admin: {
        to: "/projects/$slug/issues/new",
        search: {
          quote_issue: 5,
          quote_comment: 9,
          quote_part: "3-9",
          quote_project: "alpha",
        },
      },
      reader: LIST,
      // A guest may open a card of its own.
      guest: {
        to: "/projects/$slug/issues/new",
        search: {
          quote_issue: 5,
          quote_comment: 9,
          quote_part: "3-9",
          quote_project: "alpha",
        },
      },
      unsaid: {
        to: "/projects/$slug/issues/new",
        search: {
          quote_issue: 5,
          quote_comment: 9,
          quote_part: "3-9",
          quote_project: "alpha",
        },
      },
    },
  },
  {
    name: "New issue quoting a card in a third project",
    routeId: "/authed/projects/$slug/issues/new",
    search: { quote_project: "gamma", quote_issue: 5 },
    lands: {
      admin: {
        to: "/projects/$slug/issues/new",
        search: { quote_project: "gamma", quote_issue: 5 },
      },
      reader: LIST,
      guest: {
        to: "/projects/$slug/issues/new",
        search: { quote_project: "gamma", quote_issue: 5 },
      },
      unsaid: {
        to: "/projects/$slug/issues/new",
        search: { quote_project: "gamma", quote_issue: 5 },
      },
    },
  },
  {
    name: "New issue quoting nothing",
    routeId: "/authed/projects/$slug/issues/new",
    lands: {
      admin: { to: "/projects/$slug/issues/new", search: {} },
      reader: LIST,
      guest: { to: "/projects/$slug/issues/new", search: {} },
      unsaid: { to: "/projects/$slug/issues/new", search: {} },
    },
  },
  {
    name: "search, with this project's filters",
    routeId: "/authed/projects/$slug/search",
    search: { q: "foo", status: "3", label: "4", assignee: 7, in: "issues" },
    lands: {
      admin: {
        to: "/projects/$slug/search",
        search: { q: "foo", in: "issues" },
      },
      reader: {
        to: "/projects/$slug/search",
        search: { q: "foo", in: "issues" },
      },
      guest: LIST,
      unsaid: {
        to: "/projects/$slug/search",
        search: { q: "foo", in: "issues" },
      },
    },
  },
  {
    name: "a card on its own",
    routeId: "/authed/projects/$slug/issues/$number",
    lands: any(LIST),
  },
  {
    name: "a card from the list",
    routeId: "/authed/projects/$slug/issues/$number",
    search: { from: "list" },
    lands: any(LIST),
  },
  {
    name: "a card from the board",
    routeId: "/authed/projects/$slug/issues/$number",
    search: { from: "board" },
    lands: any(LIST),
  },
  {
    name: "a spec",
    routeId: "/authed/projects/$slug/issues/$number/spec",
    lands: any(LIST),
  },
  { name: "home", routeId: "/authed/", lands: any(LIST) },
  { name: "Muted", routeId: "/authed/inbox/muted", lands: any(LIST) },
  { name: "All projects", routeId: "/authed/projects", lands: any(LIST) },
  { name: "nowhere yet", routeId: undefined, lands: any(LIST) },
];

it("names routes by the ids the app's router gives them", async () => {
  const { router } = await import("../src/router.tsx");
  for (const row of ROWS) {
    if (row.routeId === undefined) continue;
    expect(Object.keys(router.routesById)).toContain(row.routeId);
  }
});

describe("where a switch to another project lands", () => {
  for (const row of ROWS) {
    for (const role of ROLES) {
      it(`${row.name}, ${role} there`, () => {
        const place: SwitchPlace = {
          routeId: row.routeId,
          slug: row.routeId === undefined ? undefined : "alpha",
          search: row.search ?? {},
        };
        expect(
          switchTarget(place, role === "unsaid" ? undefined : role),
        ).toEqual(row.lands[role]);
      });
    }
  }
});
