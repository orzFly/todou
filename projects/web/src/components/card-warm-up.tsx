import { Markdown } from "@orz/ui-markdown";
import { startTransition, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MarkdownEditor } from "@/components/shared/markdown-editor.tsx";

/** Once per tab: the code stays warm for as long as the page is loaded. */
let warmed = false;

const SAMPLE = `A comment with *emphasis*, **strong**, \`code\`, ~~a strike~~,
a [link](https://example.com/) and https://example.com/a/bare/address.

- one
- two

> a quote

| a | b |
|---|---|
| 1 | 2 |
`;

function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  // Safari has no idle callbacks.
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
}

/**
 * The first card a tab draws pays for code running there for the first time,
 * the comment box's CodeMirror and the markdown pipeline among it (T-982).
 * Run once while a collection sits idle, that much is paid before the reader
 * opens a card rather than between the click and the card. A collection
 * draws this once its rows are up, so it does not compete with them.
 */
export function CardWarmUp() {
  const [box, setBox] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (warmed) return;
    return whenIdle(() => {
      if (warmed) return;
      warmed = true;
      // A transition, so a card opened meanwhile renders first and this
      // render yields to it.
      startTransition(() => setBox(document.createElement("div")));
    });
  }, []);
  // The portal's effects run before this one, so the editor is built by now.
  useEffect(() => {
    if (box === null) return;
    return whenIdle(() => startTransition(() => setBox(null)));
  }, [box]);
  if (box === null) return null;
  // A portal rather than a root of its own: inside the same tree and the same
  // providers, it runs the code a card runs. Into an element never put in the
  // document, so nothing is laid out, focusable or read out; CodeMirror,
  // finding no document around its box, mounts its style sheets on `document`,
  // so mounting them the first time is paid here too.
  return createPortal(
    <div inert>
      {/* `Markdown` rather than `MarkdownView`, which reads the reader's
          settings and asks the server when they are not cached; without a
          slug it runs no reference syntax either, so the two differ only by
          the wrappers todou puts around a few elements. `breaks` as in a
          comment. */}
      <Markdown breaks>{SAMPLE}</Markdown>
      {/* todou's editor rather than orz's: where the reader chose the plain
          box (T-709), so does the card, and no CodeMirror is built for
          nothing. */}
      <MarkdownEditor />
    </div>,
    box,
  );
}
