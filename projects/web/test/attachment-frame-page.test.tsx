/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there, and log the refused connection.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import { screen, waitFor, within } from "@testing-library/react";
import type { AttachmentDetail, Me } from "@todou/shared";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { router } from "../src/router.tsx";
import {
  renderOnTheAppRouter,
  restoreAppRouterPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { testQueryClient } from "./render.tsx";

const SENTENCE = "The page below isn't part of todou.";

const ME: Me = {
  id: 9,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const projectOf = (id: number, slug: string, name: string) => ({
  id,
  slug,
  name,
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: "writer",
  former_slugs: [],
});

const detail = (
  overrides: Partial<AttachmentDetail> = {},
): AttachmentDetail => ({
  id: 5,
  filename: "login.html",
  content_type: "text/html",
  size: 120,
  url: "/api/projects/website/attachments/5/download/login.html",
  uploader: {
    id: 9,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  created_at: "2026-01-01T00:00:00Z",
  aliases: [],
  issue_number: 12,
  ...overrides,
});

type Answer = AttachmentDetail | number | Promise<never>;

/**
 * The server, for one shell page: `answers` keys an attachment address to
 * what it says, a detail, an error status, or a promise that never settles.
 */
function serve(answers: Record<string, Answer>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const raw =
      typeof input === "string" || input instanceof URL
        ? String(input)
        : input.url;
    const path = new URL(raw, "http://localhost").pathname.replace(
      /^\/api/,
      "",
    );
    if (path === "/me") return Response.json(ME);
    if (path === "/version") return Response.json({ version: "test" });
    if (path === "/auth/mode") return Response.json({ mode: "local" });
    if (path === "/projects") {
      return Response.json([
        projectOf(1, "website", "Website"),
        projectOf(2, "archive", "Archive"),
      ]);
    }
    if (path === "/projects/website") {
      return Response.json(projectOf(1, "website", "Website"));
    }
    if (path === "/projects/archive") {
      return Response.json(projectOf(2, "archive", "Archive"));
    }
    if (path === "/me/preferences" || path === "/me/prefs") {
      return Response.json({});
    }
    if (/\/(reference-config|references\/config)$/.test(path)) {
      return Response.json({
        format: { prefix: "T", history: [] },
        autolinks: [],
      });
    }
    if (path === "/projects/website/issues/12") {
      return Response.json({ number: 12, title: "Checkout page redesign" });
    }
    const answer = answers[path];
    if (answer === undefined) throw new Error(`Unexpected read: ${path}`);
    if (answer instanceof Promise) return answer;
    if (typeof answer === "number") {
      return Response.json(
        { error: { code: "x", message: `status ${answer}` } },
        { status: answer },
      );
    }
    return Response.json(answer);
  });
}

const mounted: Array<() => void> = [];

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  restoreAppRouterPage();
  vi.unstubAllGlobals();
});
afterAll(teardownAppRouter);

function open(slug: string, id: number, answers: Record<string, Answer>) {
  const fetch = serve(answers);
  vi.stubGlobal("fetch", fetch);
  const client = testQueryClient();
  void router
    .navigate({
      to: "/projects/$slug/attachments/$id",
      params: { slug, id: String(id) },
      replace: true,
      ignoreBlocker: true,
    })
    .catch(() => undefined);
  const page = renderOnTheAppRouter(client);
  mounted.push(() => {
    page.unmount();
    client.clear();
  });
  return fetch;
}

const bar = () => screen.getByRole("navigation", { name: "Breadcrumb" });
const frame = () => document.querySelector("iframe");

describe("the attachment shell page (T-652)", () => {
  it("frames the file under a bar that leads back to its card", async () => {
    open("website", 5, {
      "/projects/website/attachments/5": detail(),
    });
    await screen.findByText(SENTENCE);
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);

    const card = await within(bar()).findByRole("link", {
      name: /T-12 Checkout page redesign/,
    });
    const links = within(bar()).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/projects",
      "/projects/website",
      "/projects/website/issues/12",
    ]);
    expect(links[0]?.textContent).toContain("todou");
    expect(links[1]?.textContent).toBe("Website");
    expect(card.textContent).toBe("T-12 Checkout page redesign");
    const file = within(bar()).getByText("login.html");
    expect(file.closest("a")).toBeNull();
    expect(file.getAttribute("aria-current")).toBe("page");
    // The file name closes the path: nothing follows it in the bar.
    expect(bar().lastElementChild).toBe(file);

    const iframe = frame();
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe?.getAttribute("src")).toBe(
      "/api/projects/website/attachments/5/view/login.html",
    );
    expect(iframe?.getAttribute("title")).toBe("login.html");
    expect(iframe?.hasAttribute("allow")).toBe(false);
    expect(iframe?.hasAttribute("allowfullscreen")).toBe(false);

    // None of todou's own chrome: no header row, no search, no New issue.
    expect(document.querySelector("[data-shell-row]")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText(/new issue/i)).toBeNull();
  });

  it("links the bar to the file's download (T-872)", async () => {
    // An id of its own: navigating to the address the test before left
    // the router on renders nothing new.
    open("website", 11, {
      "/projects/website/attachments/11": detail({
        id: 11,
        url: "/api/projects/website/attachments/11/download/login.html",
      }),
    });
    const header = (await screen.findByText(SENTENCE)).closest("header");
    if (header === null) throw new Error("the sentence sits outside a header");
    const download = within(header).getByRole("link", { name: "Download" });
    // The anchor is the button itself, not an anchor inside a <button>.
    expect(download.tagName).toBe("A");
    expect(download.closest("button")).toBeNull();
    expect(download.getAttribute("href")).toBe(
      "/api/projects/website/attachments/11/download/login.html",
    );
    expect(download.hasAttribute("title")).toBe(false);
  });

  it("leaves the card out of the path for a draft that has none", async () => {
    open("website", 6, {
      "/projects/website/attachments/6": detail({
        id: 6,
        filename: "draft.html",
        url: "/api/projects/website/attachments/6/download/draft.html",
        issue_number: null,
      }),
    });
    await screen.findByText(SENTENCE);
    const links = within(bar()).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/projects",
      "/projects/website",
    ]);
    expect(within(bar()).getByText("draft.html")).toBeTruthy();
    expect(bar().textContent?.match(/\//g)).toHaveLength(2);
  });

  it("says so when the file is not there for this reader", async () => {
    open("website", 7, { "/projects/website/attachments/7": 404 });
    await screen.findByText(
      "This file does not exist, or you do not have access to it.",
    );
    expect(
      screen.getByRole("link", { name: "All projects" }).getAttribute("href"),
    ).toBe("/projects");
    expect(frame()).toBeNull();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("offers a retry when the file could not be read", async () => {
    open("website", 8, { "/projects/website/attachments/8": 500 });
    await screen.findByText("Couldn't load this file");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(frame()).toBeNull();
  });

  it("frames nothing before the answer arrives", async () => {
    const fetch = open("website", 9, {
      "/projects/website/attachments/9": new Promise<never>(() => {}),
    });
    // The page itself is up and asking, not the account still loading.
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(([input]) =>
          String(input).endsWith("/projects/website/attachments/9"),
        ),
      ).toBe(true),
    );
    const skeleton = await screen.findByTestId("page-skeleton");
    expect(skeleton.dataset.kind).toBe("attachment-frame");
    expect(frame()).toBeNull();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("follows a file that moved with its card, in place", async () => {
    open("website", 10, {
      // What `fetch` hands back after following the 301.
      "/projects/website/attachments/10": detail({
        id: 31,
        url: "/api/projects/archive/attachments/31/download/login.html",
        issue_number: 4,
      }),
      "/projects/archive/attachments/31": detail({
        id: 31,
        url: "/api/projects/archive/attachments/31/download/login.html",
        issue_number: 4,
      }),
      "/projects/archive/issues/4": 404,
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/website/attachments/10",
      ),
    );
    const entries = window.history.length;
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/archive/attachments/31",
      ),
    );
    expect(window.history.length).toBe(entries);
    await screen.findByText(SENTENCE);
    expect(frame()?.getAttribute("src")).toBe(
      "/api/projects/archive/attachments/31/view/login.html",
    );
  });
});
