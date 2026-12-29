/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there, and log the refused connection.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import {
  type FileSource,
  useAttachmentViewer,
} from "@orz/ui-content/attachment";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { USERCONTENT_SANDBOX, type VersionInfo } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { versionQuery } from "../src/api/queries.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { renderWithClient, testQueryClient } from "./render.tsx";
import { asTouchWebKit } from "./touch-webkit.ts";

const KEY = "todou:image-look:v1";

const PNG = {
  id: 4,
  filename: "pic.png",
  content_type: "image/png",
  size: 12,
  url: "/api/projects/b/attachments/4/download/pic.png",
  uploader: {
    id: 1,
    login: "bot-one",
    display_name: "bot-one",
    kind: "machine" as const,
    avatar_url: null,
    owner: null,
  },
  created_at: "2026-09-01T00:00:00Z",
  aliases: [],
};

function Opener() {
  const viewer = useAttachmentViewer();
  return (
    <button
      type="button"
      onClick={() =>
        viewer?.show({
          kind: "file",
          key: PNG.id,
          name: PNG.filename,
          mime: PNG.content_type,
          size: PNG.size,
          url: PNG.url,
        })
      }
    >
      open
    </button>
  );
}

function mount() {
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("b", 7).queryKey, [PNG]);
  return renderWithClient(
    <CardAttachmentViewer slug="b" issueNumber={7}>
      <Opener />
    </CardAttachmentViewer>,
    client,
  );
}

async function openLookMenu() {
  fireEvent.click(screen.getByRole("button", { name: "open" }));
  // The zoom controls wait for the image to report its size, which
  // happy-dom never loads on its own.
  const image = await waitFor(() => {
    const img = screen.getByRole("dialog").querySelector("img");
    expect(img).not.toBeNull();
    return img as HTMLImageElement;
  });
  Object.defineProperty(image, "naturalWidth", { value: 640 });
  Object.defineProperty(image, "naturalHeight", { value: 480 });
  fireEvent.load(image);
  const readout = await screen.findByRole("button", {
    name: /zoom and display options/i,
  });
  await waitFor(() => expect(readout).toHaveProperty("disabled", false));
  fireEvent.pointerDown(readout, { button: 0, pointerType: "mouse" });
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const PAGE = {
  ...PNG,
  id: 9,
  filename: "page.html",
  content_type: "text/html",
  url: "/api/projects/b/attachments/9/download/page.html",
};

function PageOpener() {
  const viewer = useAttachmentViewer();
  return (
    <button
      type="button"
      onClick={() =>
        viewer?.show({
          kind: "file",
          key: PAGE.id,
          name: PAGE.filename,
          mime: PAGE.content_type,
          size: PAGE.size,
          url: PAGE.url,
        })
      }
    >
      open page
    </button>
  );
}

/** The viewer over a card's HTML file; `version` unset leaves it asking. */
async function openPage(version?: VersionInfo) {
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("b", 7).queryKey, [PAGE]);
  if (version !== undefined) {
    client.setQueryData(versionQuery.queryKey, version);
  }
  renderWithClient(
    <CardAttachmentViewer slug="b" issueNumber={7}>
      <PageOpener />
    </CardAttachmentViewer>,
    client,
  );
  fireEvent.click(screen.getByRole("button", { name: "open page" }));
  return screen.findByRole("dialog");
}

describe("CardAttachmentViewer's HTML frame (T-873)", () => {
  it("widens the sandbox where the deployment has a user content site", async () => {
    const dialog = await openPage({
      version: "test",
      usercontent_origin: "https://uc.test",
    });
    const frame = await waitFor(() => {
      const found = dialog.querySelector("iframe");
      expect(found).not.toBeNull();
      return found as HTMLIFrameElement;
    });
    expect(frame.getAttribute("sandbox")).toBe(USERCONTENT_SANDBOX.join(" "));
    expect(frame.getAttribute("src")).toBe(
      "/api/projects/b/attachments/9/view/page.html",
    );
  });

  it("keeps the opaque sandbox where it has none", async () => {
    const dialog = await openPage({ version: "test" });
    const frame = await waitFor(() => {
      const found = dialog.querySelector("iframe");
      expect(found).not.toBeNull();
      return found as HTMLIFrameElement;
    });
    expect(frame.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
  });

  it("frames nothing while the deployment has not said", async () => {
    const fetch = vi.fn(
      (_input: RequestInfo | URL) => new Promise<never>(() => {}),
    );
    vi.stubGlobal("fetch", fetch);
    const dialog = await openPage();
    // The renderer's component is what asks, so once it has asked, it is
    // drawn — and drawing no frame.
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(([input]) => String(input).endsWith("/version")),
      ).toBe(true),
    );
    expect(dialog.querySelector("iframe")).toBeNull();
  });
});

describe("a PDF in the viewer", () => {
  function FileOpener({ file }: { file: FileSource }) {
    const viewer = useAttachmentViewer();
    return (
      <button type="button" onClick={() => viewer?.show(file)}>
        open pdf
      </button>
    );
  }

  /** What the viewer frames `url` in, and at which address. */
  async function framed(url: string) {
    const client = testQueryClient();
    client.setQueryData(attachmentsQuery("b", 7).queryKey, []);
    renderWithClient(
      <CardAttachmentViewer slug="b" issueNumber={7}>
        <FileOpener
          file={{ kind: "file", name: "a.pdf", mime: "application/pdf", url }}
        />
      </CardAttachmentViewer>,
      client,
    );
    fireEvent.click(screen.getByRole("button", { name: "open pdf" }));
    const dialog = await screen.findByRole("dialog");
    return waitFor(() => {
      const found = [...dialog.querySelectorAll("iframe, embed, object")];
      expect(found).not.toEqual([]);
      return found.map((el) => [
        el.localName,
        el.getAttribute("type"),
        el.getAttribute("src"),
      ]);
    });
  }

  const SENT = "/api/projects/b/attachments/9/download/a.pdf";
  const VIEWED = "/api/projects/b/attachments/9/view/a.pdf";
  const UNSENT = "blob:http://localhost:3000/88888888";

  it.each([
    ["a file of the card's", SENT, VIEWED],
    ["one not sent yet, or a mail's part", UNSENT, UNSENT],
  ])(
    "is embedded on an iPhone at the address todou answers for: %s (T-1244)",
    async (_what, url, src) => {
      const fetch = vi.fn(async () => Response.json({}));
      vi.stubGlobal("fetch", fetch);
      asTouchWebKit();
      expect(await framed(url)).toEqual([["embed", "application/pdf", src]]);
      // Read by a script, a file in a storage bucket is refused by its CORS.
      expect(JSON.stringify(fetch.mock.calls)).not.toContain("a.pdf");
    },
  );

  it("is framed everywhere else", async () => {
    expect(await framed(SENT)).toEqual([["iframe", null, VIEWED]]);
  });
});

describe("CardAttachmentViewer's image look", () => {
  it("is stored under todou's key and read back after a remount", async () => {
    const first = mount();
    await openLookMenu();
    act(() => {
      fireEvent.click(screen.getByRole("menuitemradio", { name: /black/i }));
    });
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toMatchObject({
        background: "black",
      }),
    );
    first.unmount();

    mount();
    await openLookMenu();
    expect(
      screen
        .getByRole("menuitemradio", { name: /black/i })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});
