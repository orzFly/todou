import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { ReviewSubmitDialog } from "../src/components/spec/review-submit.tsx";
import { SpecComposer } from "../src/components/spec/spec-composer.tsx";
import {
  holdFormsForWords,
  watchWords,
  wordUnfinished,
} from "../src/lib/unfinished-word.ts";
import { cmPressKey, cmSetValue, cmView } from "./cm.ts";
import { renderWithProviders } from "./render.tsx";

// As main.tsx does for the page, once.
beforeAll(() => {
  watchWords(document);
  holdFormsForWords(document);
});

const box = () => screen.getByLabelText("Box");

/** Written out: happy-dom's own composition events carry no `data`. */
const say = (el: Element, type: string, more: object) =>
  fireEvent(el, Object.assign(new Event(type, { bubbles: true }), more));

/** The events a browser sends as a word is composed in `el`, up to `text`. */
function compose(el: Element, text: string) {
  say(el, "compositionstart", { data: "" });
  say(el, "compositionupdate", { data: text });
  say(el, "input", { isComposing: true });
}

const end = (el: Element, text: string) =>
  say(el, "compositionend", { data: text });

function draw() {
  const sent = vi.fn((event: React.FormEvent) => event.preventDefault());
  render(
    <form onSubmit={sent}>
      <input aria-label="Box" />
      <button type="submit">Send</button>
    </form>,
  );
  box().focus();
  return sent;
}

/** What a press of the button is to a page: Safari's leaves the focus be. */
function press(name = "Send", took?: () => void) {
  const button = screen.getByRole("button", { name });
  fireEvent.pointerDown(button);
  took?.();
  fireEvent.click(button);
}

afterEach(() => {
  // The word a case leaves open would be the next one's.
  end(document.body, "");
  fireEvent.keyDown(document.body);
  vi.restoreAllMocks();
});

describe("a send with a word unfinished (T-1234)", () => {
  it("waits for pinyin to be picked, then goes with the next press", () => {
    const sent = draw();
    compose(box(), "ni hao ma");
    press();
    expect(sent).not.toHaveBeenCalled();
    end(box(), "你好吗");
    expect(sent).not.toHaveBeenCalled();
    press();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  // An iPhone ends the word on its letters as the press moves the focus, and
  // there is nothing left to pick from.
  it("keeps the focus, and the word, in the box as the button is pressed", () => {
    draw();
    const button = screen.getByRole("button", { name: "Send" });
    // `fireEvent` answers false for a default that was prevented.
    expect(fireEvent.mouseDown(button)).toBe(true);
    compose(box(), "ni hao ma");
    expect(fireEvent.mouseDown(button)).toBe(false);
    expect(fireEvent.mouseDown(box())).toBe(true);
    end(box(), "你好吗");
    expect(fireEvent.mouseDown(button)).toBe(true);
    compose(box(), "안녕");
    expect(fireEvent.mouseDown(button)).toBe(true);
  });

  it("does not take the letters its own press ended the word on", () => {
    const sent = draw();
    compose(box(), "ni hao ma");
    press("Send", () => {
      box().blur();
      end(box(), "ni hao ma");
    });
    expect(sent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box());
    press();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("does so where the word ends just ahead of the press", () => {
    const sent = draw();
    compose(box(), "ni hao ma");
    end(box(), "ni hao ma");
    press();
    expect(sent).not.toHaveBeenCalled();
  });

  it("takes letters the reader ended with a key", () => {
    const sent = draw();
    compose(box(), "nihao");
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    end(box(), "nihao");
    fireEvent.submit(box().closest("form") as HTMLFormElement);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Hangul", "안녕", false],
    ["kana", "にほん", false],
    ["a preview in characters", "你好吗", false],
    ["bopomofo", "ㄋㄧˇ", true],
    ["half of a phrase", "你hao", true],
  ])("tells %s apart", (_, text, held) => {
    draw();
    compose(box(), text);
    expect(wordUnfinished()).toBe(held);
  });

  it("takes an English word on Android, which composes them all", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Linux; Android 16) Chrome/156",
    );
    draw();
    compose(box(), "hello");
    expect(wordUnfinished()).toBe(false);
    compose(box(), "ni hao");
    expect(wordUnfinished()).toBe(true);
  });

  it("is not stuck where the browser never says the word ended", () => {
    const sent = draw();
    compose(box(), "ni hao");
    box().blur();
    fireEvent.keyDown(document.body);
    expect(wordUnfinished()).toBe(false);
    compose(box(), "ni hao");
    say(box(), "input", { isComposing: false });
    press();
    expect(sent).toHaveBeenCalledTimes(1);
  });
});

describe("what sends without a form (T-1234)", () => {
  it("holds Mod-Enter in every markdown box", () => {
    const sent = vi.fn();
    const { container } = render(<MarkdownEditor onSubmit={sent} />);
    const { contentDOM } = cmView(container);
    compose(contentDOM, "ni hao");
    cmPressKey(container, "Enter", { ctrlKey: true });
    expect(sent).not.toHaveBeenCalled();
    end(contentDOM, "你好");
    cmPressKey(container, "Enter", { ctrlKey: true });
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("holds a spec comment's draft", async () => {
    const stage = vi.fn();
    const { container } = renderWithProviders(
      <SpecComposer
        staging={{
          path: "design.md",
          version: 1,
          lineStart: 1,
          lineEnd: 1,
          colStart: null,
          colEnd: null,
          quote: "Alpha.",
        }}
        slug="p"
        issueNumber={1}
        onStage={stage}
        onCancel={() => {}}
      />,
    );
    await screen.findByRole("button", { name: "Save draft" });
    act(() => cmSetValue(container, "ni hao"));
    compose(cmView(container).contentDOM, "ni hao");
    press("Save draft");
    expect(stage).not.toHaveBeenCalled();
    end(cmView(container).contentDOM, "你好");
    act(() => cmSetValue(container, "你好"));
    press("Save draft");
    expect(stage).toHaveBeenCalledWith("你好");
  });

  it("holds a review", async () => {
    const submit = vi.fn();
    renderWithProviders(
      <ReviewSubmitDialog
        slug="p"
        issueNumber={1}
        currentVersion={1}
        drafts={[]}
        summary="ni hao"
        open
        onClose={() => {}}
        onSubmit={submit}
      />,
    );
    await screen.findByRole("dialog");
    const { contentDOM } = cmView(document.body);
    compose(contentDOM, "ni hao");
    press("Comment");
    expect(submit).not.toHaveBeenCalled();
    end(contentDOM, "你好");
    press("Comment");
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
