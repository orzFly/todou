import { formatTimestamp } from "@orz/ui/components/timestamp";
import { expect } from "vitest";
import {
  COMMENT_HEADER_ACTION,
  COMMENT_HEADER_ANCHOR,
  COMMENT_HEADER_IDENTITY,
  COMMENT_HEADER_LINE,
  COMMENT_HEADER_WORDS,
} from "../src/components/shared/comment-header-meta.tsx";

/**
 * What every comment header has to show since T-435, shared by the suites
 * that reach one: the timeline and hover cards in comment-header-meta, the
 * four spec-document entry points in comment-header-meta-spec, and the
 * optimistic states in comment-header-meta-optimistic.
 */

/**
 * The end of a settled header, with the two links in it: the id, which is the
 * selectable token, and the time (T-1275).
 */
export function metaLinks(root: ParentNode, href: string) {
  const links = [
    ...root.querySelectorAll<HTMLAnchorElement>(
      `[data-testid='comment-header-meta'] a[href='${href}']`,
    ),
  ];
  const link = links.find((each) => each.querySelector("time"));
  return {
    links,
    link,
    id: links.find((each) => each.classList.contains("select-all")),
    stamp: link?.querySelector("time") ?? undefined,
  };
}

/**
 * That nothing in a header stands after its time: all of them end on one line
 * down the page (T-1275).
 */
export function expectTimeLast(root: ParentNode) {
  const row = headerRowOf(root);
  const meta = row.querySelector("[data-testid='comment-header-meta']");
  expect(row.lastElementChild?.lastElementChild).toBe(meta);
  expect(meta?.lastElementChild?.querySelector("time")).not.toBeNull();
}

/**
 * Asserted as exact text rather than as "contains a number", because
 * `T-435#comment-12`, `#12` and `comment by…` all contain one.
 */
export function expectHeaderMeta(
  root: ParentNode,
  href: string,
  id: number,
  createdAt: string,
) {
  const { links, link, id: token, stamp } = metaLinks(root, href);
  // Both go to the same place, so the keyboard stops at the time alone.
  expect(links).toEqual([token, link]);
  expect(token?.getAttribute("tabindex")).toBe("-1");
  // Navigation is a link, not a handler hung on a button.
  expect(link?.tagName).toBe("A");
  expectTimeLast(root);
  // One selectable token holding the suffix alone — the timestamp is a
  // sibling, so a drag across the id copies neither it nor the author. Never
  // `#12`: in a body that is an issue reference.
  expect(token?.textContent).toBe(`#comment-${id}`);
  expect(token?.querySelector("time")).toBeNull();
  expect(stamp?.textContent).toBe(formatTimestamp(createdAt));
  expect(stamp?.getAttribute("datetime")).toBe(
    new Date(createdAt).toISOString(),
  );
  // The full instant for a reader, never the ISO string the server sent.
  expect(stamp?.getAttribute("title")).toBeTruthy();
  expect(stamp?.getAttribute("title")).not.toBe(createdAt);
  // The id reads first, the time follows it.
  expect(
    (token?.compareDocumentPosition(stamp as Node) ?? 0) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  return { link, idToken: token, stamp };
}

/** The row a header draws itself in, found through the meta it is built around. */
export function headerRowOf(root: ParentNode): HTMLElement {
  const meta = root.querySelector<HTMLElement>(
    "[data-testid='comment-header-meta']",
  );
  expect(meta, "no comment header in this subtree").not.toBeNull();
  // One level further out than the meta's own parent: T-487 put a box around
  // the participants that share the header's baseline, so the row can centre
  // them as a group instead of hanging them from the top of the buttons.
  const line = meta?.parentElement ?? null;
  expect(line, "the meta is not a child of a header line").not.toBeNull();
  expectClasses(line as Element, COMMENT_HEADER_LINE, "the header line");
  const row = line?.parentElement ?? null;
  expect(row, "the header line is not a child of a header row").not.toBeNull();
  return row as HTMLElement;
}

/** What the row lays out: the line's children, and those of its end. */
export function headerItems(row: HTMLElement): Element[] {
  return [...(row.firstElementChild?.children ?? [])].flatMap((child) =>
    child.matches("[data-testid='comment-header-meta']")
      ? [child, ...child.children]
      : [child],
  );
}

/**
 * That a mark — `sending…`, `resolved` — is on the header's text line, and
 * before the time.
 */
export function expectOnTextLine(row: HTMLElement, text: string) {
  const mark = headerItems(row).find((child) => child.textContent === text);
  expect(mark, `no ${text} in this header`).toBeTruthy();
  expectTimeLast(row.parentElement as HTMLElement);
}

function expectClasses(element: Element, classes: string, what: string) {
  const held = [...element.classList];
  for (const token of classes.split(" ")) {
    expect(held, `${what} is missing ${token}`).toContain(token);
  }
}

/**
 * That a header takes its narrow shape below `sm` the way the other six do
 * (T-445, T-696) — one shared vocabulary reaching every entry point, rather
 * than six copies free to drift apart, which is what the card's "all seven
 * behave alike" criteria would otherwise have to re-prove one surface at a
 * time.
 *
 * Geometry is not asserted here and cannot be: happy-dom computes no layout,
 * so what each class *does* is graded in the browser by
 * scripts/user-baseline-smoke.mjs. This grades only which elements carry it.
 */
export function expectSplitHeader(
  row: HTMLElement,
  expected: {
    /** Text each of these has to find inside the identity group. */
    identity: string[];
    /**
     * What the reader may do here, already found — each entry point names its
     * own controls, and a selector general enough for all six would stop
     * telling them apart.
     */
    actions?: Array<Element | null | undefined>;
    /** Whether the identity group holds a spec annotation's anchor. */
    anchor?: true;
  },
) {
  // One line and nothing beside it, so that the time is the end of the row.
  expect(row.children).toHaveLength(1);

  const identity = headerItems(row).filter(
    (child) => child.className === COMMENT_HEADER_IDENTITY,
  );
  expect(identity, "expected exactly one identity group").toHaveLength(1);
  const group = identity[0] as HTMLElement;
  expect(group.querySelector("a[href^='/users/']")).not.toBeNull();
  for (const text of expected.identity) {
    expect(group.textContent).toContain(text);
  }
  // The meta is what wraps when the author and the time do not fit side by
  // side, so it stays out of the author's group. A state mark stays out too,
  // which the suites check with `expectOnTextLine`.
  expect(group.querySelector("[data-testid='comment-header-meta']")).toBeNull();

  if (expected.anchor) {
    const anchors = [...group.children].filter((child) =>
      /· v\d/.test(child.textContent ?? ""),
    );
    expect(anchors, "expected exactly one anchor in the group").toHaveLength(1);
    // What keeps the anchor on one line while the name still has letters to
    // give (T-826).
    expectClasses(anchors[0] as Element, COMMENT_HEADER_ANCHOR, "the anchor");
  }

  for (const action of expected.actions ?? []) {
    expect(action, "an expected action is not rendered").toBeTruthy();
    // Icons on the middle of the line, words on its baseline.
    expect(
      [COMMENT_HEADER_ACTION, COMMENT_HEADER_WORDS].some((classes) =>
        classes
          .split(" ")
          .every((token) => action?.parentElement?.classList.contains(token)),
      ),
      "an action stands in neither of a header's boxes",
    ).toBe(true);
    expect(
      row
        .querySelector("[data-testid='comment-header-meta']")
        ?.contains(action as Node),
      "an action is not at the end of the header",
    ).toBe(true);
  }
  expectTimeLast(row.parentElement as HTMLElement);
}
