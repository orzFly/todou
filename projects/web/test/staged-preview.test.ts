import { act, renderHook, waitFor } from "@testing-library/react";
import { PREVIEW_FRAME_READY } from "@todou/shared";
import { expect, it, vi } from "vitest";
import {
  htmlText,
  previewFrameSrc,
  usePreviewFrame,
} from "../src/lib/staged-preview.ts";

const ascii = (text: string) => new TextEncoder().encode(text);
const page = (...parts: (string | number[])[]) =>
  new Blob(
    parts.map((part) =>
      typeof part === "string" ? ascii(part) : new Uint8Array(part),
    ),
    { type: "text/html" },
  );
// 中 in each encoding.
const UTF8 = [0xe4, 0xb8, 0xad];
const GBK = [0xd6, 0xd0];

/** A sent file comes without a charset, and the browser goes by these. */
it.each([
  ["the page's own meta", page('<meta charset="gbk"><p>', GBK), "中"],
  [
    "the older spelling of it",
    page(
      '<meta http-equiv="Content-Type" content="text/html; charset=GBK"><p>',
      GBK,
    ),
    "中",
  ],
  ["a utf-8 one", page("<meta charset=utf-8><p>", UTF8), "中"],
  [
    "a byte order mark over the meta",
    page([0xef, 0xbb, 0xbf], "<meta charset=gbk><p>", UTF8),
    "中",
  ],
  ["the mark of utf-16", page([0xff, 0xfe, 0x2d, 0x4e]), "中"],
  ["the web's default", page("<p>", UTF8), "ä¸\u00ad"],
  [
    "the default, for a name nobody knows",
    page("<meta charset=nonesuch><p>", UTF8),
    "ä¸\u00ad",
  ],
  [
    "the default, for a meta past where browsers look",
    page(" ".repeat(1024), "<meta charset=utf-8><p>", UTF8),
    "ä¸\u00ad",
  ],
])("reads an HTML file by %s", async (_what, file, end) => {
  const text = await htmlText(file);
  expect(text.endsWith(end), JSON.stringify(text)).toBe(true);
});

/** What the frame is handed for `file` once the page in it asks. */
async function handed(file: Blob): Promise<{ html?: string; file?: Blob }> {
  const url = "blob:http://localhost/1";
  const frame = document.createElement("iframe");
  const inside = { postMessage: vi.fn() };
  Object.defineProperty(frame, "contentWindow", { value: inside });
  // Under a name the browser loads nothing by; the hook reads the attribute.
  vi.spyOn(frame, "getAttribute").mockReturnValue(previewFrameSrc(url));
  document.body.append(frame);
  const { unmount } = renderHook(() => usePreviewFrame(url, file));
  act(() => {
    const event = new MessageEvent("message", { data: PREVIEW_FRAME_READY });
    Object.defineProperty(event, "source", { value: inside });
    window.dispatchEvent(event);
  });
  await waitFor(() => expect(inside.postMessage).toHaveBeenCalledTimes(1));
  const [message, target] = inside.postMessage.mock.calls[0] ?? [];
  expect(target).toBe("*");
  unmount();
  frame.remove();
  return message;
}

it.each([
  "image/svg+xml",
  "text/xml",
  "application/xhtml+xml",
  "application/json",
  "image/png",
])("hands a file of %s over as it is", async (type) => {
  const file = new Blob(["<svg/>"], { type });
  expect((await handed(file)).file).toBe(file);
});

/** As `/view` serves the sent file, whatever kind of text it is (T-1083). */
it.each(["text/plain", "text/markdown", "text/csv", "text/css", "TEXT/PLAIN"])(
  "hands a file of %s over as plain text, in UTF-8",
  async (type) => {
    const { file } = await handed(new Blob([new Uint8Array(UTF8)], { type }));
    expect(file?.type).toBe("text/plain;charset=utf-8");
    expect(await file?.text()).toBe("中");
  },
);

it("claims no encoding for text that is not UTF-8 (T-1083)", async () => {
  const bytes = new Uint8Array(GBK);
  const { file } = await handed(new Blob([bytes], { type: "text/plain" }));
  expect(file?.type).toBe("text/plain");
  expect(new Uint8Array((await file?.arrayBuffer()) ?? [])).toEqual(bytes);
});
