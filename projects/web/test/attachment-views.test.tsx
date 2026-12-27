/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there, and log the refused connection.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import { resolveObjectURL } from "node:buffer";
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
import {
  type Attachment,
  type Project,
  type ReferenceConfig,
  type ReferenceDirectory,
  USERCONTENT_SANDBOX,
  type VersionInfo,
} from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachmentsQuery,
  attachmentTextQuery,
  deletedAttachmentsQuery,
} from "../src/api/attachments.ts";
import { projectsQuery, versionQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { readMailPart } from "../src/lib/mail-part.ts";
import { parseViewerSearch } from "../src/lib/viewer-history.ts";
import { AppContent, testQueryClient } from "./render.tsx";

// The code view's real pierre CodeView is lazy and paints into a shadow root,
// where no query reaches the text.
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

const PAGE_HTML = "<p>page body</p>";
const OLD_HTML = "<p>old body</p>";
const MAIL = [
  "From: alice@example.com",
  "To: user@example.com",
  "Subject: Hello mail",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "mail body",
  "",
].join("\r\n");
const MAIL_WITH_PAGE = [
  "From: alice@example.com",
  "To: user@example.com",
  "Subject: Hello part",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "mail body",
  "--b",
  'Content-Type: text/html; name="part.html"',
  'Content-Disposition: attachment; filename="part.html"',
  "",
  '<link rel="preconnect" href="https://pics.example/">',
  "<p>part body é</p>",
  '<img srcset="https://pics.example/a.png 1x" src="https://pics.example/a.png">',
  "--b--",
  "",
].join("\r\n");
/** Each type a part may be sent as, and whether the viewer draws it. */
const PARTS: readonly (readonly [mime: string, drawn?: false])[] = [
  ["text/html"],
  ["application/xhtml+xml"],
  ["image/svg+xml"],
  ["text/xml"],
  ["application/rss+xml"],
  ["text/plain"],
  ["message/rfc822"],
  ["application/pdf"],
  ["application/json"],
  ["image/png"],
  ["image/vnd.microsoft.icon"],
  ["audio/mpeg"],
  ["video/mp4"],
  ["application/zip", false],
  ["x-odd/thing", false],
  ["*/*", false],
];
const MAIL_OF_PARTS = [
  "From: alice@example.com",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "mail body",
  ...PARTS.flatMap(([mime], i) => [
    "--b",
    `Content-Type: ${mime}; name="part-${i}"`,
    `Content-Disposition: attachment; filename="part-${i}"`,
    "Content-Transfer-Encoding: base64",
    "",
    btoa(`text ${i}`),
  ]),
  "--b--",
  "",
].join("\r\n");
const JSON_TEXT = '{"answer": 42}';
const NOTES = "# Notes heading";

const file = (
  id: number,
  filename: string,
  content_type: string,
  text: string,
): Attachment & { text: string } => ({
  id,
  filename,
  content_type,
  size: text.length,
  url: `/api/projects/a/attachments/${id}/download/${filename}`,
  uploader,
  created_at: "2026-09-01T00:00:00Z",
  aliases: [],
  text,
});

const SIZED = {
  ...file(9, "sized.png", "image/png", "png"),
  dimensions: { width: 1280, height: 800 },
};
const UNSIZED = file(10, "unsized.png", "image/png", "png");

const FILES = [
  file(3, "page.html", "text/html", PAGE_HTML),
  file(4, "old.html", "application/octet-stream", OLD_HTML),
  file(5, "mail.eml", "message/rfc822", MAIL),
  file(6, "data.json", "application/json", JSON_TEXT),
  file(7, "part.eml", "message/rfc822", MAIL_WITH_PAGE),
  file(8, "notes.md", "text/markdown", NOTES),
  file(11, "parts.eml", "message/rfc822", MAIL_OF_PARTS),
  SIZED,
  UNSIZED,
];

const CARD = "/projects/a/issues/7";

const config: ReferenceConfig = {
  format: { prefix: null, history: [] },
  autolinks: [],
};

const DIRECTORY: ReferenceDirectory = { entries: [], contested: [] };

/** The embed of the card file named `name`, as a body writes it. */
const embed = (name: string) => {
  const one = FILES.find((f) => f.filename === name);
  if (one === undefined) throw new Error(name);
  return `![${name}](${one.url})`;
};

function mount({
  markdown = "",
  at = CARD,
  version = { version: "test" },
}: {
  markdown?: string;
  at?: string;
  /** `null` leaves `/api/version` unanswered. */
  version?: VersionInfo | null;
} = {}) {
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
  client.setQueryData(
    attachmentsQuery("a", 7).queryKey,
    FILES.map(({ text: _, ...attachment }) => attachment),
  );
  client.setQueryData(deletedAttachmentsQuery("a", 7).queryKey, []);
  for (const one of FILES) {
    client.setQueryData(attachmentTextQuery(one.url).queryKey, one.text);
  }
  client.setQueryData(
    attachmentTextQuery("/api/projects/a/attachments/31/download/page.html")
      .queryKey,
    PAGE_HTML,
  );
  if (version !== null) client.setQueryData(versionQuery.queryKey, version);

  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const issueRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug/issues/$number",
    validateSearch: parseViewerSearch,
    component: () => (
      <CardAttachmentViewer slug="a" issueNumber={7}>
        <MarkdownView source={null} slug="a" issueNumber={7}>
          {markdown}
        </MarkdownView>
      </CardAttachmentViewer>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([issueRoute]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  render(
    <AppContent>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppContent>,
  );
}

/**
 * The mail renderer reads the message's bytes itself, off its /raw address
 * (T-937); every use of a file answers with them here. A part of a mail has
 * an object URL, which Node answers.
 */
function serveFiles() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const part = resolveObjectURL(String(input));
      if (part !== undefined) return new Response(await part.arrayBuffer());
      const url = (
        input instanceof Request ? input.url : String(input)
      ).replace(/\/(?:view|raw)\/([^/]*)$/, "/download/$1");
      const one = FILES.find((f) => url.endsWith(f.url));
      return one === undefined
        ? new Response("", { status: 404 })
        : new Response(one.text, { status: 200 });
    }),
  );
}

beforeEach(serveFiles);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The card a body draws around its one embed. */
const card = () =>
  waitFor(() => {
    const open = screen.getByLabelText("Open in the viewer");
    const frame = open.closest("[data-slot=content-frame]");
    expect(frame).not.toBeNull();
    return frame as HTMLElement;
  });

const frameIn = (scope: HTMLElement) =>
  waitFor(() => {
    const found = scope.querySelector("iframe");
    expect(found).not.toBeNull();
    return found as HTMLIFrameElement;
  });

const sourceToggle = (scope: HTMLElement) =>
  within(scope).getByRole("button", { name: "Source" });

const pageText = () => document.body.textContent ?? "";

const titleBar = (dialog: HTMLElement) => {
  const bar = dialog.querySelector<HTMLElement>("[data-slot=dialog-title-bar]");
  expect(bar).not.toBeNull();
  return bar as HTMLElement;
};

/** The attributes T-652 §4 allows an attachment frame, under the opaque sandbox. */
function expectOpaquePageFrame(frame: HTMLIFrameElement, id: number) {
  expect(frame.getAttribute("src")).toBe(
    `/api/projects/a/attachments/${id}/view/page.html`,
  );
  expect(frame.getAttribute("sandbox")).toBe(
    "allow-scripts allow-forms allow-downloads",
  );
  expect(frame.hasAttribute("allow")).toBe(false);
  expect(frame.hasAttribute("allowfullscreen")).toBe(false);
}

describe("an image in a body (T-1022)", () => {
  const image = (alt: string) =>
    waitFor(() => {
      const found = document.querySelector<HTMLImageElement>(
        `.orz-markdown img[alt="${alt}"]`,
      );
      expect(found).not.toBeNull();
      return found as HTMLImageElement;
    });
  const held = (img: HTMLImageElement) =>
    ["width", "height", "loading"].map((name) => img.getAttribute(name));

  it("holds its place and waits to be scrolled near where its size is known", async () => {
    mount({ markdown: embed("sized.png") });
    const img = await image("sized.png");
    expect(img.getAttribute("src")).toBe(
      "/api/projects/a/attachments/9/view/sized.png",
    );
    expect(held(img)).toEqual(["1280", "800", "lazy"]);
  });

  // Loading late with no place held, it would push away what is being read.
  // One from elsewhere is held to the same in external-image.test.tsx.
  it("loads at once, holding nothing, when it was not measured", async () => {
    mount({ markdown: embed("unsized.png") });
    expect(held(await image("unsized.png"))).toEqual([null, null, null]);
  });
});

describe("an HTML file embedded in a body (T-843)", () => {
  it("is the page itself, framed as T-652 allows", async () => {
    mount({ markdown: embed("page.html") });
    const frame = await frameIn(await card());
    expectOpaquePageFrame(frame, 3);
    expect(frame.getAttribute("loading")).toBe("lazy");
    expect(pageText()).not.toContain(PAGE_HTML);
  });

  it("switches to its source and back", async () => {
    mount({ markdown: embed("page.html") });
    const box = await card();
    await frameIn(box);
    fireEvent.click(sourceToggle(box));
    await waitFor(() => expect(pageText()).toContain(PAGE_HTML));
    expect(box.querySelector("iframe")).toBeNull();
    fireEvent.click(sourceToggle(box));
    expectOpaquePageFrame(await frameIn(box), 3);
  });

  it("frames a page on another card, whose type and size todou does not know", async () => {
    mount({
      markdown:
        "![page.html](/api/projects/a/attachments/31/download/page.html)",
    });
    const frame = await frameIn(await card());
    expectOpaquePageFrame(frame, 31);
    expect(screen.queryByRole("button", { name: "Preview anyway" })).toBeNull();
  });

  it("shows a .html stored under a generic type as its source", async () => {
    mount({ markdown: embed("old.html") });
    await waitFor(() => expect(pageText()).toContain(OLD_HTML));
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("gets the user content site's sandbox where the deployment has one (T-873)", async () => {
    mount({
      markdown: embed("page.html"),
      version: { version: "test", usercontent_origin: "https://uc.test" },
    });
    const frame = await frameIn(await card());
    expect(frame.getAttribute("sandbox")).toBe(USERCONTENT_SANDBOX.join(" "));
    expect(frame.getAttribute("src")).toBe(
      "/api/projects/a/attachments/3/view/page.html",
    );
  });

  it("lets the page out by Network in the card's bar, ahead of Source (T-1021)", async () => {
    mount({
      markdown: embed("page.html"),
      version: {
        version: "test",
        usercontent_origin: "https://uc.test",
        external_content: { image_proxy: false, trusted_origins: [] },
      },
    });
    const box = await card();
    const src = "/api/projects/a/attachments/3/view/page.html";
    expect((await frameIn(box)).getAttribute("src")).toBe(src);
    const network = () => within(box).getByRole("button", { name: "Network" });
    expect(
      network().compareDocumentPosition(sourceToggle(box)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    fireEvent.click(network());
    await waitFor(() =>
      expect(box.querySelector("iframe")?.getAttribute("src")).toBe(
        `${src}?network=on`,
      ),
    );
    expect(network().getAttribute("aria-pressed")).toBe("true");
    expect(box.querySelector("iframe")?.getAttribute("sandbox")).toBe(
      USERCONTENT_SANDBOX.join(" "),
    );
    // Source and back keeps what the reader chose.
    fireEvent.click(sourceToggle(box));
    await waitFor(() => expect(box.querySelector("iframe")).toBeNull());
    fireEvent.click(sourceToggle(box));
    expect((await frameIn(box)).getAttribute("src")).toBe(`${src}?network=on`);
  });

  it("frames nothing while the deployment has not said which sandbox (T-873)", async () => {
    const fetch = vi.fn(
      (_input: RequestInfo | URL) => new Promise<never>(() => {}),
    );
    vi.stubGlobal("fetch", fetch);
    mount({ markdown: embed("page.html"), version: null });
    await card();
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(([input]) => String(input).endsWith("/version")),
      ).toBe(true),
    );
    expect(document.querySelector("iframe")).toBeNull();
  });
});

describe("an .eml file embedded in a body (T-843)", () => {
  it("is a card showing the message, which switches to the message as sent", async () => {
    mount({ markdown: embed("mail.eml") });
    const box = await card();
    await waitFor(() => {
      expect(box.textContent).toContain("Hello mail");
      expect(box.textContent).toContain("mail body");
    });
    expect(pageText()).not.toContain("Subject: Hello mail");
    fireEvent.click(sourceToggle(box));
    await waitFor(() => expect(pageText()).toContain("Subject: Hello mail"));
  });

  /** The viewer on the mail's HTML part, opened from the mail in a body. */
  const openPart = async (version: VersionInfo) => {
    mount({ markdown: embed("part.eml"), version });
    const box = await card();
    await waitFor(() => expect(box.textContent).toContain("part.html"));
    const part = [...box.querySelectorAll("a, button")].find((el) =>
      `${el.textContent} ${el.getAttribute("aria-label")}`.includes(
        "part.html",
      ),
    );
    fireEvent.click(part as Element);
    return screen.findByRole("dialog");
  };

  // The sender wrote it, as they wrote the message, which gets none either.
  it.each([
    ["a deployment without the site", {}],
    ["one with it", { usercontent_origin: "https://uc.test" }],
    [
      "one with the image proxy",
      { external_content: { image_proxy: true, trusted_origins: [] } },
    ],
  ])(
    "draws an HTML part as the body of a mail, running and loading nothing, on %s (T-1078, T-1062)",
    async (_what, version) => {
      const viewer = await openPart({ version: "test", ...version });
      const frame = await frameIn(viewer);
      expect(frame.hasAttribute("src")).toBe(false);
      expect(frame.getAttribute("sandbox")).not.toMatch(/scripts|forms/);
      const page = new DOMParser().parseFromString(
        frame.getAttribute("srcdoc") ?? "",
        "text/html",
      );
      expect(page.body.textContent).toContain("part body é");
      expect(
        page.head
          .querySelector('meta[http-equiv="Content-Security-Policy"]')
          ?.getAttribute("content"),
      ).toMatch(/^default-src 'none'; img-src data: blob:;/);
      expect(page.querySelector("link, iframe, [srcset]")).toBeNull();
      expect(viewer.textContent).toContain(
        "Remote images and styles in this message aren't loaded.",
      );
      expect(within(viewer).queryByRole("button", { name: "Network" })).toBe(
        null,
      );
    },
  );

  it("switches an HTML part to its source and back (T-1062)", async () => {
    const viewer = await openPart({ version: "test" });
    await frameIn(viewer);
    fireEvent.click(sourceToggle(viewer));
    await waitFor(() =>
      expect(viewer.textContent).toContain("<p>part body é</p>"),
    );
    expect(viewer.querySelector("iframe")).toBeNull();
    fireEvent.click(sourceToggle(viewer));
    await frameIn(viewer);
  });
});

// Where a part's links go is `@orz/ui-mail`'s to change, so this holds it to
// the mail as it is really drawn.
describe("the links to the parts of a mail (T-1109)", () => {
  /** The type of what an object URL holds, which is all a browser goes by. */
  const typeAt = (href: string | null) => resolveObjectURL(href ?? "")?.type;
  const SAVED = "application/octet-stream";

  const linksOf = (box: HTMLElement, name: string) => {
    const save = within(box).getByLabelText(`download ${name}`);
    const row = [...box.querySelectorAll("a:not([download])")].find((link) =>
      link.textContent?.startsWith(name),
    );
    return { row: row as Element, save };
  };

  it("go to a page of todou's, or save the part", async () => {
    mount({ markdown: embed("parts.eml") });
    const box = await card();
    await waitFor(() => expect(box.textContent).toContain("part-0"));
    for (const [i, [mime, drawn = true]] of PARTS.entries()) {
      const { row, save } = linksOf(box, `part-${i}`);
      expect(typeAt(save.getAttribute("href")), mime).toBe(SAVED);
      const href = row.getAttribute("href") ?? "";
      if (!drawn) {
        expect(typeAt(href), mime).toBe(SAVED);
        continue;
      }
      expect(href, mime).toMatch(/^\/mail-part#/);
      const at = readMailPart(new URL(href, "http://localhost").hash);
      expect(at?.mime, mime).toBe(mime);
      expect(at?.name, mime).toContain(`part-${i}`);
      const file = resolveObjectURL(at?.url ?? "");
      expect(file?.type, mime).toBe(SAVED);
      expect(await file?.text(), mime).toBe(`text ${i}`);
    }
  });

  it("go there from the viewer's title bar too", async () => {
    mount({ markdown: embed("part.eml") });
    const box = await card();
    await waitFor(() => expect(box.textContent).toContain("part.html"));
    const { row, save } = linksOf(box, "part.html");
    const href = row.getAttribute("href");
    fireEvent.click(row);
    const bar = titleBar(await screen.findByRole("dialog"));
    const link = (name: string) =>
      within(bar).getByRole("link", { name }).getAttribute("href");
    expect(href).toMatch(/^\/mail-part#name=part\.html&/);
    expect(link("Open in new tab")).toBe(href);
    expect(link("Download")).toBe(save.getAttribute("href"));
  });
});

describe("a .json file embedded in a body (T-843)", () => {
  it("shows its text, and switches to the tree", async () => {
    mount({ markdown: embed("data.json") });
    const box = await card();
    await waitFor(() => expect(box.textContent).toContain(JSON_TEXT));
    expect(box.querySelector("[role=tree]")).toBeNull();
    fireEvent.click(sourceToggle(box));
    await waitFor(() =>
      expect(box.querySelector("[role=tree]")).not.toBeNull(),
    );
  });
});

describe("a card's ⤢ opens the viewer on the view it shows (T-843)", () => {
  it("opens an untouched JSON card on its text, and a switched one on its tree", async () => {
    mount({ markdown: embed("data.json") });
    const box = await card();
    await waitFor(() => expect(box.textContent).toContain(JSON_TEXT));

    fireEvent.click(within(box).getByLabelText("Open in the viewer"));
    const first = await screen.findByRole("dialog");
    await waitFor(() => expect(first.textContent).toContain(JSON_TEXT));
    expect(first.querySelector("[role=tree]")).toBeNull();
    fireEvent.click(within(first).getByRole("button", { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(sourceToggle(box));
    await waitFor(() =>
      expect(box.querySelector("[role=tree]")).not.toBeNull(),
    );
    fireEvent.click(within(box).getByLabelText("Open in the viewer"));
    const second = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(second.querySelector("[role=tree]")).not.toBeNull(),
    );
  });

  it("opens an HTML card on the same frame, with the switch on the viewer's bar", async () => {
    mount({ markdown: embed("page.html") });
    const box = await card();
    await frameIn(box);
    fireEvent.click(within(box).getByLabelText("Open in the viewer"));
    const dialog = await screen.findByRole("dialog");
    expectOpaquePageFrame(await frameIn(dialog), 3);
    fireEvent.click(sourceToggle(titleBar(dialog)));
    await waitFor(() => expect(dialog.textContent).toContain(PAGE_HTML));
  });
});

describe("the viewer opened by address (T-807) starts each file on its own default", () => {
  it.each([
    {
      name: "notes.md",
      before: (dialog: HTMLElement) =>
        expect(dialog.textContent).not.toContain(NOTES),
      after: (dialog: HTMLElement) =>
        expect(dialog.textContent).toContain(NOTES),
    },
    {
      name: "data.json",
      before: (dialog: HTMLElement) =>
        expect(dialog.querySelector("[role=tree]")).not.toBeNull(),
      after: (dialog: HTMLElement) => {
        expect(dialog.querySelector("[role=tree]")).toBeNull();
        expect(dialog.textContent).toContain(JSON_TEXT);
      },
    },
    {
      name: "mail.eml",
      before: (dialog: HTMLElement) =>
        expect(dialog.textContent).toContain("mail body"),
      after: (dialog: HTMLElement) =>
        expect(dialog.textContent).toContain("Subject: Hello mail"),
    },
  ])("switches $name between its views", async ({ name, before, after }) => {
    mount({ at: `${CARD}?attachment=${name}` });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => before(dialog));
    fireEvent.click(sourceToggle(titleBar(dialog)));
    await waitFor(() => after(dialog));
  });
});
