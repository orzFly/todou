import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { setPlainTextEditor } from "../src/lib/plain-text-editor.ts";
import { cmInput, cmView } from "./cm.ts";
import { mountStaging, pasteFiles } from "./staging.tsx";

afterEach(() => setPlainTextEditor(false));

/**
 * `components/shared/markdown-editor.tsx` reads the plain-textarea setting
 * (T-709) and keeps image pairs to staged files (T-767) for every host. A
 * host that mounted orz's editor itself would skip both without an error.
 */
const WRAPPER = "components/shared/markdown-editor.tsx";
const ORZ_EDITORS =
  /@orz\/ui-codemirror\/components\/(?:plain-)?markdown-editor\b/;

function sourceFiles(root: string): Array<{ path: string; text: string }> {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => ({
      path: relative(root, join(root, name)),
      text: readFileSync(join(root, name), "utf8"),
    }));
}

/** Files other than the wrapper that name orz's markdown editors. */
function bypasses(files: Array<{ path: string; text: string }>): string[] {
  return files
    .filter((file) => file.path !== WRAPPER && ORZ_EDITORS.test(file.text))
    .map((file) => file.path);
}

describe("the markdown editor wrapper", () => {
  const files = sourceFiles(resolve(process.cwd(), "src"));

  it("is the only file that mounts orz's markdown editor", () => {
    expect(files.some((file) => file.path === WRAPPER)).toBe(true);
    expect(bypasses(files)).toEqual([]);
  });

  it("would catch a host that imported orz's editor directly", () => {
    const planted = [
      ...files,
      {
        path: "components/timeline/planted.tsx",
        text: 'import { PlainMarkdownEditor } from "@orz/ui-codemirror/components/plain-markdown-editor";',
      },
    ];
    expect(bypasses(planted)).toEqual(["components/timeline/planted.tsx"]);
  });

  // With the test above, each of these follows the setting: the editor it
  // draws is the wrapper's. One host missing from the list fails here.
  it("is what every markdown box in the app draws", () => {
    const HOSTS = [
      "components/timeline/composer.tsx",
      "components/timeline/comment-item.tsx",
      "pages/issue-detail.tsx",
      "pages/new-issue.tsx",
      "components/timeline/questions-card.tsx",
      "components/spec/review-submit.tsx",
      "components/spec/spec-composer.tsx",
      "components/macros/macro-dialog.tsx",
      // No one types in this one: it is drawn off the document while a
      // collection is idle, so a card's first editor is not the tab's (T-982).
      "components/card-warm-up.tsx",
    ];
    const drawing = files
      .filter((file) => /<MarkdownEditor\b/.test(file.text))
      .map((file) => file.path)
      .filter((path) => path !== WRAPPER)
      .sort();
    expect(drawing).toEqual([...HOSTS].sort());
    for (const host of HOSTS) {
      const text = files.find((file) => file.path === host)?.text ?? "";
      expect(text, host).toMatch(
        /import\s*\{[^}]*\bMarkdownEditor\b[^}]*\}\s*from\s*"@\/components\/shared\/markdown-editor\.tsx"/,
      );
    }
  });

  it("mounts a textarea while the setting is on, and CodeMirror while off", () => {
    setPlainTextEditor(true);
    const plain = render(<MarkdownEditor initialValue="x" />);
    expect(plain.container.querySelector("textarea")).not.toBeNull();
    expect(plain.container.querySelector(".cm-editor")).toBeNull();
    plain.unmount();

    setPlainTextEditor(false);
    const rich = render(<MarkdownEditor initialValue="x" />);
    expect(rich.container.querySelector("textarea")).toBeNull();
    expect(rich.container.querySelector(".cm-editor")).not.toBeNull();
  });
});

const offer = (root: ParentNode) =>
  root.querySelector<HTMLButtonElement>(".cm-image-pair-offer button");

describe("image pairs offered through the wrapper (T-767)", () => {
  /** A lone image in a paragraph of its own, the caret two lines under it. */
  function underAnImage(address = "https://example.com/a.png") {
    const mounted = mountStaging({
      initialValue: `![before](${address})\n\n`,
    });
    const end = mounted.cm().state.doc.length;
    act(() => {
      mounted.cm().dispatch({ selection: { anchor: end } });
    });
    return mounted;
  }

  it("offers nothing for an image pasted as a line of Markdown", () => {
    const mounted = underAnImage();
    const view = cmView(mounted.root);
    const text = "![after](https://example.com/b.png)";
    act(() => {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: text },
        selection: { anchor: view.state.doc.length + text.length },
        userEvent: "input.paste",
      });
    });
    expect(mounted.text()).toContain(text);
    expect(offer(mounted.root)).toBeNull();
  });

  it("offers to compare a file staged in the same spot", () => {
    const mounted = underAnImage();
    pasteFiles(mounted, new File(["x"], "after.png", { type: "image/png" }));
    expect(mounted.hook().staged).toHaveLength(1);
    expect(offer(mounted.root)?.textContent).toBe(
      "Compare with the image above",
    );
  });

  const staged = {
    image: () => new File(["x"], "after.png", { type: "image/png" }),
    text: () => new File(["x"], "after.ts", { type: "text/plain" }),
  };
  const attachment = (name: string) =>
    `/api/projects/p/attachments/7/download/${name}`;

  it.each([
    ["an image under an attached one", "before.png", staged.image, true],
    // Its name says nothing, and the reader draws one that turns out a picture.
    ["an image under a nameless one", "before", staged.image, true],
    ["an image under a text file", "before.ts", staged.image, false],
    ["an image under a document", "before.md", staged.image, false],
    ["an image under a PDF", "before.pdf", staged.image, false],
    ["a text file under an image", "before.png", staged.text, false],
  ])(
    "offers to compare only two pictures: %s (T-1038)",
    (_, above, file, offered) => {
      const mounted = underAnImage(attachment(above));
      pasteFiles(mounted, file());
      expect(mounted.hook().staged).toHaveLength(1);
      expect(offer(mounted.root) !== null).toBe(offered);
    },
  );

  it("marks the arrow of a pair the reader draws as one (T-1038)", () => {
    const arrows = (...names: [string, string]) => {
      const { root } = mountStaging({
        initialValue: names
          .map((name) => `![](${attachment(name)})`)
          .join(" -> "),
      });
      return root.querySelectorAll(".cm-image-pair-arrow").length;
    };
    expect(arrows("a.png", "b.png")).toBe(1);
    expect(arrows("a.ts", "b.ts")).toBe(0);
    expect(arrows("a.png", "b.pdf")).toBe(0);
  });
});

describe("a host that draws itself again on every keystroke (T-1229)", () => {
  /** A box as its hosts write one: everything but the extensions is new each time. */
  function Host({
    updates,
    placeholder,
    log = [],
  }: {
    updates: ViewUpdate[];
    placeholder?: string;
    log?: string[];
  }) {
    const [draft, setDraft] = useState("");
    const extensions = useMemo(
      () => EditorView.updateListener.of((update) => updates.push(update)),
      [updates],
    );
    return (
      <>
        <output>{draft}</output>
        <MarkdownEditor
          initialValue={draft}
          placeholder={placeholder}
          extensions={extensions}
          onChange={(next) => {
            log.push(`${draft} → ${next}`);
            setDraft(next);
          }}
          onSubmit={() => log.push(`sent ${draft}`)}
        />
      </>
    );
  }

  // On iOS such a write put the old text back over what an input method had
  // just typed; orz's editor keeps from both, the write and the loss (UI-739).
  it("writes nothing to the editor but what was typed", () => {
    const updates: ViewUpdate[] = [];
    const { container } = render(<Host updates={updates} />);
    updates.length = 0;
    for (const letter of ["t", "i", "a"]) {
      act(() => {
        cmInput(container, letter);
      });
    }
    expect(screen.getByRole("status").textContent).toBe("tia");
    expect(updates.map((update) => update.docChanged)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("still calls what the host passed last", () => {
    const log: string[] = [];
    const { container } = render(<Host updates={[]} log={log} />);
    for (const letter of ["t", "i"]) {
      act(() => {
        cmInput(container, letter);
      });
    }
    fireEvent.keyDown(cmView(container).contentDOM, {
      key: "Enter",
      keyCode: 13,
      ctrlKey: true,
    });
    expect(log).toEqual([" → t", "t → ti", "sent ti"]);
  });

  it("still takes a prop that has changed", () => {
    const updates: ViewUpdate[] = [];
    const { container, rerender } = render(
      <Host updates={updates} placeholder="Before" />,
    );
    rerender(<Host updates={updates} placeholder="After" />);
    expect(container.querySelector(".cm-placeholder")?.textContent).toBe(
      "After",
    );
  });

  it("leaves Escape to the page where the host has nothing to cancel", () => {
    const pressEscape = (root: ParentNode) =>
      fireEvent.keyDown(cmView(root).contentDOM, {
        key: "Escape",
        keyCode: 27,
      });
    const without = render(<MarkdownEditor />);
    expect(pressEscape(without.container)).toBe(true);
    without.unmount();
    let cancelled = 0;
    const having = render(<MarkdownEditor onCancel={() => cancelled++} />);
    expect(pressEscape(having.container)).toBe(false);
    expect(cancelled).toBe(1);
  });
});
