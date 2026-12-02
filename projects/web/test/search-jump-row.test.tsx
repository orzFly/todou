import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JumpRowBody } from "../src/components/search/jump-row.tsx";
import { testQueryClient } from "./render.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * happy-dom lays no text out, so the allocation has nothing to read and the
 * component deliberately leaves the DOM alone. These doubles give it a
 * geometry simple enough to compute the expected widths by hand: every
 * character is 7px wide, the ellipsis included, and the row's content box is
 * whatever the case says it is.
 *
 * What they cannot stand in for is the thing the card is about — whether the
 * finished row fits its panel or its page. That is measured in Chromium by
 * scripts/search-wrap-smoke.mjs.
 */
const CHAR = 7;
function installGeometry(width: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-jump-row") ? width : 0;
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: Array.from(text).length * CHAR }),
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
}

const SPELLED = "beta/B-29#comment-209";
const IDENTITY = { slug: "beta", prefix: "B", number: 29, commentId: 209 };

const CODEX = {
  agent: "codex",
  model: "gpt-5.3-codex",
  session_id: "5e1d9a70-3b2c-4f8e-a6d1-9c0b7e2f4a13",
};
const BY_AGENT = {
  author: {
    id: 3,
    login: "bot-one",
    display_name: "Bot One",
    kind: "machine" as const,
    avatar_url: null,
    owner: { id: 1, login: "alice" },
  },
  context: CODEX,
  at: "2026-09-02T03:04:05.000Z",
  hidden: true,
};
const BY_HUMAN = {
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human" as const,
    avatar_url: null,
    owner: null,
  },
  context: null,
  at: "2026-09-02T03:04:05.000Z",
  hidden: false,
};

function renderRow(
  width: number | null,
  byline: typeof BY_AGENT | typeof BY_HUMAN | null = null,
) {
  if (width !== null) installGeometry(width);
  // The byline's avatar reads the viewer's fallback preference.
  return render(
    <QueryClientProvider client={testQueryClient()}>
      <div data-testid="row">
        <JumpRowBody
          icon={<span data-testid="icon" />}
          spelled={SPELLED}
          identity={IDENTITY}
          text="A card that was found"
          byline={byline}
          trailing={<span data-testid="pill" />}
        />
      </div>
    </QueryClientProvider>,
  );
}

const row = (root: HTMLElement) =>
  root.querySelector<HTMLElement>("[data-testid='row']") as HTMLElement;
const block = (root: HTMLElement) =>
  root.querySelector<HTMLElement>("[data-jump-row]") as HTMLElement;
const parts = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>("[data-jump-part]"),
];
const token = (root: HTMLElement) => parts(root)[0];
const byline = (root: HTMLElement) =>
  root.querySelector<HTMLElement>("[data-jump-byline]");
const heads = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLElement>("[style*='width']")].map((element) =>
    Number.parseFloat(element.style.width),
  );

describe("a search row that leads with a ref token", () => {
  it("leaves a row it never had to elide exactly as it was written", () => {
    // 21 characters of ref against a 400px box: nothing is under pressure, so
    // nothing is rewritten and the token is one text node.
    const { container } = renderRow(400);
    const ref = token(container);
    expect(ref.childNodes).toHaveLength(1);
    expect(ref.childNodes[0].nodeType).toBe(Node.TEXT_NODE);
    expect(ref.textContent).toBe(SPELLED);
    expect(heads(container)).toEqual([]);
  });

  it("does nothing at all where there is no text geometry to read", () => {
    const { container } = renderRow(null);
    expect(token(container).childNodes).toHaveLength(1);
    expect(heads(container)).toEqual([]);
  });

  it("shrinks a token nobody can decompose, which is most of the rows", () => {
    // A project offer, an external link and a peeked card all spell something
    // todou never formatted. Leaving those rigid would fix the panel for one
    // row kind out of four.
    installGeometry(100);
    const typed = `${"a".repeat(40)}/`;
    const { container } = render(
      <div>
        <JumpRowBody
          icon={<span />}
          spelled={typed}
          identity={null}
          text="A project"
        />
      </div>,
    );
    const ref = token(container);
    expect(ref.textContent).toBe(typed);
    expect(ref.title).toBe(typed);
    expect(heads(ref)).toHaveLength(1);
    // 100px of budget is room for the 3/3 tier the body chip also has, so the
    // head stops 21px short and three characters survive on the other side.
    expect(heads(ref)[0]).toBeCloseTo(100 - 3 * CHAR, 6);
    expect(ref.lastElementChild?.lastElementChild?.textContent).toBe("aa/");
  });

  it("keeps the middle column as the one that yields first", () => {
    const { container } = renderRow(200);
    expect(parts(container)[1].className).toContain("truncate");
  });

  it("takes its list's ref column, never wider than the room it has (T-879)", () => {
    const column = (width: number | null) => {
      if (width !== null) installGeometry(width);
      const { container, unmount } = render(
        <div>
          <JumpRowBody
            icon={<span />}
            spelled="mirror/9"
            identity={null}
            refColumn="9ch"
            text="A peeked card"
          />
        </div>,
      );
      const found = token(container).style.minWidth;
      unmount();
      vi.restoreAllMocks();
      return found;
    };
    // No geometry to read: the column as it was given.
    expect(column(null)).toBe("9ch");
    // The doubles give the token the whole 100px box, the title being the
    // only other part and the gap unstyled here.
    expect(column(100)).toBe("min(9ch, 100px)");
  });
});

describe("a row that points at a comment (T-869)", () => {
  it("stays one line of three elements when there is no byline", () => {
    const { container } = renderRow(null);
    const children = [...row(container).children];
    expect(children).toHaveLength(3);
    expect(children[0].getAttribute("data-testid")).toBe("icon");
    expect(children[1]).toBe(block(container));
    expect(children[2].getAttribute("data-testid")).toBe("pill");
    expect(container.querySelector("[data-jump-slot]")).toBeNull();
    expect(byline(container)).toBeNull();
  });

  it("signs an agent's comment on a line of its own under the first", () => {
    const { container } = renderRow(null, BY_AGENT);
    const slots = [
      ...row(container).querySelectorAll(":scope > [data-jump-slot]"),
    ];
    expect(slots).toHaveLength(1);
    expect(slots[0].querySelector("[data-testid='icon']")).not.toBeNull();
    // The status shares the first line with the block, so the byline under
    // that line runs beneath it to the row's edge.
    const line = container.querySelector("[data-jump-line]") as HTMLElement;
    expect([...line.children]).toEqual([
      block(container),
      container.querySelector("[data-testid='pill']"),
    ]);

    // The first line is the ref and the title, and nothing else.
    expect(parts(container)).toHaveLength(2);
    expect(block(container).textContent).not.toMatch(/\bby\b/);

    const signed = byline(container) as HTMLElement;
    expect(signed).not.toBeNull();
    expect(signed.parentElement).toBe(line.parentElement);
    expect(line.nextElementSibling).toBe(signed);
    expect(line.contains(signed)).toBe(false);
    expect(signed.textContent).toContain("Bot One");
    expect(signed.textContent).toContain("gpt-5.3-codex");
    expect(
      signed.querySelectorAll("[data-testid='agent-context-badge']"),
    ).toHaveLength(1);
    expect(signed.querySelector("time")?.dateTime).toBe(BY_AGENT.at);
    expect(
      signed.querySelector("[data-testid='hit-hidden-badge']"),
    ).not.toBeNull();
    // The whole row is one link; nothing inside it may be a control.
    expect(container.querySelector("button, a")).toBeNull();
  });

  it("draws no badge and no `hidden` for a person's visible comment", () => {
    const { container } = renderRow(null, BY_HUMAN);
    const signed = byline(container) as HTMLElement;
    expect(signed.textContent).toContain("Alice");
    expect(
      signed.querySelector("[data-testid='agent-context-badge']"),
    ).toBeNull();
    expect(signed.querySelector("[data-testid='hit-hidden-badge']")).toBeNull();
    expect(signed.querySelector("time")?.dateTime).toBe(BY_HUMAN.at);
  });

  it("elides the slug in the middle and leaves the name to the byline", () => {
    // 144px of box, 112px of which never shrinks — `/`, `-29` and
    // `#comment-209`. The 32px left over goes to `beta` (28 full, 21 at its
    // narrowest) and `B` (7, already its narrowest): `beta` gets 25px, an
    // 18px head and its last character.
    const { container } = renderRow(144, BY_AGENT);
    const ref = token(container);
    expect(ref.textContent).toBe(SPELLED);
    expect(ref.title).toBe(SPELLED);
    expect(heads(ref)).toHaveLength(1);
    expect(heads(ref)[0]).toBeCloseTo(25 - CHAR, 6);
    expect(ref.className).not.toContain("wrap-anywhere");
    // Flex breaks lines by content width before anything shrinks, so a
    // standing `flex-wrap` would send the title to a row of its own the
    // moment it outgrew the space left — measured in Chromium, and the reason
    // wrapping is switched on by the allocator rather than left on.
    expect(block(container).className).not.toContain("flex-wrap");
    expect(heads(byline(container) as HTMLElement)).toEqual([]);
  });

  it("wraps only once every run is down to a character each side", () => {
    // 112px immovable plus 28px of minima needs 140px; 139px cannot hold it.
    const { container } = renderRow(139, BY_AGENT);
    const ref = token(container);
    expect(ref.className).toContain("wrap-anywhere");
    expect(block(container).className).toContain("flex-wrap");
    expect(ref.textContent).toBe(SPELLED);
    expect(ref.title).toBe(SPELLED);
    expect(heads(ref)).toHaveLength(1);
    expect(heads(ref)[0]).toBeCloseTo(21 - CHAR, 6);
    expect(heads(byline(container) as HTMLElement)).toEqual([]);
  });
});
