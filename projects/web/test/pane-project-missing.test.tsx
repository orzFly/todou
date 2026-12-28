import { cleanup, screen, waitFor, within } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { clearReturnMemory } from "../src/lib/return-view-history.ts";
import { router } from "../src/router.tsx";
import {
  renderOnTheAppRouter,
  restoreAppRouterPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { testQueryClient } from "./render.tsx";
import { type TodouLook, todouLook } from "./todou-look.ts";

/**
 * A project the reader cannot open, on a window wide enough for the shell's
 * pane (T-985): its list, board and trash stand in the pane, outside the
 * project route's own error boundary, and answer as that boundary does.
 * The project's not-found is looked for inside `[data-pane-collection]`:
 * `<main>` draws the route's own copy too, and happy-dom loads no Tailwind
 * to hide it. On a narrower window that copy is the one read.
 */

const ME = {
  id: 9,
  login: "reader",
  display_name: "Reader",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const MISSING = "project not found";
const NOTICE = "This project does not exist, or you do not have access to it";
const UNREACHED = "Couldn't reach the todou server";
const HANG = Symbol("hang");
type Reply = { status: number; body: unknown } | typeof HANG;

/** How the missing project's own read and every read under it answer. */
type Answers = {
  project: "404" | "hang";
  reads: "404" | "500" | "hang";
  me?: "500";
};

function serve(answers: Answers) {
  const answer = (path: string): Reply => {
    if (path === "/projects/nope") {
      return answers.project === "404"
        ? {
            status: 404,
            body: { error: { code: "not_found", message: MISSING } },
          }
        : HANG;
    }
    if (path.startsWith("/projects/nope/")) {
      if (answers.reads === "hang") return HANG;
      return answers.reads === "404"
        ? {
            status: 404,
            body: { error: { code: "not_found", message: MISSING } },
          }
        : {
            status: 500,
            body: { error: { code: "internal", message: "boom" } },
          };
    }
    if (path === "/me") {
      return answers.me === undefined
        ? { status: 200, body: ME }
        : {
            status: 500,
            body: { error: { code: "internal", message: "boom" } },
          };
    }
    if (path === "/auth/mode") return { status: 200, body: { mode: "local" } };
    if (path === "/projects") return { status: 200, body: [] };
    if (path === "/me/prefs") return { status: 200, body: {} };
    if (path === "/me/mutes")
      return { status: 200, body: { issues: [], projects: [] } };
    if (path === "/me/inbox")
      return {
        status: 200,
        body: { items: [], truncated: false, unread_counts: {} },
      };
    return {
      status: 404,
      body: { error: { code: "not_found", message: path } },
    };
  };
  return vi.fn(async (input: RequestInfo | URL) => {
    const raw =
      typeof input === "string" || input instanceof URL
        ? String(input)
        : input.url;
    const path = new URL(raw, "http://localhost").pathname.replace(
      /^\/api/,
      "",
    );
    const reply = answer(path);
    if (reply === HANG) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function viewport(width: number) {
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width });
}

async function open(url: string, answers: Answers, width = 1800) {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  vi.stubGlobal("fetch", serve(answers));
  viewport(width);
  void router
    .navigate({ href: url, replace: true, ignoreBlocker: true })
    .catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  renderOnTheAppRouter(testQueryClient());
}

const column = () =>
  document.querySelector<HTMLElement>("[data-pane-collection]");

async function missingInThePane() {
  await waitFor(() => {
    const pane = column();
    expect(pane).not.toBeNull();
    within(pane as HTMLElement).getByText(NOTICE);
  });
  const pane = column() as HTMLElement;
  const out = within(pane).getByRole("link", { name: "All projects" });
  expect(out.getAttribute("href")).toBe("/projects");
  expect(out.getAttribute("aria-current")).toBeNull();
  expect(document.body.textContent).not.toContain("Something went wrong!");
  expect(document.querySelector("header")).not.toBeNull();
}

afterEach(() => {
  cleanup();
  restoreAppRouterPage();
  clearReturnMemory();
  vi.unstubAllGlobals();
  viewport(1024);
});

afterAll(teardownAppRouter);

/**
 * The board's page has no padding, so that it is one surface to the window's
 * edges (T-914). The notice that stands in its place is no such surface.
 */
describe("a missing project's notice is clear of the edges (T-914)", () => {
  const SIDES = ["top", "left", "right"] as const;
  const looks = new Map<string, TodouLook>();

  beforeAll(async () => {
    const orz = ["empty-state"];
    looks.set("the default look", await todouLook({ orz }));
    const extra = '@import "./skins/luna-desk/skin.css";';
    looks.set("Luna Desk", await todouLook({ orz, extra }));
  });

  /**
   * What stands between the ground the notice is drawn on and `edge`, from the
   * inside out. The notice's own padding is inside that ground: it moves the
   * words, and leaves the ground at the edge.
   */
  function roomAround(
    look: TodouLook,
    notice: Element,
    edge: Element,
    width: number,
  ) {
    const room = { top: [], left: [], right: [] } as Record<string, string[]>;
    const add = (el: Element, box: "margin" | "padding") => {
      const drawn = look.on(el, { width });
      for (const side of SIDES) {
        const declared = drawn[`${box}-${side}`];
        if (!/^(?:0|0px|auto)$/.test(declared)) room[side].push(declared);
      }
    };
    add(notice, "margin");
    for (let el = notice.parentElement; el; el = el.parentElement) {
      add(el, "padding");
      if (el === edge) return room;
      add(el, "margin");
    }
    throw new Error("the notice is not in what it was measured to");
  }

  /** The notice that says `words`, and the page or the pane it is in. */
  async function shown(words: string, where: string) {
    const edge = await waitFor(() => {
      const found =
        where === "the pane" ? column() : document.querySelector("main");
      within(found as HTMLElement).getByText(words);
      return found as HTMLElement;
    });
    const notice = within(edge)
      .getByText(words)
      .closest("[data-slot=empty-state]") as Element;
    return { edge, notice };
  }

  /** In every look by its own page's (T-1271): a skin may keep other than 16px. */
  function expectAPagesRoom(notice: Element, edge: Element, width: number) {
    const main = document.createElement("main");
    main.className = "todou-page-main todou-page-main--reading";
    for (const [name, look] of looks) {
      const page = look.on(main, { width });
      expect(roomAround(look, notice, edge, width), name).toEqual({
        top: [page["padding-top"]],
        left: [page["padding-left"]],
        right: [page["padding-right"]],
      });
    }
  }

  it.each([
    ["/projects/nope", "the page", 800],
    ["/projects/nope/board", "the page", 800],
    ["/projects/nope", "the pane", 1800],
    ["/projects/nope/board", "the pane", 1800],
  ])("%s, in %s, by as much as a page's content", async (url, where, width) => {
    await open(url, { project: "404", reads: "hang" }, width);
    const { notice, edge } = await shown(NOTICE, where);
    const look = looks.get("the default look") as TodouLook;
    expect(look.on(notice, { width })).toMatchObject(look.words("bg-groove"));
    expectAPagesRoom(notice, edge, width);
  });

  it.each(["/projects/nope", "/projects/nope/board"])(
    "%s, where the account could not be read, by as much (T-1271)",
    async (url) => {
      await open(url, { project: "hang", reads: "hang", me: "500" }, 800);
      const { notice, edge } = await shown(UNREACHED, "the page");
      expectAPagesRoom(notice, edge, 800);
    },
  );
});

describe("a missing project's collection in the pane (T-985)", () => {
  it.each([
    "/projects/nope",
    "/projects/nope/board",
    "/projects/nope?deleted=1",
  ])(
    "%s answers with the project's not-found once the project does",
    async (url) => {
      await open(url, { project: "404", reads: "hang" });
      await missingInThePane();
    },
  );

  it.each(["/projects/nope", "/projects/nope/board"])(
    "%s answers with it when a read under the project misses first",
    async (url) => {
      await open(url, { project: "hang", reads: "404" });
      await missingInThePane();
    },
  );

  it.each([
    "/projects/nope/issues/1?from=list",
    "/projects/nope/issues/1?from=board",
  ])("%s keeps the card's own answer and the shell", async (url) => {
    await open(url, { project: "404", reads: "404" });
    await screen.findByText(
      "#1 does not exist, or you do not have access to it",
    );
    await missingInThePane();
  });

  it.each(["/projects/nope", "/projects/nope/board"])(
    "%s says a read failed some other way, in the pane and under the header (T-1247)",
    async (url) => {
      await open(url, { project: "hang", reads: "500" });
      await waitFor(() => {
        within(column() as HTMLElement).getByText("Couldn't load this page");
      });
      within(column() as HTMLElement).getByRole("button", { name: "Retry" });
      expect(document.querySelector("header")).not.toBeNull();
      expect(document.body.textContent).not.toContain(
        "This project does not exist",
      );
    },
  );
});
