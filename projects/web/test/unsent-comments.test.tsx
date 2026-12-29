import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Me, TimelineComment } from "@todou/shared";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { useCommentComposer } from "../src/components/timeline/composer.tsx";
import {
  commentDraftKey,
  draftKeys,
  readDraft,
  unsentCommentKey,
  writeDraft,
} from "../src/lib/drafts.ts";
import { unsentOn } from "../src/lib/unsent-comments.ts";
import { cmFocus, cmGetValue, cmPasteFiles, cmSetValue, cmView } from "./cm.ts";
import {
  happyDom,
  ISSUE_ID,
  type PageCard,
  pageUser,
  renderIssuePage,
} from "./issue-page.tsx";
import { testQueryClient } from "./render.tsx";
import { forgetUnsent } from "./unsent.ts";

/**
 * A comment that was sent and did not get to its card (T-1231, T-1238), on the
 * real page: its words go back where they were written, with what the server
 * said, and are there after a reload.
 *
 * A reload is a page unmounted and drawn again: what the store of these holds in
 * memory is only what is on its way, and a case about that writes down by hand
 * what a page that died left behind.
 */

const { files } = vi.hoisted(() => ({ files: new Map<string, File>() }));
vi.mock("../src/lib/kept-files.ts", () => ({
  keepsFiles: () => true,
  keepFile: async (key: string, file: File) => void files.set(key, file),
  keptFile: async (key: string) => files.get(key) ?? null,
  dropFile: async (key: string) => void files.delete(key),
  dropUnnamedFiles: async () => {},
}));

vi.mock("sonner", async (original) => {
  const real = await original<typeof import("sonner")>();
  return {
    ...real,
    toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  };
});

const me: Me = {
  ...pageUser,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const TOO_BIG = "Too big: expected string to have <=65536 characters";

type Answer = "taken" | "too big" | "cut off" | "cut off, but taken";

const said = (
  id: number,
  body: string,
  kind: "comment" | "action" = "comment",
): TimelineComment => ({
  type: "comment",
  id,
  author: pageUser,
  body,
  kind,
  component: null,
  created_at: "2026-12-28T10:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
});

/** The card's server: `answers` says what it does with each comment in turn. */
function server(answers: Answer[] = [], on: TimelineComment[] = []) {
  const asked: { body: string; kind?: string }[] = [];
  const held: (() => void)[] = [];
  let hold = false;
  const respond: PageCard["respond"] = (url, init) => {
    if (url.includes("/timeline")) {
      return Promise.resolve(
        Response.json({
          items: on,
          prev_cursor: null,
          next_cursor: null,
          total_count: on.length,
        }),
      );
    }
    if (init?.method !== "POST") return undefined;
    if (url.includes("/attachments")) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    if (!url.endsWith("/comments")) return undefined;
    const sent = JSON.parse(String(init.body));
    asked.push(sent);
    const answer = answers.shift() ?? "taken";
    const settle = (): Promise<Response> => {
      if (answer === "too big") {
        return Promise.resolve(
          Response.json(
            {
              error: {
                code: "validation_failed",
                message: `✖ ${TOO_BIG}\n  → at body`,
                details: [{ path: ["body"], message: TOO_BIG }],
              },
            },
            { status: 422 },
          ),
        );
      }
      if (answer !== "cut off")
        on.push(said(900 + asked.length, sent.body, sent.kind));
      return answer === "taken"
        ? Promise.resolve(Response.json(on.at(-1)))
        : Promise.reject(new TypeError("Failed to fetch"));
    };
    if (!hold) return settle();
    return new Promise((resolve, reject) => {
      held.push(() => settle().then(resolve, reject));
    });
  };
  return {
    respond,
    asked,
    hold: () => {
      hold = true;
    },
    release: () => {
      for (const go of held.splice(0)) go();
    },
  };
}

async function openCard(of: ReturnType<typeof server>) {
  const view = renderIssuePage(1280, { respond: of.respond });
  const box = await view.findByLabelText("Write a comment");
  await waitFor(() => cmGetValue(view.container));
  return { view, box, text: () => cmGetValue(view.container) };
}

type Card = Awaited<ReturnType<typeof openCard>>;

async function send({ view }: Card, text: string) {
  cmFocus(view.container);
  cmSetValue(view.container, text);
  await act(async () => {
    fireEvent.click(
      await view.findByRole("button", { name: /^(Comment|Post action)$/ }),
    );
  });
}

const unsentKeys = () => draftKeys(unsentCommentKey(ISSUE_ID, ""));

beforeEach(() => {
  localStorage.clear();
  forgetUnsent(ISSUE_ID);
  files.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("a comment the server refuses", () => {
  it("is back in the box with what the server said, to be changed and sent", async () => {
    const of = server(["too big", "taken"]);
    const card = await openCard(of);
    await send(card, "far too long");

    expect(await card.view.findByText(TOO_BIG)).toBeTruthy();
    expect(card.view.getByText("Couldn't send the comment.")).toBeTruthy();
    expect(card.text()).toBe("far too long");
    // Not on the card, and not over the box as well.
    expect(card.view.container.querySelector("[data-pending]")).toBeNull();
    expect(card.view.queryByText("Retry")).toBeNull();

    act(() => cmSetValue(card.view.container, "shorter"));
    await waitFor(() => expect(card.view.queryByText(TOO_BIG)).toBeNull());
    await act(async () => {
      fireEvent.click(card.view.getByRole("button", { name: "Comment" }));
    });
    await waitFor(() => expect(card.text()).toBe(""));
    expect(of.asked.map(({ body }) => body)).toEqual([
      "far too long",
      "shorter",
    ]);
    await waitFor(() => expect(draftKeys()).toEqual([]));
  });

  it("is there after a reload, with why", async () => {
    const of = server(["too big"]);
    const card = await openCard(of);
    await send(card, "far too long");
    await card.view.findByText(TOO_BIG);
    card.view.unmount();

    const again = await openCard(of);
    expect(again.text()).toBe("far too long");
    expect(again.view.getByText(TOO_BIG)).toBeTruthy();
  });

  it("keeps the change made to it, and not a reason that no longer holds", async () => {
    const of = server(["too big"]);
    const card = await openCard(of);
    await send(card, "far too long");
    await card.view.findByText(TOO_BIG);
    act(() => cmSetValue(card.view.container, "half cut"));
    card.view.unmount();

    const again = await openCard(of);
    expect(again.text()).toBe("half cut");
    expect(again.view.getByText("Couldn't send the comment.")).toBeTruthy();
    expect(again.view.queryByText(TOO_BIG)).toBeNull();
  });

  it("is gone for good once the reader empties the box", async () => {
    const card = await openCard(server(["too big"]));
    await send(card, "far too long");
    await card.view.findByText(TOO_BIG);
    act(() => cmSetValue(card.view.container, ""));
    await waitFor(() => expect(unsentKeys()).toEqual([]));
    card.view.unmount();
    expect((await openCard(server())).text()).toBe("");
  });

  it("comes back as the action it was", async () => {
    const card = await openCard(server(["too big"]));
    await send(card, "/me waves");
    expect(
      await card.view.findByText("Couldn't send the action."),
    ).toBeTruthy();
    expect(card.text()).toBe("/me waves");
  });
});

describe("a comment nothing answers", () => {
  it("is back in the box where the card has not got it", async () => {
    const card = await openCard(server(["cut off"]));
    await send(card, "through a tunnel");
    expect(await card.view.findByText("Failed to fetch")).toBeTruthy();
    expect(card.text()).toBe("through a tunnel");
  });

  it("is left alone where the card has it, its references made links", async () => {
    const of = server(["cut off, but taken"]);
    const card = await openCard(of);
    await waitFor(() => expect(card.view.queryByText("loading")).toBeNull());
    await send(card, "it got through");
    await waitFor(() => expect(draftKeys()).toEqual([]));
    expect(card.text()).toBe("");
    expect(card.view.queryByText(/Couldn't send/)).toBeNull();
    expect(of.asked).toHaveLength(1);
  });
});

describe("a comment on its way as the page went", () => {
  const left = (body: string, after: number | null = 5) =>
    writeDraft(unsentCommentKey(ISSUE_ID, "a"), {
      text: body,
      sent: { body, kind: "comment", at: "2026-12-28T10:00:00Z", after },
    });

  it("is back in the box where the card has not got it", async () => {
    left("cut short");
    const card = await openCard(server([], [said(5, "cut short")]));
    // The one before it says the same, and is another.
    await waitFor(() => expect(card.text()).toBe("cut short"));
    expect(card.view.getByText("Couldn't send the comment.")).toBeTruthy();
  });

  it("is forgotten where the card has it", async () => {
    left("ask @alice there");
    const card = await openCard(
      server([], [said(6, "ask [@alice](/users/2) there")]),
    );
    await waitFor(() => expect(draftKeys()).toEqual([]));
    expect(card.text()).toBe("");
  });

  it("is kept where nobody can tell", async () => {
    left("who knows", null);
    const card = await openCard(server([], [said(6, "who knows")]));
    await waitFor(() => expect(card.text()).toBe("who knows"));
  });
});

describe("with something else in the box", () => {
  /** One refused while the next was being written. */
  async function twoOfThem(of: ReturnType<typeof server>) {
    const card = await openCard(of);
    of.hold();
    await send(card, "the first");
    act(() => cmSetValue(card.view.container, "the next"));
    await act(async () => of.release());
    await card.view.findByText("Couldn't send the comment.");
    expect(card.text()).toBe("the next");
    expect(card.view.getByText("the first")).toBeTruthy();
    return card;
  }

  it("stands over it, and is sent again as it is", async () => {
    const of = server(["too big", "taken"]);
    const card = await twoOfThem(of);
    await act(async () => {
      fireEvent.click(card.view.getByText("Retry"));
      of.release();
    });
    await waitFor(() => of.release());
    await waitFor(() => expect(of.asked).toHaveLength(2));
    await act(async () => of.release());
    await waitFor(() => expect(unsentKeys()).toEqual([]));
    expect(of.asked[1]?.body).toBe("the first");
    expect(card.text()).toBe("the next");
  });

  it("goes in over what is there to be changed", async () => {
    const card = await twoOfThem(server(["too big"]));
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => {
      fireEvent.click(card.view.getByLabelText("Edit unsent comment"));
    });
    expect(card.text()).toBe("the first\n\nthe next");
    // At once: an iPhone's keyboard comes for no focus given later (T-1286).
    expect(document.activeElement).toBe(
      card.view.getByRole("textbox", { name: "Write a comment" }),
    );
    expect(card.view.queryByText("Couldn't send the comment.")).toBeNull();
    expect(unsentKeys()).toEqual([]);
  });

  it("is thrown away, and had back", async () => {
    const card = await twoOfThem(server(["too big"]));
    act(() => {
      fireEvent.click(card.view.getByLabelText("Discard unsent comment"));
    });
    expect(card.view.queryByText("the first")).toBeNull();
    expect(unsentKeys()).toEqual([]);
    const [, options] = vi.mocked(toast).mock.lastCall ?? [];
    const undo = options?.action as { onClick: (event: never) => void };
    act(() => undo.onClick(undefined as never));
    expect(card.view.getByText("the first")).toBeTruthy();
  });

  it("offers no Retry for one that only the box can send", async () => {
    writeDraft(commentDraftKey(ISSUE_ID), "a draft");
    writeDraft(unsentCommentKey(ISSUE_ID, "a"), {
      text: "with ![shot.png](staged:1-abcd) in it",
      refused: { message: "Couldn't upload the files", detail: "no" },
    });
    const card = await openCard(server());
    expect(card.text()).toBe("a draft");
    expect(card.view.getByText("Couldn't upload the files.")).toBeTruthy();
    expect(card.view.queryByText("Retry")).toBeNull();
  });
});

describe("two tabs on the card", () => {
  const other = (key: string, was: unknown, now: unknown) => {
    const written = (value: unknown) =>
      value === null ? null : JSON.stringify({ v: 1, at: Date.now(), value });
    if (now === null) localStorage.removeItem(key);
    else localStorage.setItem(key, written(now) as string);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key,
          oldValue: written(was),
          newValue: written(now),
        }),
      );
    });
  };

  it("leaves what the other is writing alone, and is kept beside it", async () => {
    const of = server(["too big"]);
    const card = await openCard(of);
    writeDraft(commentDraftKey(ISSUE_ID), "the other tab's");
    await send(card, "this tab's");
    await card.view.findByText(TOO_BIG);
    expect(readDraft(commentDraftKey(ISSUE_ID))).toBe("the other tab's");
    card.view.unmount();

    const again = await openCard(of);
    expect(again.text()).toBe("the other tab's");
    expect(again.view.getByText("this tab's")).toBeTruthy();
  });

  it("lets go of one that the other has sent", async () => {
    const card = await openCard(server(["too big"]));
    await send(card, "in both");
    await card.view.findByText(TOO_BIG);
    const [key = ""] = unsentKeys();
    other(key, readDraft(key), null);
    await waitFor(() => expect(card.text()).toBe(""));
    expect(card.view.queryByText(TOO_BIG)).toBeNull();
  });

  it("keeps the words of one it has changed since", async () => {
    const card = await openCard(server(["too big"]));
    await send(card, "in both");
    await card.view.findByText(TOO_BIG);
    const [key = ""] = unsentKeys();
    const was = readDraft(key);
    act(() => cmSetValue(card.view.container, "changed here"));
    other(key, was, null);
    expect(card.text()).toBe("changed here");
  });
});

describe("files that did not go up", () => {
  const picture = () => new File(["png"], "shot.png", { type: "image/png" });
  const placed = /^look !\[shot\.png\]\(staged:(\d+-\w+)\) $/;

  it("are there after a reload, where the text has them", async () => {
    const card = await openCard(server());
    cmFocus(card.view.container);
    act(() => cmSetValue(card.view.container, "look"));
    act(() =>
      cmView(card.view.container).dispatch({ selection: { anchor: 4 } }),
    );
    cmPasteFiles(card.view.container, [picture()]);
    expect(card.text()).toMatch(placed);
    await act(async () => {
      fireEvent.click(card.view.getByRole("button", { name: "Comment" }));
    });
    expect(
      await card.view.findByText("shot.png: Failed to fetch"),
    ).toBeTruthy();
    card.view.unmount();

    const again = await openCard(server());
    await waitFor(() =>
      expect(again.view.getByLabelText("remove shot.png")).toBeTruthy(),
    );
    expect(again.text()).toMatch(placed);
    expect(again.view.getByText("shot.png: Failed to fetch")).toBeTruthy();
  });

  it("leave no placeholder behind where the browser has lost them", async () => {
    writeDraft(commentDraftKey(ISSUE_ID), "one ![gone.png](staged:1-abcd) two");
    const card = await openCard(server());
    await waitFor(() => expect(card.text()).toBe("one two"));
  });
});

describe("leaving", () => {
  const inApp = {
    current: { pathname: "/projects/p/issues/7" },
    next: { pathname: "/projects/p" },
  } as never;

  it("asks before the page is closed on one that is on its way, not before another page", async () => {
    const of = server();
    const card = await openCard(of);
    of.hold();
    await send(card, "on its way");
    expect(hasUnsavedWork()).toBe(true);
    expect(hasUnsavedWork(inApp)).toBe(false);
    await act(async () => of.release());
    await waitFor(() => expect(hasUnsavedWork()).toBe(false));
  });

  it("takes none of it to the next card (T-317)", async () => {
    vi.spyOn(api, "createComment").mockRejectedValue(new Error("no"));
    const hook = renderHook(
      ({ card }) => useCommentComposer("p", card, me, 100 + card),
      {
        initialProps: { card: 7 },
        wrapper: ({ children }) => (
          <QueryClientProvider client={testQueryClient()}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    const target = { slug: "p", issueNumber: 7, issueId: 107 };
    act(() => hook.result.current.send("for card 7", target));
    expect(hook.result.current.pending).toHaveLength(1);
    hook.rerender({ card: 8 });
    expect(hook.result.current.pending).toEqual([]);
    await waitFor(() => expect(unsentOn(107).waiting).toHaveLength(1));
    expect(unsentOn(108).waiting).toEqual([]);
    vi.restoreAllMocks();
  });

  it("asks nothing about one that was refused, which is kept", async () => {
    const card = await openCard(server(["too big"]));
    await send(card, "far too long");
    await card.view.findByText(TOO_BIG);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("asks where the browser keeps nothing", async () => {
    const card = await openCard(server(["too big"]));
    vi.stubGlobal("localStorage", undefined);
    await send(card, "far too long");
    await card.view.findByText(TOO_BIG);
    expect(card.text()).toBe("far too long");
    expect(hasUnsavedWork()).toBe(true);
    expect(hasUnsavedWork(inApp)).toBe(true);
  });

  it("says in a toast that one was refused after the reader had gone", async () => {
    const of = server(["too big"]);
    const card = await openCard(of);
    of.hold();
    await send(card, "left behind");
    card.view.unmount();
    await act(async () => of.release());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't send the comment", {
        description: TOO_BIG,
      }),
    );
    const again = await openCard(server());
    expect(again.text()).toBe("left behind");
    expect(screen.getByText(TOO_BIG)).toBeTruthy();
  });
});
