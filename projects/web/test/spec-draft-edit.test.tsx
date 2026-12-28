import { act, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnnotatedMarkdown } from "../src/components/spec/annotated-markdown.tsx";
import { SpecComposer } from "../src/components/spec/spec-composer.tsx";
import type { SpecReviewDraft } from "../src/lib/spec-drafts.ts";
import { cmGetValue, cmSetValue } from "./cm.ts";
import { renderWithProviders } from "./render.tsx";

// T-159: a staged draft used to be write-once — Discard was the only way to
// change a word. Edit loads it back into the composer it was written in.

const DRAFT: SpecReviewDraft = {
  id: "d1",
  anchor: {
    path: "design.md",
    version: 1,
    line_start: 1,
    line_end: 1,
    col_start: null,
    col_end: null,
  },
  quote: "Alpha beta gamma.",
  body: "needs a caveat",
};

const STAGING = {
  path: "design.md",
  version: 1,
  lineStart: 1,
  lineEnd: 1,
  colStart: null,
  colEnd: null,
  quote: "Alpha beta gamma.",
};

describe("draft chip Edit affordance", () => {
  async function openChip(onEditDraft: (draft: SpecReviewDraft) => void) {
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"Alpha beta gamma.\n"}
        annotations={[
          {
            key: DRAFT.id,
            kind: "draft",
            draft: DRAFT,
            start: 1,
            end: 1,
            colStart: null,
            colEnd: null,
          },
        ]}
        onStage={() => {}}
        onEditDraft={onEditDraft}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const chip = await view.findByLabelText(/comment\(s\) on this block/);
    fireEvent.click(chip);
    return view;
  }

  it("hands the whole draft back and closes the popover", async () => {
    const onEditDraft = vi.fn();
    const view = await openChip(onEditDraft);

    expect(await view.findByText("needs a caveat")).toBeTruthy();
    fireEvent.click(view.getByText("Edit"));

    expect(onEditDraft).toHaveBeenCalledWith(DRAFT);
    // The composer opens at the bottom of the page; a popover left standing
    // over it would cover what the user came to rewrite.
    await waitFor(() => expect(view.queryByText("Edit")).toBeNull());
  });

  it("leaves Discard alongside it", async () => {
    const view = await openChip(() => {});
    expect(await view.findByText("Discard")).toBeTruthy();
  });
});

const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

describe("a block's comments on a phone (T-1178)", () => {
  afterEach(() => happyDom.happyDOM.setViewport({ width: 1024 }));

  const open = async (width: number, onEditDraft = vi.fn()) => {
    happyDom.happyDOM.setViewport({ width });
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"Alpha beta gamma.\n"}
        annotations={[
          { key: DRAFT.id, kind: "draft", draft: DRAFT, start: 1, end: 1 },
        ]}
        onStage={() => {}}
        onEditDraft={onEditDraft}
        onRemoveDraft={() => {}}
      />,
    );
    fireEvent.click(await view.findByLabelText("1 comment(s) on this block"));
    await view.findByText("needs a caveat");
    return view;
  };
  const surface = (slot: string) =>
    document.querySelector(`[data-slot="${slot}"]`);

  it("come up from the window's foot, and not beside the block", async () => {
    const view = await open(767);
    expect(view.getByRole("dialog", { name: "Comments" })).toBe(
      surface("sheet-content"),
    );
    expect(surface("popover-content")).toBeNull();
    // The document goes on scrolling behind them, and nothing dims it.
    expect(surface("sheet-overlay")).toBeNull();
  });

  it("give way to the composer that Edit opens", async () => {
    const onEditDraft = vi.fn();
    const view = await open(390, onEditDraft);
    fireEvent.click(view.getByText("Edit"));
    expect(onEditDraft).toHaveBeenCalledWith(DRAFT);
    await waitFor(() => expect(surface("sheet-content")).toBeNull());
  });

  it("make way for another block's, which a tap on its count opens", async () => {
    happyDom.happyDOM.setViewport({ width: 390 });
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"Alpha beta gamma.\n\nDelta.\n"}
        annotations={[1, 3].map((line) => ({
          key: `d${line}`,
          kind: "draft" as const,
          draft: { ...DRAFT, id: `d${line}`, body: `about line ${line}` },
          start: line,
          end: line,
        }))}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
      />,
    );
    const counts = await view.findAllByLabelText("1 comment(s) on this block");
    const tap = (count: HTMLElement | undefined) => {
      const target = count as HTMLElement;
      fireEvent.pointerDown(target, { button: 0, pointerType: "touch" });
      target.focus();
      fireEvent.pointerUp(target, { button: 0, pointerType: "touch" });
      fireEvent.click(target);
    };
    tap(counts[0]);
    await view.findByText("about line 1");
    tap(counts[1]);
    await view.findByText("about line 3");
    await waitFor(() => expect(view.queryByText("about line 1")).toBeNull());
    // Radix hands the focus back in a timeout, and that would close it.
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(view.getByText("about line 3")).toBeTruthy();
  });

  it("stand beside the block where the window has room for both", async () => {
    await open(768);
    expect(surface("popover-content")).not.toBeNull();
    expect(surface("sheet-content")).toBeNull();
  });
});

describe("SpecComposer editing an existing draft", () => {
  it("opens on the draft's body and stages the rewrite", async () => {
    const onStage = vi.fn();
    const view = renderWithProviders(
      <SpecComposer
        slug="p"
        issueNumber={1}
        staging={STAGING}
        initialBody={DRAFT.body}
        editing
        onCancel={() => {}}
        onStage={onStage}
      />,
    );

    const submit = await view.findByText("Update draft");
    expect(cmGetValue(view.baseElement)).toBe("needs a caveat");
    // Unedited text is still a valid update — the button cannot start
    // disabled the way an empty new comment does.
    expect((submit as HTMLButtonElement).disabled).toBe(false);

    // The submit button reads React state fed by the editor's onChange, so
    // the change has to be flushed before the click, as a real keystroke is.
    act(() => cmSetValue(view.baseElement, "needs a caveat, and a test"));
    fireEvent.click(submit);
    expect(onStage).toHaveBeenCalledWith("needs a caveat, and a test");
  });

  it("stays a new-comment composer without initialBody", async () => {
    const view = renderWithProviders(
      <SpecComposer
        slug="p"
        issueNumber={1}
        staging={STAGING}
        onCancel={() => {}}
        onStage={() => {}}
      />,
    );

    const submit = await view.findByText("Stage comment");
    expect(cmGetValue(view.baseElement)).toBe("");
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(view.queryByText("Update draft")).toBeNull();
  });
});
