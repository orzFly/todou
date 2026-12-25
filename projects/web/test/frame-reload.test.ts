/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import { FRAME_RELOAD } from "@todou/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reloadFramesWhenAsked } from "../src/lib/frame-reload.ts";

const VIEW = "/api/projects/p/attachments/7/view/a.html?external=1";

let stop: () => void;
beforeEach(() => {
  stop = reloadFramesWhenAsked();
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
});

/** A frame on the page, and what stands for the window in it. */
function frame(src: string | null) {
  const element = document.createElement("iframe");
  if (src !== null) element.setAttribute("src", src);
  const inside = { location: { replace: vi.fn() } };
  Object.defineProperty(element, "contentWindow", { value: inside });
  document.body.append(element);
  return inside;
}

function say(source: unknown, data: unknown) {
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: source });
  window.dispatchEvent(event);
}

const at = (address: string) => new URL(address, window.location.href).href;

it("loads the frame that asked again, and no other (T-1082)", () => {
  const other = frame("/api/preview-frame#blob:http://localhost/1");
  const asked = frame(VIEW);
  say(asked, { type: FRAME_RELOAD, hash: "" });
  // `replace`, which Back does not step through.
  expect(asked.location.replace.mock.calls).toEqual([[at(VIEW)]]);
  expect(other.location.replace).not.toHaveBeenCalled();
});

it("keeps the # the page was at (T-1082)", () => {
  const asked = frame(VIEW);
  say(asked, { type: FRAME_RELOAD, hash: "#part-2" });
  expect(asked.location.replace.mock.calls).toEqual([[at(`${VIEW}#part-2`)]]);
});

it("sends a frame nowhere but to its own address (T-1082)", () => {
  const asked = frame(VIEW);
  for (const data of [
    { type: FRAME_RELOAD, hash: "@example.com/x" },
    { type: FRAME_RELOAD, hash: "//example.com/x" },
    { type: FRAME_RELOAD, hash: { toString: () => "https://example.com" } },
    { type: FRAME_RELOAD, src: "https://example.com", url: "javascript:0" },
  ]) {
    say(asked, data);
  }
  const went = asked.location.replace.mock.calls.map(([to]) => new URL(to));
  expect(went).toHaveLength(4);
  for (const { origin, pathname, search } of went) {
    expect(origin + pathname + search).toBe(at(VIEW));
  }
});

it("hears nobody else (T-1082)", () => {
  const asked = frame(VIEW);
  const mail = frame(null);
  for (const data of [undefined, null, FRAME_RELOAD, { type: "other" }]) {
    say(asked, data);
  }
  say(mail, { type: FRAME_RELOAD, hash: "" });
  say({ location: { replace: vi.fn() } }, { type: FRAME_RELOAD, hash: "" });
  say(null, { type: FRAME_RELOAD, hash: "" });
  expect(asked.location.replace).not.toHaveBeenCalled();
  expect(mail.location.replace).not.toHaveBeenCalled();
});
