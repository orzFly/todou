/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there, and log the refused connection.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type Attachment,
  type AttachmentDetail,
  type Me,
  USERCONTENT_SANDBOX,
  type VersionInfo,
} from "@todou/shared";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { router } from "../src/router.tsx";
import {
  renderOnTheAppRouter,
  restoreAppRouterPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { browsersOf, pretend } from "./browsers.ts";
import { currentMarks } from "./current-marks.ts";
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

type Answer =
  | AttachmentDetail
  | Attachment[]
  | VersionInfo
  | number
  | Response
  | Promise<never>;

/**
 * The server, for one shell page: `answers` keys an address to what it says,
 * a body, an error status, or a promise that never settles. It may also
 * answer for one of the addresses below in place of what they say.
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
    const answer = answers[path];
    if (answer !== undefined) {
      if (answer instanceof Promise || answer instanceof Response) {
        return answer;
      }
      if (typeof answer === "number") {
        return Response.json(
          { error: { code: "x", message: `status ${answer}` } },
          { status: answer },
        );
      }
      return Response.json(answer);
    }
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
    throw new Error(`Unexpected read: ${path}`);
  });
}

const mounted: Array<() => void> = [];

// One stub for the whole file: happy-dom would otherwise try to navigate.
const replace = vi
  .spyOn(window.location, "replace")
  .mockImplementation(() => {});

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  restoreAppRouterPage();
  vi.unstubAllGlobals();
  replace.mockClear();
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

/** The by-name address the user content site sends a tab to (T-873). */
function openByName(
  slug: string,
  number: number,
  name: string,
  answers: Record<string, Answer>,
) {
  const fetch = serve(answers);
  vi.stubGlobal("fetch", fetch);
  const client = testQueryClient();
  void router
    .navigate({
      to: "/projects/$slug/issues/$number/attachments/$name",
      params: { slug, number: String(number), name },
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
      "/",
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

    // The frame waits for `/api/version` too (T-873).
    await waitFor(() => expect(frame()).not.toBeNull());
    const iframe = frame();
    expect(iframe?.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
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
      "/",
      "/projects/website",
    ]);
    expect(within(bar()).getByText("draft.html")).toBeTruthy();
    expect(bar().textContent?.match(/\//g)).toHaveLength(2);
  });

  it("says so when the file is not there for this reader", async () => {
    open("website", 7, { "/projects/website/attachments/7": 404 });
    await screen.findByText(
      "This file does not exist, or you do not have access to it",
    );
    expect(
      screen.getByRole("link", { name: "All projects" }).getAttribute("href"),
    ).toBe("/projects");
    expect(
      currentMarks(screen.getByRole("link", { name: "All projects" })),
    ).toEqual(["All projects", null, null]);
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
    // The frame waits for `/api/version` too (T-873).
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(
      "/api/projects/archive/attachments/31/view/login.html",
    );
  });
});

const WIDE = USERCONTENT_SANDBOX.join(" ");
const WITH_SITE: VersionInfo = {
  version: "test",
  usercontent_origin: "https://uc.test",
};

describe("the shell page's frame and the user content site (T-873)", () => {
  const file = (id: number) => ({
    [`/projects/website/attachments/${id}`]: detail({
      id,
      url: `/api/projects/website/attachments/${id}/download/login.html`,
    }),
  });

  it("widens the sandbox where the deployment has the site", async () => {
    open("website", 20, { ...file(20), "/version": WITH_SITE });
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()?.getAttribute("sandbox")).toBe(WIDE));
    // The address stays todou's own: the server hands the frame on.
    expect(frame()?.getAttribute("src")).toBe(
      "/api/projects/website/attachments/20/view/login.html",
    );
  });

  it("keeps the opaque sandbox where the deployment has none", async () => {
    open("website", 21, file(21));
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
  });

  it("frames nothing before the deployment says", async () => {
    const fetch = open("website", 22, {
      ...file(22),
      "/version": new Promise<never>(() => {}),
    });
    await screen.findByText(SENTENCE);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(([input]) => String(input).endsWith("/version")),
      ).toBe(true),
    );
    // The bar's other reads settle meanwhile; the frame still waits.
    await within(bar()).findByRole("link", { name: /T-12 Checkout/ });
    expect(frame()).toBeNull();
  });

  it("frames in the opaque sandbox when the deployment cannot be asked", async () => {
    open("website", 23, { ...file(23), "/version": 500 });
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
  });
});

describe("the shell page's Network (T-1021)", () => {
  const file = (id: number, overrides: Partial<AttachmentDetail> = {}) => ({
    [`/projects/website/attachments/${id}`]: detail({
      id,
      url: `/api/projects/website/attachments/${id}/download/login.html`,
      ...overrides,
    }),
  });
  const HELD_BACK: VersionInfo = {
    ...WITH_SITE,
    external_content: { image_proxy: false, trusted_origins: [] },
  };
  const src = (id: number) =>
    `/api/projects/website/attachments/${id}/view/login.html`;
  const network = () => screen.findByRole("button", { name: "Network" });

  it("frames the page again with its network on, in the same sandbox", async () => {
    open("website", 50, { ...file(50), "/version": HELD_BACK });
    const toggle = await network();
    await waitFor(() => expect(frame()?.getAttribute("src")).toBe(src(50)));
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    const before = frame();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(frame()?.getAttribute("src")).toBe(`${src(50)}?network=on`),
    );
    // Another frame, not this one sent elsewhere: that would be an entry in
    // the history for Back to step through.
    expect(frame()).not.toBe(before);
    expect(before?.isConnected).toBe(false);
    expect(frame()?.getAttribute("sandbox")).toBe(WIDE);
    expect((await network()).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(await network());
    await waitFor(() => expect(frame()?.getAttribute("src")).toBe(src(50)));
  });

  it("starts with it on for a reader who set it so", async () => {
    open("website", 51, {
      ...file(51),
      "/version": HELD_BACK,
      "/me/prefs": Response.json({ html_network_access: true }),
    });
    await waitFor(() =>
      expect(frame()?.getAttribute("src")).toBe(`${src(51)}?network=on`),
    );
  });

  it("frames nothing before the reader's setting is known", async () => {
    open("website", 52, {
      ...file(52),
      "/version": HELD_BACK,
      "/me/prefs": new Promise<never>(() => {}),
    });
    await network();
    expect(frame()).toBeNull();
  });

  it("leaves it off when the setting cannot be read", async () => {
    open("website", 53, {
      ...file(53),
      "/version": HELD_BACK,
      "/me/prefs": 500,
    });
    await waitFor(() => expect(frame()?.getAttribute("src")).toBe(src(53)));
  });

  it("offers it for no PDF, and on no server that holds nothing back", async () => {
    open("website", 54, {
      ...file(54, { content_type: "application/pdf" }),
      "/version": HELD_BACK,
    });
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(screen.queryByRole("button", { name: "Network" })).toBeNull();
    expect(frame()?.hasAttribute("sandbox")).toBe(false);
    cleanup();
    open("website", 55, { ...file(55), "/version": WITH_SITE });
    await waitFor(() => expect(frame()?.getAttribute("src")).toBe(src(55)));
    expect(screen.queryByRole("button", { name: "Network" })).toBeNull();
  });
});

/** A card's file as the list answers it. */
const listed = (
  id: number,
  filename: string,
  project = "website",
): Attachment => {
  const { issue_number: _, ...rest } = detail({
    id,
    filename,
    url: `/api/projects/${project}/attachments/${id}/download/${encodeURIComponent(filename)}`,
  });
  return rest;
};

describe("a card's file by name (T-873)", () => {
  it("gives way to the file's shell page, leaving no entry behind", async () => {
    openByName("website", 12, "login.html", {
      "/projects/website/attachments": [
        listed(40, "notes.txt"),
        listed(41, "login.html"),
      ],
      "/projects/website/attachments/41": detail({
        id: 41,
        url: "/api/projects/website/attachments/41/download/login.html",
      }),
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/website/issues/12/attachments/login.html",
      ),
    );
    const entries = window.history.length;
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/website/attachments/41",
      ),
    );
    expect(window.history.length).toBe(entries);
    await screen.findByText(SENTENCE);
  });

  it("finds the name in another case", async () => {
    openByName("website", 12, "LOGIN.HTML", {
      "/projects/website/attachments": [listed(42, "login.html")],
      "/projects/website/attachments/42": detail({ id: 42 }),
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/website/attachments/42",
      ),
    );
  });

  it("follows the address the list gives, wherever the file is now", async () => {
    openByName("website", 12, "moved.html", {
      // What `fetch` hands back after following the list's 301.
      "/projects/website/attachments": [listed(43, "moved.html", "archive")],
      "/projects/archive/attachments/43": detail({
        id: 43,
        url: "/api/projects/archive/attachments/43/download/moved.html",
        issue_number: 4,
      }),
      "/projects/archive/issues/4": 404,
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/archive/attachments/43",
      ),
    );
  });

  it("follows a card that moved, then finds the name there", async () => {
    // What `fetch` hands back after following the list's 301 to the card's
    // new address, which the client turns into a MovedError.
    const followed = Response.json([listed(45, "login.html", "archive")]);
    Object.defineProperty(followed, "redirected", { value: true });
    Object.defineProperty(followed, "url", {
      value: "http://localhost/api/projects/archive/attachments?issue_number=4",
    });
    openByName("website", 15, "login.html", {
      "/projects/website/attachments": followed,
      "/projects/archive/attachments": [listed(45, "login.html", "archive")],
      "/projects/archive/attachments/45": detail({
        id: 45,
        url: "/api/projects/archive/attachments/45/download/login.html",
        issue_number: 4,
      }),
      "/projects/archive/issues/4": 404,
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/archive/attachments/45",
      ),
    );
  });

  it("says so when the card holds no such name", async () => {
    openByName("website", 12, "nope.html", {
      "/projects/website/attachments": [listed(44, "login.html")],
    });
    await screen.findByText(
      "This file does not exist, or you do not have access to it",
    );
    expect(router.state.location.pathname).toBe(
      "/projects/website/issues/12/attachments/nope.html",
    );
    expect(
      currentMarks(screen.getByRole("link", { name: "All projects" })),
    ).toEqual(["All projects", null, null]);
  });

  it("says so when the card is not there for this reader", async () => {
    openByName("website", 13, "login.html", {
      "/projects/website/attachments": 404,
    });
    await screen.findByText(
      "This file does not exist, or you do not have access to it",
    );
    expect(
      currentMarks(screen.getByRole("link", { name: "All projects" })),
    ).toEqual(["All projects", null, null]);
  });

  it("offers a retry when the card's files could not be read", async () => {
    openByName("website", 14, "login.html", {
      "/projects/website/attachments": 500,
    });
    await screen.findByText("Couldn't load this file");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

/** A file of `type` on card 12, or on card 4 of `archive` once it moved. */
const media = (
  id: number,
  filename: string,
  type: string,
  project = "website",
): AttachmentDetail =>
  detail({
    id,
    filename,
    content_type: type,
    url: `/api/projects/${project}/attachments/${id}/download/${filename}`,
    issue_number: project === "website" ? 12 : 4,
  });

/** Long enough for a navigation the page should not have made to land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("audio and video on the shell page (T-949)", () => {
  it.each([
    [60, "tone.wav", "audio/wav"],
    [61, "clip.webm", "video/webm"],
    [62, "clip.mp4", "VIDEO/MP4; codecs=avc1"],
  ])("sends #%s, %s, to its /view, unframed", async (id, name, type) => {
    open("website", id, {
      [`/projects/website/attachments/${id}`]: media(id, name, type),
    });
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls).toEqual([
      [`/api/projects/website/attachments/${id}/view/${name}`],
    ]);
    expect(frame()).toBeNull();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("sends it there on a deployment with a user content site too", async () => {
    open("website", 63, {
      "/projects/website/attachments/63": media(63, "clip.webm", "video/webm"),
      "/version": WITH_SITE,
    });
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls).toEqual([
      ["/api/projects/website/attachments/63/view/clip.webm"],
    ]);
    expect(frame()).toBeNull();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("sends a file that moved with its card straight to where it is now", async () => {
    const moved = media(32, "clip.webm", "video/webm", "archive");
    open("website", 64, {
      // What `fetch` hands back after following the 301.
      "/projects/website/attachments/64": moved,
      "/projects/archive/attachments/32": moved,
      "/projects/archive/issues/4": 404,
    });
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls).toEqual([
      ["/api/projects/archive/attachments/32/view/clip.webm"],
    ]);
    await settle();
    expect(router.state.location.pathname).toBe(
      "/projects/website/attachments/64",
    );
  });

  it("sends it there from the by-name address the site sends a tab to", async () => {
    openByName("website", 12, "tone.wav", {
      "/projects/website/attachments": [listed(65, "tone.wav")],
      "/projects/website/attachments/65": media(65, "tone.wav", "audio/wav"),
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/website/attachments/65",
      ),
    );
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls).toEqual([
      ["/api/projects/website/attachments/65/view/tone.wav"],
    ]);
  });

  it.each([
    [66, "a.png", "image/png"],
    // Served as octet-stream, which a tab would only download.
    [67, "clip.mp4", "application/octet-stream"],
  ])("still frames #%s, %s (%s), under the bar", async (id, name, type) => {
    open("website", id, {
      [`/projects/website/attachments/${id}`]: media(id, name, type),
    });
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(
      `/api/projects/website/attachments/${id}/view/${name}`,
    );
    expect(replace).not.toHaveBeenCalled();
  });

  it("goes nowhere before the answer arrives", async () => {
    const fetch = open("website", 68, {
      "/projects/website/attachments/68": new Promise<never>(() => {}),
    });
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(([input]) =>
          String(input).endsWith("/projects/website/attachments/68"),
        ),
      ).toBe(true),
    );
    await screen.findByTestId("page-skeleton");
    await settle();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("PDF on the shell page (T-950)", () => {
  it.each([
    [70, "doc.pdf", "application/pdf"],
    [71, "Doc.PDF", "Application/PDF; name=Doc.PDF"],
  ])(
    "frames #%s, %s, under the bar with no sandbox",
    async (id, name, type) => {
      open("website", id, {
        [`/projects/website/attachments/${id}`]: media(id, name, type),
      });
      await screen.findByText(SENTENCE);
      await waitFor(() => expect(frame()).not.toBeNull());
      const iframe = frame();
      expect(iframe?.getAttribute("src")).toBe(
        `/api/projects/website/attachments/${id}/view/${name}`,
      );
      expect(iframe?.hasAttribute("sandbox")).toBe(false);
      expect(iframe?.hasAttribute("allow")).toBe(false);
      expect(iframe?.hasAttribute("allowfullscreen")).toBe(false);
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it("frames it with no sandbox on a deployment with a user content site too", async () => {
    open("website", 72, {
      "/projects/website/attachments/72": media(
        72,
        "doc.pdf",
        "application/pdf",
      ),
      "/version": WITH_SITE,
    });
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(
      "/api/projects/website/attachments/72/view/doc.pdf",
    );
    expect(frame()?.hasAttribute("sandbox")).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("keeps the sandbox on a .pdf whose stored type is generic", async () => {
    open("website", 73, {
      "/projects/website/attachments/73": media(
        73,
        "doc.pdf",
        "application/octet-stream",
      ),
    });
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
  });

  const attributesOf = (el: Element | null) =>
    Object.fromEntries(
      [...(el?.attributes ?? [])]
        .filter(({ name }) => name !== "class")
        .map(({ name, value }) => [name, value]),
    );
  const embed = () => document.querySelector("embed");

  // An address of its own each: the router stays put on the one it is at.
  const numbered = (ios: boolean, from: number) =>
    browsersOf(ios).map((browser, i) => [browser, from + i] as const);

  it.each(numbered(true, 80))(
    "embeds it on %s, which frames the first page alone (T-1244)",
    async (browser, id) => {
      pretend(browser);
      open("website", id, {
        [`/projects/website/attachments/${id}`]: media(
          id,
          "doc.pdf",
          "application/pdf",
        ),
      });
      await screen.findByText(SENTENCE);
      await waitFor(() => expect(embed()).not.toBeNull());
      expect(attributesOf(embed())).toEqual({
        type: "application/pdf",
        src: `/api/projects/website/attachments/${id}/view/doc.pdf`,
        title: "doc.pdf",
      });
      expect(frame()).toBeNull();
    },
  );

  it.each(numbered(false, 90))("frames it on %s", async (browser, id) => {
    pretend(browser);
    open("website", id, {
      [`/projects/website/attachments/${id}`]: media(
        id,
        "doc.pdf",
        "application/pdf",
      ),
    });
    await screen.findByText(SENTENCE);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(attributesOf(frame())).toEqual({
      src: `/api/projects/website/attachments/${id}/view/doc.pdf`,
      title: "doc.pdf",
    });
    expect(embed()).toBeNull();
  });

  it.each([
    [76, "text/html"],
    [77, "application/octet-stream"],
    [78, "image/svg+xml"],
  ])(
    "never embeds #%s, a doc.pdf that is stored as %s (T-1244)",
    async (id, type) => {
      pretend("Safari on an iPhone");
      open("website", id, {
        [`/projects/website/attachments/${id}`]: media(id, "doc.pdf", type),
      });
      await screen.findByText(SENTENCE);
      await waitFor(() => expect(frame()).not.toBeNull());
      expect(frame()?.getAttribute("sandbox")).toBe(
        "allow-scripts allow-forms allow-downloads",
      );
      expect(embed()).toBeNull();
    },
  );
});
