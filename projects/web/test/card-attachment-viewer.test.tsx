import { useAttachmentViewer } from "@orz/ui-content/attachment";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { renderWithClient, testQueryClient } from "./render.tsx";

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
