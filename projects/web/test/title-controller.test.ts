import { describe, expect, it } from "vitest";
import { titleFor } from "../src/components/title-controller.tsx";
import { SITE_NAME } from "../src/lib/branding.ts";
import { router } from "../src/router.tsx";

const ctx = {
  projectName: "Acme",
  issueNumber: 7,
  issueTitle: "Title",
  refPrefix: "T",
  refLeads: true,
  login: "bot-one",
  user: { name: "Alice Example", login: "alice" },
  userRef: "alice",
  filename: "login.html",
  attachmentName: "login.html",
  stagedName: "login.html",
};

/** Routes that can be the last match: they draw a page and nest none. */
const pageRouteIds = Object.values(router.routesById)
  .filter((route) => route.options.component && !route.children)
  .map((route) => route.id)
  // Its component is a <Navigate> to /projects, which titles the tab first.
  .filter((id) => id !== "/authed/");

describe("document title", () => {
  it("names the project and the page on Insights and search (T-803)", () => {
    expect(titleFor("/authed/projects/$slug/insights", ctx)).toBe(
      "Acme · insights",
    );
    expect(titleFor("/authed/projects/$slug/search", ctx)).toBe(
      "Acme · search",
    );
  });

  it("names the user page by the account's name and login (T-808)", () => {
    const page = "/authed/users/$ref";
    expect(titleFor(page, ctx)).toBe("Alice Example (@alice) · todou");
    // No display name: the name the page shows is the login, said once.
    expect(
      titleFor(page, { ...ctx, user: { name: "alice", login: "alice" } }),
    ).toBe("@alice · todou");
    // Not loaded: the address as written, which may be the id form.
    expect(titleFor(page, { ...ctx, user: null, userRef: "12" })).toBe(
      "12 · todou",
    );
  });

  it("names the attachment shell page by the file and its project (T-652)", () => {
    const page = "/authed/projects/$slug/attachments/$id";
    expect(titleFor(page, { ...ctx, projectName: "Website" })).toBe(
      "login.html · Website",
    );
    expect(titleFor(page, { ...ctx, filename: undefined })).toBeUndefined();
  });

  it("titles a card's file by name as the shell page it gives way to (T-873)", () => {
    const page = "/authed/projects/$slug/issues/$number/attachments/$name";
    expect(titleFor(page, { ...ctx, projectName: "Website" })).toBe(
      titleFor("/authed/projects/$slug/attachments/$id", {
        ...ctx,
        projectName: "Website",
      }),
    );
    expect(titleFor(page, { ...ctx, projectName: "Website" })).toBe(
      "login.html · Website",
    );
  });

  it("names the Sign-in settings page by its heading (T-675)", () => {
    expect(titleFor("/authed/settings/sign-in", ctx)).toBe("Sign-in · todou");
  });

  it("names the page that gives an agent access by its heading (T-808)", () => {
    expect(titleFor("/authed/grant-access", ctx)).toBe(
      "Give an agent access · todou",
    );
  });

  it("calls the site what its instance is called (T-1203)", () => {
    const named = { ...ctx, site: "Riverside" };
    expect(titleFor("/authed/", named)).toBe("Inbox · Riverside");
    expect(titleFor("/login", named)).toBe("Log in · Riverside");
    expect(titleFor("/nowhere", named)).toBe("Riverside");
    const todou = pageRouteIds.filter((id) =>
      titleFor(id, named)?.includes("todou"),
    );
    expect(todou).toEqual([]);
  });

  // A route registered without a case lands on the fallback with nothing to
  // say so; T-113 and T-803 were each found by someone reading a browser tab.
  it("leaves no page on the fallback", () => {
    const onFallback = pageRouteIds.filter(
      (id) => titleFor(id, ctx) === SITE_NAME,
    );
    // An invite has a case of its own, which says no more than this (T-674).
    expect(onFallback).toEqual(["/invite/$token"]);
  });

  // A part interpolated as-is reads "undefined" while it loads, and one given
  // a stand-in reads as the stand-in; either way the tab shows a title that
  // the arriving data then replaces (T-820).
  it("titles no page before its parts arrive with anything but its final title", () => {
    const loading = {
      projectName: undefined,
      issueNumber: 7,
      issueTitle: undefined,
      refPrefix: undefined,
      refLeads: undefined,
      login: "bot-one",
      user: undefined,
      userRef: "alice",
      filename: undefined,
      // In the address, as the login is.
      stagedName: "login.html",
    };
    const early = pageRouteIds
      .map((id) => [id, titleFor(id, loading), titleFor(id, ctx)] as const)
      .filter(([, before, after]) => before !== undefined && before !== after);
    expect(early).toEqual([]);
  });

  it("waits for each part a title shows, and only those", () => {
    const spec = "/authed/projects/$slug/issues/$number/spec";
    const issue = "/authed/projects/$slug/issues/$number";
    expect(titleFor(spec, { ...ctx, projectName: undefined })).toBeUndefined();
    expect(titleFor(spec, { ...ctx, refPrefix: undefined })).toBeUndefined();
    expect(
      titleFor(spec, { ...ctx, issueTitle: undefined, refLeads: undefined }),
    ).toBe("T-7 spec · Acme");
    expect(titleFor(issue, { ...ctx, issueTitle: undefined })).toBeUndefined();
    expect(titleFor(issue, { ...ctx, refLeads: undefined })).toBeUndefined();
    // An issue that failed to load is named by its ref, whatever the order.
    expect(
      titleFor(issue, { ...ctx, issueTitle: null, refLeads: undefined }),
    ).toBe("T-7 · Acme");
    expect(titleFor(issue, { ...ctx, refLeads: false })).toBe(
      "Title T-7 · Acme",
    );
  });
});
