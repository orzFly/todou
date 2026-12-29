import { cls, sel } from "@orz/ui/names";
import { sel as markdownSel } from "@orz/ui-markdown/names";
import { act } from "@testing-library/react";
import type { SpecCommentItem } from "@todou/shared";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  AnnotationBody,
  DraftBody,
} from "../src/components/spec/annotation-body.tsx";
import { stayUnderDialog } from "../src/components/spec/comments-sheet.tsx";
import { FakeResizeObserver } from "./fake-resize-observer.ts";
import { renderWithProviders } from "./render.tsx";

/** happy-dom lays nothing out: where a comment is, and how long, is said here. */
let top = 0;
let height = 100;
const near: Array<(isIntersecting: boolean) => void> = [];

beforeEach(() => {
  top = 0;
  height = 100;
  near.length = 0;
  FakeResizeObserver.instances = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(tell: IntersectionObserverCallback) {
        near.push((isIntersecting) =>
          tell(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() =>
    DOMRect.fromRect({ x: 0, y: top, width: 400, height }),
  );
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => height,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => Math.min(height, 384),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const annotation: SpecCommentItem = {
  comment_id: 4,
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  created_at: "2026-08-12T00:00:00Z",
  body: "[@alice](/users/1): run `pnpm test`",
  anchor: {
    path: "design.md",
    version: 1,
    line_start: 1,
    line_end: 1,
    col_start: null,
    col_end: null,
    quote: "",
  },
  resolved: null,
  outdated: false,
  current_line_start: 1,
  current_line_end: 1,
};
const comment = (inPage = true) => (
  <AnnotationBody
    slug="demo"
    issueNumber={1}
    annotation={annotation}
    inPage={inPage}
  />
);
const bodyOf = (container: Element) =>
  container.querySelector(".todou-spec-thread-body") as HTMLElement;
const isDrawn = (container: Element) =>
  container.querySelector(markdownSel("orz-markdown")) !== null;

describe("a comment far from the reader waits to be drawn", () => {
  it("shows what was typed until it comes near", async () => {
    top = window.innerHeight * 2 + 1;
    const { container } = renderWithProviders(comment());
    await vi.waitFor(() => expect(bodyOf(container)).not.toBeNull());
    expect(isDrawn(container)).toBe(false);
    expect(bodyOf(container).textContent).toBe("@alice: run `pnpm test`");
    act(() => near.at(-1)?.(false));
    expect(isDrawn(container)).toBe(false);
    act(() => near.at(-1)?.(true));
    expect(isDrawn(container)).toBe(true);
  });

  it("draws one that is near, or in a box that opens for it, at once", async () => {
    top = window.innerHeight;
    const inPage = renderWithProviders(comment());
    await vi.waitFor(() => expect(isDrawn(inPage.container)).toBe(true));
    top = window.innerHeight * 5;
    const inBubble = renderWithProviders(comment(false));
    await vi.waitFor(() => expect(isDrawn(inBubble.container)).toBe(true));
  });

  it("asks nothing of one whose slot is still to be made", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    // The one observer of slots is kept: a module of this case's own has it.
    vi.resetModules();
    const { AnnotationBody } = await import(
      "../src/components/spec/annotation-body.tsx"
    );
    let slot: HTMLSlotElement | null = null;
    // On all of them, as it is read before React has told of any one.
    Object.defineProperty(HTMLElement.prototype, "assignedSlot", {
      configurable: true,
      get: () => slot,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "assignedSlot");
    });
    const { container } = renderWithProviders(
      <div slot="annotation-1">
        <AnnotationBody
          slug="demo"
          issueNumber={1}
          annotation={annotation}
          inPage
        />
      </div>,
    );
    await vi.waitFor(() => expect(bodyOf(container)).not.toBeNull());
    const fire = () =>
      act(() => {
        for (const observer of FakeResizeObserver.instances)
          if (
            observer.observed.length === 1 &&
            observer.observed[0] === bodyOf(container)
          )
            observer.fireFor([bodyOf(container)]);
      });
    // As a browser does for every element it starts to watch.
    fire();
    expect(isDrawn(container)).toBe(false);
    slot = document.createElement("slot");
    fire();
    expect(isDrawn(container)).toBe(true);
  });
});

describe("a long comment in the page", () => {
  it("says there is more under it, and takes the focus to be scrolled", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const { container } = renderWithProviders(comment());
    await vi.waitFor(() => expect(isDrawn(container)).toBe(true));
    const body = bodyOf(container);
    const resized = () => {
      for (const observer of FakeResizeObserver.instances)
        if (observer.observed.includes(body)) observer.fire();
    };
    resized();
    expect(body.hasAttribute("data-more")).toBe(false);
    expect(body.hasAttribute("tabindex")).toBe(false);
    height = 1000;
    resized();
    expect(body.hasAttribute("data-more")).toBe(true);
    expect(body.tabIndex).toBe(0);
    body.scrollTop = 1000 - 384;
    body.dispatchEvent(new Event("scroll"));
    expect(body.hasAttribute("data-more")).toBe(false);
    expect(body.tabIndex).toBe(0);
  });
});

describe("a draft", () => {
  it("is shown as it was typed", async () => {
    const text = "@alice: see #1\n\n- **not** sent";
    const { container } = renderWithProviders(<DraftBody>{text}</DraftBody>);
    await vi.waitFor(() => expect(bodyOf(container)).not.toBeNull());
    expect(bodyOf(container).textContent).toBe(text);
    expect(isDrawn(container)).toBe(false);
  });
});

describe("the comments a dialog comes up over", () => {
  it("stay for the focus to come back to, and for nothing else", () => {
    const leaving = (to: Element) => {
      document.body.append(to);
      const event = new Event("focusoutside", { cancelable: true });
      to.addEventListener("focusoutside", stayUnderDialog);
      to.dispatchEvent(event);
      to.remove();
      return event.defaultPrevented;
    };
    const dialog = document.createElement("div");
    dialog.className = cls("orz-dialog-content");
    expect(dialog.matches(sel("orz-dialog-content"))).toBe(true);
    expect(leaving(dialog)).toBe(true);
    expect(leaving(document.createElement("button"))).toBe(false);
  });
});
