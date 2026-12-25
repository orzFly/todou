/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import {
  FRAME_RELOAD,
  NETWORK_PARAM,
  NETWORK_PASS,
  NETWORK_PASS_COOKIE,
} from "@todou/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reloadFramesWhenAsked } from "../src/lib/frame-reload.ts";

const VIEW = "/api/projects/p/attachments/7/view/a.html";
const OPEN = `${VIEW}?${NETWORK_PARAM}=on`;

let stop: () => void;
beforeEach(() => {
  stop = reloadFramesWhenAsked();
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
  for (const name of cookies()) spend(name);
  vi.restoreAllMocks();
});

const cookies = () =>
  document.cookie
    .split("; ")
    .filter((cookie) => cookie !== "")
    .map((cookie) => cookie.replace(/=.*/, ""));
/** What the server's answer does to the cookie of a pass it takes. */
const spend = (name: string) => {
  // biome-ignore lint/suspicious/noDocumentCookie: as in the code under test.
  document.cookie = `${name}=; Path=/; Max-Age=-1`;
};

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

/** The pass in the address `asked` was sent to last, or null. */
function passOf(asked: ReturnType<typeof frame>) {
  const [to] = asked.location.replace.mock.lastCall as [string];
  expect(new URL(to).pathname).toBe(VIEW);
  return new URL(to).searchParams.get(NETWORK_PARAM);
}

it("leaves a pass for each load of a frame whose network is on (T-1086)", () => {
  const asked = frame(OPEN);
  const seen = new Set<string>();
  for (let load = 0; load < 6; load++) {
    say(asked, { type: FRAME_RELOAD, hash: "" });
    const pass = passOf(asked) ?? "";
    expect(pass).toMatch(NETWORK_PASS);
    expect(cookies()).toEqual([NETWORK_PASS_COOKIE + pass]);
    spend(NETWORK_PASS_COOKIE + pass);
    seen.add(pass);
  }
  expect(seen.size).toBe(6);
});

it("leaves none for a frame whose network is off, whatever it says (T-1086)", () => {
  const asked = frame(VIEW);
  for (const data of [
    { type: FRAME_RELOAD, hash: "" },
    { type: FRAME_RELOAD, hash: `?${NETWORK_PARAM}=on` },
    { type: FRAME_RELOAD, hash: "", src: OPEN, network: "on", pass: "on" },
  ]) {
    say(asked, data);
    expect(passOf(asked)).toBeNull();
  }
  expect(cookies()).toEqual([]);
});

it("leaves one only a page of this host can, over https (T-1086)", () => {
  const written = vi.spyOn(document, "cookie", "set");
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  const { href } = window.location;
  happyDOM.setURL("https://todou.example/");
  try {
    const asked = frame(OPEN);
    say(asked, { type: FRAME_RELOAD, hash: "" });
    expect(written.mock.calls).toEqual([
      [
        `__Host-${NETWORK_PASS_COOKIE}${passOf(asked)}=1; Path=/; ` +
          "SameSite=Strict; Max-Age=60; Secure",
      ],
    ]);
  } finally {
    happyDOM.setURL(href);
  }
});

it("loads the page with its network off where no pass is taken (T-1086)", () => {
  // The server never clears one: a proxy drops the cookies, say.
  const asked = frame(OPEN);
  const loads = Array.from({ length: 5 }, () => {
    say(asked, { type: FRAME_RELOAD, hash: "" });
    return passOf(asked) === null ? "off" : "on";
  });
  expect(loads).toEqual(["on", "on", "on", "off", "off"]);
  // Another frame has not been refused anything.
  const other = frame(OPEN);
  say(other, { type: FRAME_RELOAD, hash: "" });
  expect(passOf(other)).toMatch(NETWORK_PASS);
});

it("loads the page with its network off where no cookie is kept (T-1086)", () => {
  vi.spyOn(document, "cookie", "set").mockImplementation(() => {});
  const asked = frame(OPEN);
  say(asked, { type: FRAME_RELOAD, hash: "" });
  expect(passOf(asked)).toBeNull();
});
