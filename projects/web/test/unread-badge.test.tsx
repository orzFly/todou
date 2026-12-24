import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UnreadBadge } from "../src/components/unread-badge.tsx";
import { partOf } from "./orz-part.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

describe("UnreadBadge", () => {
  it("shows nothing at zero", () => {
    const view = render(<UnreadBadge count={0} />);
    expect(view.container.textContent).toBe("");
    expect(view.container.querySelector("span")).toBeNull();
  });

  it("shows the count as-is up to 99", () => {
    expect(render(<UnreadBadge count={1} />).container.textContent).toBe("1");
    expect(render(<UnreadBadge count={99} />).container.textContent).toBe("99");
  });

  it("caps beyond 99", () => {
    expect(render(<UnreadBadge count={120} />).container.textContent).toBe(
      "99+",
    );
  });

  it("is the library's badge at the count's size, and merges the caller's placement", () => {
    const badge = render(
      <UnreadBadge count={3} className="ml-auto shrink-0" />,
    ).container.querySelector("span") as HTMLElement;
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(look.on(badge)).toMatchObject(look.words("h-4 px-1 tabular-nums"));
    expect(badge.classList.contains("ml-auto")).toBe(true);
    expect(badge.classList.contains("shrink-0")).toBe(true);
  });

  it("stays out of the accessibility tree", () => {
    const badge = render(<UnreadBadge count={3} />).container.querySelector(
      "span",
    );
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
  });

  it("comes back into it when named, carrying the caller's title and role (T-935)", () => {
    const badge = render(
      <UnreadBadge
        count={3}
        role="img"
        aria-label="3 new comments"
        title="3 new comments"
      />,
    ).container.querySelector("span");
    expect(badge?.hasAttribute("aria-hidden")).toBe(false);
    expect(badge?.getAttribute("role")).toBe("img");
    expect(badge?.getAttribute("aria-label")).toBe("3 new comments");
    expect(badge?.getAttribute("title")).toBe("3 new comments");
  });

  it("is secondary when muted, primary otherwise (T-935)", () => {
    const muted = render(
      <UnreadBadge count={3} muted />,
    ).container.querySelector("span");
    expect(partOf(muted, "badge").variant).toBe("secondary");
    const plain = render(<UnreadBadge count={3} />).container.querySelector(
      "span",
    );
    expect(partOf(plain, "badge").variant).not.toBe("secondary");
  });
});
