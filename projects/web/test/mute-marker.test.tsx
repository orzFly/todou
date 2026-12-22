import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UnreadMarker } from "../src/components/issue/unread-marker.tsx";
import { partOf } from "./orz-part.ts";

describe("UnreadMarker muted states (T-372)", () => {
  it.each(["forever", "until_activity", "project"] as const)(
    "dims the count badge and says so for %s",
    (muted) => {
      const { container } = render(
        <UnreadMarker unread unreadComments={3} muted={muted} />,
      );
      const badge = container.querySelector("span");
      expect(badge).toBeTruthy();
      // The Inbox button's badge, in its secondary dress (T-935).
      expect(badge?.getAttribute("data-slot")).toBe("badge");
      expect(partOf(badge, "badge").variant).toBe("secondary");
      expect(badge?.getAttribute("title")).toContain(
        muted === "project"
          ? "the whole project is muted"
          : muted === "until_activity"
            ? "this card is snoozed"
            : "this card is muted",
      );
    },
  );

  it.each(["forever", "until_activity", "project"] as const)(
    "dims the dot for %s",
    (muted) => {
      const { container } = render(
        <UnreadMarker unread unreadComments={0} muted={muted} />,
      );
      const dot = container.querySelector("span");
      expect(dot).toBeTruthy();
      expect(dot?.classList).toContain("bg-muted-foreground");
      expect(dot?.classList).not.toContain("bg-primary");
    },
  );

  it("stays the Inbox button's badge when not muted", () => {
    const { container } = render(
      <UnreadMarker unread unreadComments={3} muted={null} />,
    );
    const badge = container.querySelector("span");
    expect(badge?.getAttribute("data-slot")).toBe("badge");
    expect(partOf(badge, "badge").variant).not.toBe("secondary");
    expect(badge?.getAttribute("title")).toBe(
      "3 new comments since you last viewed",
    );
  });
});

describe("UnreadMarker's shapes (T-935)", () => {
  it("draws the count as UnreadBadge, named and capped", () => {
    const { container } = render(<UnreadMarker unread unreadComments={120} />);
    const badge = container.querySelector("span") as HTMLElement;
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(badge.classList).toContain("h-4");
    expect(badge.textContent).toBe("99+");
    expect(badge.getAttribute("role")).toBe("img");
    expect(badge.getAttribute("aria-label")).toBe(
      "120 new comments since you last viewed",
    );
    expect(badge.hasAttribute("aria-hidden")).toBe(false);
  });

  it("draws event-only news as a filled dot in the count's colour, not a ring", () => {
    const { container } = render(<UnreadMarker unread unreadComments={0} />);
    const dot = container.querySelector("span") as HTMLElement;
    expect(dot.classList).toContain("size-2");
    expect(dot.classList).toContain("rounded-full");
    expect(dot.classList).toContain("bg-primary");
    expect(dot.className).not.toMatch(/\bborder/);
    expect(dot.getAttribute("title")).toBe(
      "new activity since you last viewed",
    );
  });

  it("draws nothing once read", () => {
    const { container } = render(
      <UnreadMarker unread={false} unreadComments={0} />,
    );
    expect(container.innerHTML).toBe("");
  });
});
