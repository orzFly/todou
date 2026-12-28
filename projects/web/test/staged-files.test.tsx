import { undo } from "@codemirror/commands";
import { STAGED_FILE_TYPE } from "@orz/ui-codemirror/extensions/staged-tokens";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type Attachment,
  PREVIEW_FRAME_PATH,
  PREVIEW_FRAME_READY,
} from "@todou/shared";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, versionQuery } from "../src/api/queries.ts";
import {
  type StagedFiles,
  StagedFileTray,
  useStagedFiles,
} from "../src/components/issue/staged-files.tsx";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { readStagedTab, stagedFiles } from "../src/lib/staged-preview.ts";
import { cmGetValue, cmView } from "./cm.ts";
import { renderWithClient, testQueryClient } from "./render.tsx";
import {
  dropFiles,
  type MountedStaging,
  mountStaging,
  pasteFiles,
  trayTitled,
} from "./staging.tsx";
import { todouLook } from "./todou-look.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const image = (name: string) =>
  new File(["bytes"], name, { type: "image/png" });

/** Put the caret (or a selection) where the reader would. */
function select(mounted: MountedStaging, anchor: number, head = anchor) {
  act(() => {
    mounted.cm().dispatch({ selection: { anchor, head } });
  });
}

function stored(id: number, filename: string): Attachment {
  return {
    id,
    filename,
    content_type: "image/png",
    size: 5,
    url: `/api/projects/p/attachments/${id}/download/${filename}`,
    uploader: {
      id: 1,
      login: "me",
      display_name: "Me",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    created_at: "2026-09-05T00:00:00.000Z",
    aliases: [],
  };
}

describe("staging a file names it once (T-269)", () => {
  it("renames the clipboard default on paste", () => {
    const mounted = mountStaging();
    pasteFiles(mounted, image("image.png"));
    expect(mounted.text()).toMatch(
      /^ !\[image-\d{8}-\d{6}-[0-9a-f]{4}\.png\]\(staged:\d+-[a-z0-9]{4}\) $/,
    );
    expect(screen.getByRole("img").getAttribute("title")).toMatch(
      /^image-\d{8}-\d{6}-[0-9a-f]{4}\.png$/,
    );
  });

  it("leaves the same file alone when it is dropped", () => {
    const mounted = mountStaging();
    dropFiles(mounted, image("image.png"));
    expect(mounted.text()).toMatch(
      /^ !\[image\.png\]\(staged:\d+-[a-z0-9]{4}\) $/,
    );
    expect(trayTitled("image.png")).toHaveLength(1);
  });

  it("leaves the same file alone when it comes from the file picker", () => {
    const mounted = mountStaging();
    act(() => {
      mounted.hook().stage([image("image.png")]);
    });
    expect(mounted.text()).toMatch(
      /^ !\[image\.png\]\(staged:\d+-[a-z0-9]{4}\) $/,
    );
    expect(trayTitled("image.png")).toHaveLength(1);
  });

  it("leaves a pasted file that carries a real name alone", () => {
    const mounted = mountStaging();
    pasteFiles(mounted, image("report.png"));
    expect(mounted.text()).toMatch(
      /^ !\[report\.png\]\(staged:\d+-[a-z0-9]{4}\) $/,
    );
    expect(trayTitled("report.png")).toHaveLength(1);
  });

  it("shows and links the name the server settled on, not the local one", async () => {
    const settled = {
      ...stored(813, "shot-813.png"),
      content_type: "text/plain",
    };
    vi.spyOn(api, "uploadAttachment").mockResolvedValue(settled);
    const mounted = mountStaging();
    act(() => {
      mounted
        .hook()
        .stage([new File(["bytes"], "shot.png", { type: "text/plain" })]);
    });

    let sent = "";
    await act(async () => {
      sent = await mounted.hook().resolve(mounted.text(), "p", 1);
    });

    expect(sent).toBe(`[shot-813.png](${settled.url})`);
    expect(trayTitled("shot-813.png")).toHaveLength(1);
    expect(trayTitled("shot.png")).toEqual([]);
  });
});

describe("a staged file goes where the reader put it", () => {
  it("pastes its token at the caret and adds it to the tray", () => {
    const mounted = mountStaging({ initialValue: "before after" });
    select(mounted, 6);
    pasteFiles(mounted, image("shot.png"));
    expect(mounted.text()).toMatch(
      /^before !\[shot\.png\]\(staged:\d+-[a-z0-9]{4}\) {2}after$/,
    );
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("replaces the selected text", () => {
    const mounted = mountStaging({ initialValue: "see HERE now" });
    select(mounted, 4, 8);
    pasteFiles(mounted, image("shot.png"));
    expect(mounted.text()).toMatch(
      /^see {2}!\[shot\.png\]\(staged:\d+-[a-z0-9]{4}\) {2}now$/,
    );
  });

  it("takes a dropped file without CodeMirror reading it in as text", async () => {
    const mounted = mountStaging();
    const event = dropFiles(
      mounted,
      new File(["file body"], "notes.txt", { type: "text/plain" }),
    );
    expect(event.defaultPrevented).toBe(true);
    expect(mounted.text()).toMatch(
      /^ \[notes\.txt\]\(staged:\d+-[a-z0-9]{4}\) $/,
    );
    // CodeMirror's own drop reads a file through FileReader, asynchronously.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mounted.text()).not.toContain("file body");
  });

  it("attaches at the caret once the reader has pressed in the editor", () => {
    const mounted = mountStaging({ initialValue: "one two" });
    fireEvent.pointerDown(mounted.cm().contentDOM);
    select(mounted, 3);
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    expect(mounted.text()).toMatch(
      /^one !\[shot\.png\]\(staged:\d+-[a-z0-9]{4}\) {2}two$/,
    );
  });

  it("attaches at the end when only autoFocus put the caret anywhere", () => {
    const mounted = mountStaging({ initialValue: "one two", autoFocus: true });
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    expect(mounted.text()).toMatch(
      /^one two !\[shot\.png\]\(staged:\d+-[a-z0-9]{4}\) $/,
    );
  });
});

describe("the text is the record of what is staged", () => {
  it("counts each editor's files from 1, under keys of their own", () => {
    const one = mountStaging();
    const two = mountStaging();
    act(() => {
      one.hook().stage([image("a.png"), image("b.png")]);
      two.hook().stage([image("c.png")]);
    });
    const keys = (mounted: MountedStaging) =>
      mounted.hook().staged.map((item) => item.key);
    expect(keys(one).map((key) => key.split("-")[0])).toEqual(["1", "2"]);
    expect(keys(two).map((key) => key.split("-")[0])).toEqual(["1"]);
    expect(keys(two)[0]).not.toBe(keys(one)[0]);
  });

  it("counts on past what the editor still holds when its text is sent", () => {
    const mounted = mountStaging({ initialValue: "![x](staged:1-zzzz)" });
    act(() => {
      mounted.hook().clear();
    });
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    expect(mounted.hook().staged[0]?.key).toMatch(/^2-/);
  });

  it("counts from 1 again for the next text once one is sent", () => {
    const mounted = mountStaging();
    act(() => {
      mounted.hook().stage([image("a.png"), image("b.png")]);
    });
    act(() => {
      mounted
        .cm()
        .dispatch({ changes: { from: 0, to: mounted.text().length } });
      mounted.hook().clear();
    });
    act(() => {
      mounted.hook().stage([image("c.png")]);
    });
    expect(mounted.hook().staged[0]?.key).toMatch(/^1-/);
  });

  it("does not count on from a number nobody could have counted to", () => {
    const mounted = mountStaging({
      initialValue: "![x](staged:1000000000000000000000-zzzz)",
    });
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    expect(mounted.hook().staged[0]?.key).toMatch(/^1-[a-z0-9]{4}$/);
  });

  it("never gives two editors on the page the same key", () => {
    const one = mountStaging();
    const two = mountStaging();
    // Every draw gives the same tag, so the second editor's first one is
    // the first editor's.
    vi.spyOn(Math, "random").mockReturnValue(0.123456789);
    act(() => {
      one.hook().stage([image("a.png")]);
      two.hook().stage([image("b.png")]);
    });
    expect(two.hook().staged[0]?.key).not.toBe(one.hook().staged[0]?.key);
  });

  it("numbers a new file past every number its text already holds", () => {
    const mounted = mountStaging({ initialValue: "![old](staged:5-zzzz)" });
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    expect(mounted.hook().staged.map((item) => item.key)).toEqual([
      expect.stringMatching(/^6-[a-z0-9]{4}$/),
    ]);
    expect(mounted.text()).toMatch(/^!\[old\]\(staged:5-zzzz\) /);
  });

  it("drops a file whose token was deleted, and undo brings both back", () => {
    const mounted = mountStaging();
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    const token = mounted.text();
    act(() => {
      mounted.cm().dispatch({
        changes: { from: 0, to: token.length },
        userEvent: "delete",
      });
    });
    expect(trayTitled("shot.png")).toEqual([]);
    act(() => {
      undo(mounted.cm());
    });
    expect(mounted.text()).toBe(token);
    expect(trayTitled("shot.png")).toHaveLength(1);
  });

  it("takes the token out of the text when the file is removed", () => {
    const mounted = mountStaging({ initialValue: "a b" });
    select(mounted, 1);
    pasteFiles(mounted, image("shot.png"));
    fireEvent.click(screen.getByRole("button", { name: "remove shot.png" }));
    expect(mounted.text()).toBe("a b");
    expect(screen.queryByTitle("shot.png")).toBeNull();
  });

  it("uploads only the files the text places, each where its token was", async () => {
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockResolvedValue(stored(813, "kept.png"));
    const mounted = mountStaging({ initialValue: "x y" });
    act(() => {
      mounted.hook().stage([image("gone.png")]);
    });
    act(() => {
      mounted
        .cm()
        .dispatch({ changes: { from: 0, to: mounted.text().length } });
    });
    act(() => {
      mounted.cm().dispatch({ changes: { from: 0, insert: "x y" } });
    });
    select(mounted, 1);
    pasteFiles(mounted, image("kept.png"));

    let sent = "";
    await act(async () => {
      sent = await mounted.hook().resolve(mounted.text(), "p", 1);
    });

    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]?.[2]?.name).toBe("kept.png");
    expect(sent).toBe(`x ![kept.png](${stored(813, "kept.png").url}) y`);
  });

  it("leaves a staged: link it does not know as text", async () => {
    const upload = vi.spyOn(api, "uploadAttachment");
    const mounted = mountStaging({ initialValue: "![x](staged:1-zzzz)" });
    let sent = "";
    await act(async () => {
      sent = await mounted.hook().resolve(mounted.text(), "p", 1);
    });
    expect(sent).toBe("![x](staged:1-zzzz)");
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("an editor that is gone", () => {
  it("has no files placed in it any more", () => {
    let latest: StagedFiles | null = null;
    function Harness({ editing }: { editing: boolean }) {
      const staging = useStagedFiles();
      latest = staging;
      return editing ? <MarkdownEditor staging={staging.editor} /> : null;
    }
    const client = testQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <Harness editing />
      </QueryClientProvider>,
    );
    view.rerender(
      <QueryClientProvider client={client}>
        <Harness editing={false} />
      </QueryClientProvider>,
    );
    const hook = () => latest as StagedFiles;
    let placed = true;
    act(() => {
      placed = hook().stage([image("shot.png")]);
    });
    expect(placed).toBe(false);
    expect(hook().staged).toEqual([]);
  });
});

describe("one file placed in several spots", () => {
  async function placedTwice() {
    const mounted = mountStaging();
    pasteFiles(mounted, image("shot.png"));
    const token = mounted.text().trim();
    act(() => {
      mounted.cm().dispatch({
        changes: { from: token.length + 2, insert: `\n\nagain ${token} ` },
      });
    });
    return { mounted, token };
  }

  it("shows it once in the tray", async () => {
    await placedTwice();
    expect(trayTitled("shot.png")).toHaveLength(1);
  });

  it("keeps it while one spot is left, and × takes every spot", async () => {
    const { mounted, token } = await placedTwice();
    act(() => {
      mounted.cm().dispatch({ changes: { from: 0, to: token.length + 2 } });
    });
    expect(trayTitled("shot.png")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "remove shot.png" }));
    expect(mounted.text()).toBe("\n\nagain");
    expect(trayTitled("shot.png")).toEqual([]);
  });

  it("uploads it once and points every spot at the upload", async () => {
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockResolvedValue(stored(813, "shot.png"));
    const { mounted } = await placedTwice();
    let sent = "";
    await act(async () => {
      sent = await mounted.hook().resolve(mounted.text(), "p", 1);
    });
    const marker = `![shot.png](${stored(813, "shot.png").url})`;
    expect(upload).toHaveBeenCalledOnce();
    expect(sent).toBe(`${marker}\n\nagain ${marker}`);
  });
});

/**
 * `mountStaging` inside the content registry the app mounts at its root,
 * which is what the tray's viewer draws a file with.
 */
function mountStagingInApp(client = testQueryClient()): MountedStaging {
  let latest: StagedFiles | null = null;
  function Harness() {
    const staging = useStagedFiles();
    latest = staging;
    return (
      <>
        <MarkdownEditor staging={staging.editor} />
        <StagedFileTray staged={staging.staged} onRemove={staging.remove} />
      </>
    );
  }
  const view = renderWithClient(<Harness />, client);
  const root = view.container;
  return {
    root,
    hook: () => latest as StagedFiles,
    cm: () => cmView(root),
    text: () => cmGetValue(root),
    unmount: view.unmount,
  };
}

describe("the tray opens what the viewer can show", () => {
  const html = (name: string) =>
    new File([`<p>${name}</p>`], name, { type: "text/html" });

  /** The frame the viewer shows staged `name` in, opened from the tray. */
  async function framed(name: string): Promise<HTMLIFrameElement> {
    fireEvent.click(screen.getByRole("button", { name: `view ${name}` }));
    const dialog = await screen.findByRole("dialog");
    return waitFor(() => {
      const found = dialog.querySelector("iframe");
      expect(found).not.toBeNull();
      return found as HTMLIFrameElement;
    });
  }

  it("frames a staged HTML file opaque even with a user content site (T-873)", async () => {
    // A staged file's object URL is on todou's own origin: with the site's
    // tokens it would run as todou.
    const client = testQueryClient();
    client.setQueryData(versionQuery.queryKey, {
      version: "test",
      usercontent_origin: "https://uc.test",
    });
    const mounted = mountStagingInApp(client);
    act(() => {
      mounted.hook().stage([html("page.html")]);
    });
    const frame = await framed("page.html");
    expect(frame.getAttribute("src")).toMatch(
      new RegExp(`^${PREVIEW_FRAME_PATH}#blob:`),
    );
    expect(frame.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
  });

  it("hands a staged HTML file to its own frame, whenever that asks (T-1080)", async () => {
    const mounted = mountStagingInApp();
    act(() => {
      mounted.hook().stage([html("page.html"), html("other.html")]);
    });
    const frame = await framed("page.html");
    const page = { postMessage: vi.fn() };
    const other = { postMessage: vi.fn() };
    Object.defineProperty(frame, "contentWindow", { value: page });
    const say = (source: unknown, data: unknown) =>
      act(() => {
        const event = new MessageEvent("message", { data });
        Object.defineProperty(event, "source", { value: source });
        window.dispatchEvent(event);
      });

    say(other, PREVIEW_FRAME_READY);
    say(page, { ran: true });
    expect(page.postMessage).not.toHaveBeenCalled();

    // Twice: a page that reloads itself starts from the empty frame again.
    say(page, PREVIEW_FRAME_READY);
    say(page, PREVIEW_FRAME_READY);
    const handed = [{ html: "<p>page.html</p>" }, "*"];
    await waitFor(() =>
      expect(page.postMessage.mock.calls).toEqual([handed, handed]),
    );
    expect(other.postMessage).not.toHaveBeenCalled();

    mounted.unmount();
    say(page, PREVIEW_FRAME_READY);
    await act(async () => {});
    expect(page.postMessage).toHaveBeenCalledTimes(2);
  });

  it("frames each staged page anew as the viewer turns to it", async () => {
    // One frame whose address changed after the `#` alone would not load
    // again, and would go on waiting for a file already handed over.
    const mounted = mountStagingInApp();
    act(() => {
      mounted.hook().stage([html("page.html"), html("other.html")]);
    });
    const first = await framed("page.html");
    fireEvent.click(screen.getByRole("button", { name: "Next attachment" }));
    await waitFor(() => {
      const second = screen.getByRole("dialog").querySelector("iframe");
      expect(second?.title).toBe("other.html");
      expect(second).not.toBe(first);
    });
  });

  it("frames a PDF at its own URL, and not at the page a new tab shows it on (T-1083)", async () => {
    const mounted = mountStagingInApp();
    act(() => {
      mounted
        .hook()
        .stage([new File(["%PDF"], "a.pdf", { type: "application/pdf" })]);
    });
    fireEvent.click(screen.getByRole("button", { name: "view a.pdf" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.querySelector("iframe")).not.toBeNull());
    const [[url]] = [...stagedFiles] as [[string, File]];
    expect(dialog.querySelector("iframe")?.getAttribute("src")).toBe(url);
  });

  it("opens an image thumbnail on its own object URL", async () => {
    const mounted = mountStagingInApp();
    pasteFiles(mounted, image("shot.png"));
    const thumbnail = screen.getByRole("img") as HTMLImageElement;
    fireEvent.click(screen.getByRole("button", { name: "view shot.png" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("shot.png");
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole("img")
          .some((img) => img.getAttribute("src") === thumbnail.src),
      ).toBe(true),
    );
  });

  it("pages between every viewable file, and offers none for an archive", async () => {
    const mounted = mountStagingInApp();
    act(() => {
      mounted
        .hook()
        .stage([
          image("shot.png"),
          new File(["# notes"], "notes.md", { type: "text/markdown" }),
          new File(["PK"], "bundle.zip", { type: "application/zip" }),
        ]);
    });
    expect(
      screen.queryByRole("button", { name: "view bundle.zip" }),
    ).toBeNull();
    expect(trayTitled("bundle.zip")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "view notes.md" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("2 / 2")).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Next attachment" }),
    );
    expect(within(dialog).getByText("1 / 2")).toBeTruthy();
    expect(within(dialog).getByRole("heading").textContent).toBe("shot.png");
  });

  it("opens a staged file in a new tab on the page that frames it (T-1080)", async () => {
    const mounted = mountStagingInApp();
    act(() => {
      mounted
        .hook()
        .stage([
          html("a & b.html"),
          image("shot.png"),
          new File(["<x/>"], "transform.xsl", { type: "text/xsl" }),
        ]);
    });
    fireEvent.click(screen.getByRole("button", { name: "view a & b.html" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "Download" })).toBeTruthy();

    const urlOf = (name: string) =>
      [...stagedFiles].find(([, file]) => file.name === name)?.[0];
    for (const name of ["a & b.html", "shot.png", "transform.xsl"]) {
      expect(within(dialog).getByRole("heading").textContent).toBe(name);
      const { pathname, hash } = within(dialog).getByRole("link", {
        name: "Open in new tab",
      }) as HTMLAnchorElement;
      // The object URL bare would run the file as todou's own page.
      expect(pathname).toBe("/staged-file");
      expect(readStagedTab(hash)).toMatchObject({ name, url: urlOf(name) });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Next attachment" }),
      );
    }
  });

  it("ignores a tray item dragged in from another tab", () => {
    const mounted = mountStaging({ initialValue: "text" });
    const event = trayDrop({
      [STAGED_FILE_TYPE]: JSON.stringify({
        page: "another-tab",
        key: "1-zzzz",
      }),
    });
    act(() => {
      mounted.cm().contentDOM.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(mounted.text()).toBe("text");
  });

  it("places its own tray item once more where it is dropped", () => {
    const mounted = mountStaging();
    pasteFiles(mounted, image("shot.png"));
    const token = mounted.text();
    const data = dragOut(screen.getByRole("button", { name: "view shot.png" }));
    act(() => {
      mounted.cm().contentDOM.dispatchEvent(trayDrop(data));
    });
    // happy-dom's drop point is 0: in front of the first, with spaces of
    // its own like any file placed.
    expect(mounted.text()).toBe(`${token}${token}`);
    expect(trayTitled("shot.png")).toHaveLength(1);
  });

  it("re-drops its own tray item past code, not inside it", () => {
    const mounted = mountStaging({ initialValue: "see `code` here" });
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    const token = mounted.hook().staged[0]?.token ?? "";
    expect(mounted.text()).toBe(`see \`code\` here ${token} `);
    const data = dragOut(screen.getByRole("button", { name: "view shot.png" }));
    // Dropped between `co` and `de`.
    vi.spyOn(mounted.cm(), "posAtCoords").mockReturnValue("see `co".length);
    act(() => {
      mounted.cm().contentDOM.dispatchEvent(trayDrop(data));
    });
    expect(mounted.text()).toBe(`see \`code\` ${token}  here ${token} `);
  });

  it("takes over a file dragged in from another editor on the page", () => {
    const from = mountStaging();
    const to = mountStaging();
    const file = image("shot.png");
    act(() => {
      from.hook().stage([file]);
    });
    const data = dragOut(screen.getByRole("button", { name: "view shot.png" }));
    act(() => {
      to.cm().contentDOM.dispatchEvent(trayDrop(data));
    });
    expect(to.hook().staged.map((item) => item.file)).toEqual([file]);
    expect(to.hook().staged[0]?.key).not.toBe(from.hook().staged[0]?.key);
    expect(to.text()).toBe(` ${to.hook().staged[0]?.token} `);
  });

  it("drags a thumbnail out as its page and number, with no text", () => {
    const mounted = mountStaging();
    pasteFiles(mounted, image("shot.png"));
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      effectAllowed: "all",
    };
    // Dispatched by hand: fireEvent copies a dataTransfer into a read-only
    // one, which would hide what the handler writes to effectAllowed.
    const event = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    act(() => {
      screen
        .getByRole("button", { name: "view shot.png" })
        .dispatchEvent(event);
    });
    expect([...data.keys()]).toEqual([STAGED_FILE_TYPE]);
    expect(JSON.parse(data.get(STAGED_FILE_TYPE) ?? "")).toEqual({
      page: expect.any(String),
      key: mounted.hook().staged[0]?.key,
    });
    expect(dataTransfer.effectAllowed).toBe("copy");
  });
});

/**
 * Every object URL made and revoked from here on, by URL. A revoked URL
 * that is still made use of is one the tray let go too early; one made and
 * never revoked is a leak.
 */
function objectUrlBook() {
  const made: string[] = [];
  const revoked: string[] = [];
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const url = create(blob);
    made.push(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
    revoke(url);
  });
  return { made, revoked };
}

const sorted = (urls: string[]) => [...urls].sort();

describe("the tray's object URLs", () => {
  const html = () =>
    new File(["<p>hi</p>"], "page.html", { type: "text/html" });

  it("revokes each one once when its file is taken out", () => {
    const book = objectUrlBook();
    const mounted = mountStaging();
    act(() => {
      mounted.hook().stage([image("shot.png"), html()]);
    });
    // Each file's preview, and the thumbnail the editor's chip makes of the
    // image (orzui UI-362).
    expect(book.made).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "remove page.html" }));
    expect(book.revoked).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "remove shot.png" }));
    expect(sorted(book.revoked)).toEqual(sorted(book.made));
  });

  it("revokes them once the sent files are cleared", () => {
    const book = objectUrlBook();
    const mounted = mountStaging();
    act(() => {
      mounted.hook().stage([image("shot.png"), html()]);
    });
    act(() => {
      mounted
        .cm()
        .dispatch({ changes: { from: 0, to: mounted.text().length } });
      mounted.hook().clear();
    });
    expect(book.made).toHaveLength(3);
    expect(sorted(book.revoked)).toEqual(sorted(book.made));
  });

  it("revokes them when the tray goes", () => {
    const book = objectUrlBook();
    const mounted = mountStaging();
    act(() => {
      mounted.hook().stage([image("shot.png"), html()]);
    });
    expect(stagedFiles.size).toBe(2);
    mounted.unmount();
    expect(book.made).toHaveLength(3);
    expect(sorted(book.revoked)).toEqual(sorted(book.made));
    expect(stagedFiles.size).toBe(0);
  });

  it("draws an image as its thumbnail from the first frame", () => {
    const mounted = mountStaging();
    const observer = new MutationObserver(() => {});
    observer.observe(mounted.root, { childList: true, subtree: true });
    act(() => {
      mounted.hook().stage([image("shot.png")]);
    });
    // Whatever stood for the file at any point: a face drawn and then
    // replaced is still whole inside the node that was taken out.
    const faces = new Set<Element>();
    for (const record of observer.takeRecords()) {
      // The tray's faces: the editor draws a chip of its own for the file
      // (orzui UI-362).
      if ((record.target as Element).closest?.(".cm-editor")) continue;
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (!(node instanceof Element)) continue;
        if (node.matches('[title="shot.png"]')) faces.add(node);
        for (const face of node.querySelectorAll('[title="shot.png"]')) {
          faces.add(face);
        }
      }
    }
    observer.disconnect();
    expect([...faces].map((face) => face.tagName)).toEqual(["IMG"]);
  });

  it("greys the button that takes a file out while a send uploads", async () => {
    renderWithClient(
      <StagedFileTray
        staged={[
          {
            key: "1-abcd",
            file: image("shot.png"),
            token: "staged:1-abcd",
            renamed: false,
          },
        ]}
        onRemove={() => undefined}
        disabled
      />,
    );
    const { on } = await todouLook({ orz: ["button"] });
    const remove = screen.getByRole("button", { name: "remove shot.png" });
    expect(remove).toHaveProperty("disabled", true);
    expect(on(remove).color).toContain("var(--orz-muted-foreground)");
  });

  it("shows no revoked URL under StrictMode, and leaves none behind", async () => {
    const book = objectUrlBook();
    let latest: StagedFiles | null = null;
    function Harness({ tray }: { tray: boolean }) {
      const staging = useStagedFiles();
      latest = staging;
      return (
        <>
          <MarkdownEditor staging={staging.editor} />
          {tray && (
            <StagedFileTray staged={staging.staged} onRemove={staging.remove} />
          )}
        </>
      );
    }
    const client = testQueryClient();
    const at = (tray: boolean) => (
      <StrictMode>
        <QueryClientProvider client={client}>
          <Harness tray={tray} />
        </QueryClientProvider>
      </StrictMode>
    );
    const view = render(at(false));
    act(() => {
      (latest as StagedFiles | null)?.stage([image("shot.png")]);
    });
    // A tray mounted with a file in it, whose effects StrictMode runs twice:
    // the first cleanup revokes what the first render made, and the tray has
    // to draw anew.
    view.rerender(at(true));
    await waitFor(() => {
      const src = screen.getByRole("img").getAttribute("src") ?? "";
      expect(book.made).toContain(src);
      expect(book.revoked).not.toContain(src);
    });
    view.unmount();
    expect(sorted(book.revoked)).toEqual(sorted(book.made));
  });
});

describe("withdrawing an upload", () => {
  async function sentOnce(issueNumber: number | null) {
    vi.spyOn(api, "uploadAttachment").mockResolvedValue(stored(813, "a.png"));
    const remove = vi.spyOn(api, "deleteAttachment").mockResolvedValue();
    const client = testQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    let latest: StagedFiles | null = null;
    function Harness() {
      const staging = useStagedFiles();
      latest = staging;
      return (
        <>
          <MarkdownEditor staging={staging.editor} />
          <StagedFileTray staged={staging.staged} onRemove={staging.remove} />
        </>
      );
    }
    render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
    const hook = () => latest as StagedFiles;
    act(() => {
      hook().stage([image("a.png")]);
    });
    await act(async () => {
      await hook().resolve(cmGetValue(document.body), "p", issueNumber);
    });
    invalidate.mockClear();
    return { remove, invalidate };
  }

  it("deletes the draft and refreshes its card's attachments", async () => {
    const { remove, invalidate } = await sentOnce(1);
    fireEvent.click(screen.getByRole("button", { name: "remove a.png" }));
    expect(remove).toHaveBeenCalledWith("p", 813);
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["attachments", "p", 1],
      }),
    );
  });

  it("refreshes nothing for a card that does not exist yet", async () => {
    const { remove, invalidate } = await sentOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "remove a.png" }));
    expect(remove).toHaveBeenCalledWith("p", 813);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(invalidate).not.toHaveBeenCalled();
  });
});

/** What dragging `element` out of a tray puts in its dataTransfer. */
function dragOut(element: Element): Record<string, string> {
  const data: Record<string, string> = {};
  const event = new Event("dragstart", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      setData: (type: string, value: string) => {
        data[type] = value;
      },
      effectAllowed: "all",
    },
  });
  act(() => {
    element.dispatchEvent(event);
  });
  return data;
}

/** A drop carrying `data` and no files. */
function trayDrop(data: Record<string, string>): Event {
  const event = new MouseEvent("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: Object.keys(data),
      files: [],
      getData: (type: string) => data[type] ?? "",
    },
  });
  return event;
}
