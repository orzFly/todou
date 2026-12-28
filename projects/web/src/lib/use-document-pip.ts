import { useCallback, useLayoutEffect, useState } from "react";
import { watchWords } from "@/lib/unfinished-word.ts";

/** The slice of the Document Picture-in-Picture API this app uses. */
type DocumentPictureInPicture = {
  requestWindow: (options?: {
    width?: number;
    height?: number;
  }) => Promise<Window>;
};

/**
 * Desktop Chromium 116+ and desktop Firefox 151+ (MDN browser-compat-data,
 * 2026-10); no Safari, no mobile browser, and nowhere outside a secure
 * context. Read at call time so a test can stub it on `window`.
 */
export function documentPip(): DocumentPictureInPicture | null {
  return (
    (window as { documentPictureInPicture?: DocumentPictureInPicture })
      .documentPictureInPicture ?? null
  );
}

const STYLE_NODES = 'style, link[rel="stylesheet"]';

/** What the root says about this page alone: see `mirrorDocument`. */
const OWN = new Set(["style", "data-orz-page-scrollbar"]);

/**
 * The PiP window opens as a blank document: nothing from this one is
 * inherited. Copy the stylesheets, and keep copying — a lazily loaded chunk
 * injects its CSS into this head after the window opened, and the theme store
 * repaints by rewriting the text of one `<style data-orz-theme>` in place, so
 * a copy follows its original's text and goes when the original does — and
 * mirror the root element's attributes, which is where the theme's scheme,
 * id, variant and style live, so switching theme repaints the window too.
 *
 * Except `style`: it carries this page's scroll-padding, sized to its own
 * header and composer (`useScrollInsets`), and would push every
 * `scrollIntoView` in the window off by that much. And except orz's word that
 * a bar of its own stands in for the browser's: that bar is on this page, and
 * the window would be left without one.
 */
export function mirrorDocument(target: Document): () => void {
  const copies = new WeakMap<Node, Element>();
  const copy = (node: Element) => {
    const clone = node.cloneNode(true) as Element;
    copies.set(node, clone);
    target.head.append(clone);
  };
  for (const node of document.head.querySelectorAll(STYLE_NODES)) copy(node);
  const copyRoot = () => {
    const from = document.documentElement;
    const to = target.documentElement;
    for (const name of to.getAttributeNames()) {
      if (!from.hasAttribute(name)) to.removeAttribute(name);
    }
    for (const name of from.getAttributeNames()) {
      if (!OWN.has(name)) {
        to.setAttribute(name, from.getAttribute(name) ?? "");
      }
    }
  };
  copyRoot();
  const rootObserver = new MutationObserver(copyRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  // A change inside a copied element: its text node edited, or replaced
  // wholesale by a `textContent` write.
  const follow = (node: Node) => {
    const original = node instanceof Element ? node : node.parentElement;
    const clone = original && copies.get(original);
    if (clone && clone.textContent !== original.textContent)
      clone.textContent = original.textContent;
  };
  const headObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (record.target !== document.head) {
        follow(record.target);
        continue;
      }
      for (const node of record.removedNodes) {
        copies.get(node)?.remove();
        copies.delete(node);
      }
      for (const node of record.addedNodes) {
        if (node instanceof Element && node.matches(STYLE_NODES)) copy(node);
      }
    }
  });
  headObserver.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return () => {
    rootObserver.disconnect();
    headObserver.disconnect();
  };
}

/**
 * One always-on-top window for this component's content (T-530). `open`
 * must run inside the click that asked for it — the browser refuses the
 * window without a user activation. The window closes when the component
 * unmounts, so content answered or navigated away from never leaves an
 * empty window behind; and `window` drops back to null whenever the window
 * goes away for any other reason — the user closing it, `close`, or another
 * component opening its own, since a tab holds one at a time.
 */
export function useDocumentPip(): {
  window: Window | null;
  open: (size: { width: number; height: number }) => Promise<void>;
  close: () => void;
} {
  const [pip, setPip] = useState<Window | null>(null);
  // Layout, not passive: the portal's content is committed into the window
  // in the same pass, and has to be styled before the window first paints.
  useLayoutEffect(() => {
    if (!pip) return;
    const stop = mirrorDocument(pip.document);
    watchWords(pip.document);
    const back = () => setPip(null);
    pip.addEventListener("pagehide", back);
    return () => {
      pip.removeEventListener("pagehide", back);
      stop();
      pip.close();
    };
  }, [pip]);
  const open = useCallback(async (size: { width: number; height: number }) => {
    const api = documentPip();
    if (!api) return;
    setPip(await api.requestWindow(size));
  }, []);
  const close = useCallback(() => setPip(null), []);
  return { window: pip, open, close };
}
