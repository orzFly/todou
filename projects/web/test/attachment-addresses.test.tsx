/**
 * Which address each use of an attachment reaches for (T-937): an embed loads
 * `/view` where the browser draws the type itself, Download saves from
 * `/download`, a script reads `/raw`, and a link opens `/view` where a tab
 * shows the file. Where the page knows no type, the address's name decides.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Attachment,
  DeletedAttachment,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
} from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachmentsQuery,
  deletedAttachmentsQuery,
} from "../src/api/attachments.ts";
import { projectsQuery, versionQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { parseViewerSearch } from "../src/lib/viewer-history.ts";
import { AppContent, testQueryClient } from "./render.tsx";

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre>
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  MultiFileDiff: () => null,
}));

const uploader = {
  id: 1,
  login: "bot-one",
  display_name: "bot-one",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

const MAIL = [
  "From: alice@example.com",
  "To: user@example.com",
  "Subject: Hello mail",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "mail body",
  "",
].join("\r\n");
const NOTES = "# Notes heading";

/** An address on project `a`, as a body writes one. */
const at = (id: number, variant: string, name: string) =>
  `/api/projects/a/attachments/${id}/${variant}/${name}`;

const file = (
  id: number,
  filename: string,
  content_type: string,
): Attachment => ({
  id,
  filename,
  content_type,
  size: 64,
  url: at(id, "download", filename),
  uploader,
  created_at: "2026-09-01T00:00:00Z",
  aliases: [],
});

/** This card's files. */
const FILES = [
  file(1, "a.png", "image/png"),
  file(2, "d.svg", "image/svg+xml"),
  file(3, "g.png", "application/octet-stream"),
  file(4, "clip.mp4", "video/mp4"),
  file(5, "x.zip", "application/zip"),
  file(6, "m.eml", "message/rfc822"),
  file(7, "n.txt", "text/plain"),
  file(9, "p.pdf", "application/pdf"),
  // As the CLI stored every file once: no renderer frames it, and a tab saves it.
  file(10, "old.pdf", "application/octet-stream"),
  file(11, "page.html", "text/html"),
  file(12, "logs.tar.gz", "application/gzip"),
];

/** The bytes any address of a file answers with, by the file's name. */
const BYTES: Record<string, string> = {
  "m.eml": MAIL,
  "n.txt": "plain text\n",
  "t.md": NOTES,
};

const CARD = "/projects/a/issues/7";

const config: ReferenceConfig = {
  format: { prefix: null, history: [] },
  autolinks: [],
};

const DIRECTORY: ReferenceDirectory = { entries: [], contested: [] };

let requested: string[] = [];

/** The attachment addresses fetched whose name is `name`. */
const fetchedOf = (name: string) =>
  requested.filter((url) => url.endsWith(`/${name}`));

beforeEach(() => {
  requested = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, "http://localhost").pathname;
      // The card's list, where a test has it still on its way.
      if (path.endsWith("/attachments")) return new Promise<never>(() => {});
      if (!path.includes("/attachments/")) {
        return new Response("", { status: 404 });
      }
      requested.push(path);
      const name = path.slice(path.lastIndexOf("/") + 1);
      const text = BYTES[name];
      return text === undefined
        ? new Response("", { status: 404 })
        : new Response(text, { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(
  markdown: string,
  {
    onCard = true,
    deleted = [] as DeletedAttachment[],
    /** Whether the card's list has come. */
    listed = true,
  } = {},
) {
  const client = testQueryClient();
  client.setQueryData(referenceDirectoryQuery.queryKey, DIRECTORY);
  client.setQueryData(projectsQuery.queryKey, [
    {
      id: 1,
      slug: "a",
      name: "a",
      description: "",
      created_at: "2026-01-01T00:00:00.000Z",
    } satisfies Project,
  ]);
  client.setQueryData(referenceConfigQuery("a").queryKey, config);
  if (listed) client.setQueryData(attachmentsQuery("a", 7).queryKey, FILES);
  client.setQueryData(deletedAttachmentsQuery("a", 7).queryKey, deleted);
  client.setQueryData(versionQuery.queryKey, { version: "test" });

  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const issueRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug/issues/$number",
    validateSearch: parseViewerSearch,
    component: () =>
      onCard ? (
        <CardAttachmentViewer slug="a" issueNumber={7}>
          <MarkdownView source={null} slug="a" issueNumber={7}>
            {markdown}
          </MarkdownView>
        </CardAttachmentViewer>
      ) : (
        <MarkdownView source={null} slug="a">
          {markdown}
        </MarkdownView>
      ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([issueRoute]),
    history: createMemoryHistory({ initialEntries: [CARD] }),
  });
  render(
    <AppContent>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppContent>,
  );
}

const href = (el: Element | null | undefined) => el?.getAttribute("href");
const src = (el: Element | null | undefined) => el?.getAttribute("src");

const image = (alt: string) =>
  waitFor(() => {
    const found = document.querySelector(`img[alt="${alt}"]`);
    expect(found).not.toBeNull();
    return found as HTMLImageElement;
  });

/** The card a body draws around the embed of `name`. */
const cardOf = (name: string) =>
  waitFor(() => {
    const found = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot=content-frame], [data-slot=video-player]",
      ),
    ].find((frame) => frame.textContent?.includes(name));
    expect(found).toBeDefined();
    return found as HTMLElement;
  });

/** The link whose text is `text`, outside any Download button. */
const linkNamed = (scope: ParentNode, text: string) =>
  waitFor(() => {
    const found = [...scope.querySelectorAll("a[href]")].find(
      (a) => a.textContent?.trim() === text && !a.hasAttribute("download"),
    );
    expect(found).toBeDefined();
    return found as HTMLAnchorElement;
  });

const downloadIn = (scope: ParentNode) =>
  waitFor(() => {
    const found = scope.querySelector("a[download]");
    expect(found).not.toBeNull();
    return found as HTMLAnchorElement;
  });

const mediaIn = (scope: ParentNode, tag: "video" | "audio") =>
  waitFor(() => {
    const found = scope.querySelector(tag);
    expect(found).not.toBeNull();
    return found as HTMLMediaElement;
  });

describe("this card's files (T-937)", () => {
  it("embeds an image from /view and links it there", async () => {
    mount(`![a.png](${at(1, "download", "a.png")})`);
    const img = await image("a.png");
    expect(src(img)).toBe(at(1, "view", "a.png"));
    expect(href(img.closest("a"))).toBe(at(1, "view", "a.png"));
  });

  it("embeds an SVG from /download and links it to /view", async () => {
    mount(`![d.svg](${at(2, "view", "d.svg")})`);
    const img = await image("d.svg");
    await waitFor(() => expect(src(img)).toBe(at(2, "download", "d.svg")));
    expect(href(img.closest("a"))).toBe(at(2, "view", "d.svg"));
  });

  it("keeps an image stored under a generic type on /download", async () => {
    mount(`![g.png](${at(3, "view", "g.png")})`);
    const img = await image("g.png");
    await waitFor(() => expect(src(img)).toBe(at(3, "download", "g.png")));
    expect(href(img.closest("a"))).toBe(at(3, "download", "g.png"));
  });

  it("plays a video from /view, links it there and saves it from /download", async () => {
    mount(`![clip.mp4](${at(4, "download", "clip.mp4")})`);
    const box = await cardOf("clip.mp4");
    const video = await mediaIn(box, "video");
    expect(src(video)).toBe(at(4, "view", "clip.mp4"));
    expect(href(await linkNamed(box, "clip.mp4"))).toBe(
      at(4, "view", "clip.mp4"),
    );
    expect(href(await downloadIn(box))).toBe(at(4, "download", "clip.mp4"));
  });

  it("links a file no tab shows to /download", async () => {
    mount(`[x.zip](${at(5, "view", "x.zip")})`);
    await waitFor(() =>
      expect(
        href(
          [...document.querySelectorAll("a[href]")].find((a) =>
            a.textContent?.includes("x.zip"),
          ),
        ),
      ).toBe(at(5, "download", "x.zip")),
    );
  });

  it("reads a message from /raw and saves it from /download", async () => {
    mount(`![m.eml](${at(6, "view", "m.eml")})`);
    const box = await cardOf("m.eml");
    await waitFor(() => expect(box.textContent).toContain("Hello mail"));
    expect(fetchedOf("m.eml")).toEqual([at(6, "raw", "m.eml")]);
    expect(href(await downloadIn(box))).toBe(at(6, "download", "m.eml"));
  });

  it("saves a text file from /download", async () => {
    mount(`![n.txt](${at(7, "view", "n.txt")})`);
    const box = await cardOf("n.txt");
    expect(href(await downloadIn(box))).toBe(at(7, "download", "n.txt"));
  });

  it("shows an image in the viewer from /view, with Download and a tab beside it", async () => {
    mount(`![a.png](${at(1, "download", "a.png")})`);
    fireEvent.click(await image("a.png"));
    const dialog = await screen.findByRole("dialog");
    const img = await waitFor(() => {
      const found = dialog.querySelector("img");
      expect(found).not.toBeNull();
      return found as HTMLImageElement;
    });
    expect(src(img)).toBe(at(1, "view", "a.png"));
    expect(href(await downloadIn(dialog))).toBe(at(1, "download", "a.png"));
    expect(
      href(within(dialog).getByRole("link", { name: "Open in new tab" })),
    ).toBe(at(1, "view", "a.png"));
  });

  it("plays a video in the viewer from /view, with a tab beside Download", async () => {
    mount(`![clip.mp4](${at(4, "download", "clip.mp4")})`);
    const box = await cardOf("clip.mp4");
    fireEvent.click(within(box).getByLabelText("Open in the viewer"));
    const dialog = await screen.findByRole("dialog");
    expect(src(await mediaIn(dialog, "video"))).toBe(at(4, "view", "clip.mp4"));
    expect(href(await downloadIn(dialog))).toBe(at(4, "download", "clip.mp4"));
    expect(
      href(within(dialog).getByRole("link", { name: "Open in new tab" })),
    ).toBe(at(4, "view", "clip.mp4"));
  });
});

describe("the download at the end of a file's link (T-1214)", () => {
  const saveOf = (name: string) =>
    screen.findByRole("link", { name: `Download ${name}` });

  it.each([
    [1, "a.png"],
    [7, "n.txt"],
    [9, "p.pdf"],
  ])("%i, %s: the name goes to /view, the icon saves it", async (id, name) => {
    mount(`See [the file](${at(id, "view", name)}), and more.`);
    const save = await saveOf(name);
    expect(href(save)).toBe(at(id, "download", name));
    expect(save.getAttribute("download")).toBe(name);
    expect(href(await linkNamed(document, "the file"))).toBe(
      at(id, "view", name),
    );
  });

  // What a press on the name does is orz's to decide, and whether the icon is
  // there is ours: the two have to say the same of every file.
  it.each(FILES.map(({ id, filename }) => [id, filename] as const))(
    "%i, %s: it is there if a press on the name opens the file, and only then",
    async (id, name) => {
      mount(`See [the file](${at(id, "download", name)}), and more.`);
      const link = await linkNamed(document, "the file");
      const saves = document.querySelector("a[download]") !== null;
      let left = true;
      window.addEventListener(
        "click",
        (event) => {
          left = !event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      fireEvent.click(link);
      expect(saves).toBe(!left);
      if (saves) await screen.findByRole("dialog");
      else expect(href(link)).toBe(at(id, "download", name));
    },
  );

  it("is there for some of them and not for others", async () => {
    mount(FILES.map((f) => `- [${f.filename}](${f.url})`).join("\n"));
    await saveOf("n.txt");
    const without = FILES.map((f) => f.filename).filter(
      (name) => !screen.queryByRole("link", { name: `Download ${name}` }),
    );
    expect(without).toEqual(["x.zip", "old.pdf", "logs.tar.gz"]);
  });

  it("goes by the name until the card's list has come, so that no word is moved by it", async () => {
    mount(
      ["a.png", "p.pdf", "page.html", "n.txt", "x.zip"]
        .map((name, i) => `- [${name}](${at(i + 20, "download", name)})`)
        .join("\n"),
      { listed: false },
    );
    await saveOf("a.png");
    for (const name of ["p.pdf", "page.html", "n.txt"]) await saveOf(name);
    expect(document.querySelectorAll("a[download]")).toHaveLength(4);
  });

  it("opens nothing, where the name opens the viewer", async () => {
    mount(`[n.txt](${at(7, "download", "n.txt")})`);
    const save = await saveOf("n.txt");
    save.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(save);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(await linkNamed(document, "n.txt"));
    await screen.findByRole("dialog");
  });

  it("is not beside an embed that is drawn as a link, and saved by it", async () => {
    mount(`![x.zip](${at(5, "download", "x.zip")})`);
    expect(href(await linkNamed(document, "x.zip"))).toBe(
      at(5, "download", "x.zip"),
    );
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("is not there for a file that was deleted", async () => {
    mount(`[old.txt](${at(8, "download", "old.txt")})`, {
      deleted: [
        {
          id: 8,
          filename: "old.txt",
          deleted_by: uploader,
          deleted_at: "2026-09-02T00:00:00Z",
        },
      ],
    });
    await waitFor(() =>
      expect(document.querySelector("[data-attachment-deleted]")).toBeTruthy(),
    );
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("adds no words to the text", async () => {
    mount(`See [n.txt](${at(7, "download", "n.txt")}), and more.`);
    await saveOf("n.txt");
    expect(document.querySelector(".orz-markdown")?.textContent).toBe(
      "See n.txt, and more.",
    );
  });
});

describe("files on another card of the project, type unknown (T-937)", () => {
  it("embeds by the name in the address", async () => {
    mount(
      [
        `![p.png](${at(21, "download", "p.png")})`,
        `![q.svg](${at(22, "view", "q.svg")})`,
        `![w.webm](${at(23, "download", "w.webm")})`,
      ].join("\n\n"),
    );
    await waitFor(async () =>
      expect(src(await image("p.png"))).toBe(at(21, "view", "p.png")),
    );
    await waitFor(async () =>
      expect(src(await image("q.svg"))).toBe(at(22, "download", "q.svg")),
    );
    const box = await cardOf("w.webm");
    expect(src(await mediaIn(box, "video"))).toBe(at(23, "view", "w.webm"));
  });

  it("links by the name in the address", async () => {
    mount(
      [
        `[r.txt](${at(24, "download", "r.txt")})`,
        `[s.zip](${at(25, "view", "s.zip")})`,
      ].join("\n\n"),
    );
    const linkTo = (name: string) =>
      [...document.querySelectorAll("a[href]")].find((a) =>
        a.textContent?.includes(name),
      );
    await waitFor(() => {
      expect(href(linkTo("r.txt"))).toBe(at(24, "view", "r.txt"));
      expect(href(linkTo("s.zip"))).toBe(at(25, "download", "s.zip"));
    });
  });

  it("reads a text file of unknown size from /raw once asked to", async () => {
    mount(`![t.md](${at(26, "download", "t.md")})`);
    const box = await cardOf("t.md");
    fireEvent.click(
      await waitFor(() =>
        within(box).getByRole("button", { name: "Preview anyway" }),
      ),
    );
    await waitFor(() => expect(box.textContent).toContain("Notes heading"));
    expect(fetchedOf("t.md")).toEqual([at(26, "raw", "t.md")]);
  });
});

describe("addresses no card looks up (T-937)", () => {
  it("embeds and links by name off a card", async () => {
    mount(
      [
        `![a.png](${at(1, "download", "a.png")})`,
        `![d.svg](${at(2, "view", "d.svg")})`,
        `![n.txt](${at(7, "download", "n.txt")})`,
        `[x.zip](${at(5, "view", "x.zip")})`,
        `[w.webm](${at(23, "download", "w.webm")})`,
      ].join("\n\n"),
      { onCard: false },
    );
    expect(src(await image("a.png"))).toBe(at(1, "view", "a.png"));
    expect(src(await image("d.svg"))).toBe(at(2, "download", "d.svg"));
    expect(href(await linkNamed(document, "n.txt"))).toBe(
      at(7, "view", "n.txt"),
    );
    expect(href(await linkNamed(document, "x.zip"))).toBe(
      at(5, "download", "x.zip"),
    );
    expect(href(await linkNamed(document, "w.webm"))).toBe(
      at(23, "view", "w.webm"),
    );
  });

  it("embeds another project's image by name on a card", async () => {
    mount("![u.png](/api/projects/b/attachments/9/download/u.png)");
    await waitFor(async () =>
      expect(src(await image("u.png"))).toBe(
        "/api/projects/b/attachments/9/view/u.png",
      ),
    );
  });
});
