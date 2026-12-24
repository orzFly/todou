import { cleanup, render, screen } from "@testing-library/react";
import type { MuteReason } from "@todou/shared";
import { afterEach, describe, expect, it } from "vitest";
import { UnreadMarker } from "../src/components/issue/unread-marker.tsx";
import { partOf } from "./orz-part.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => cleanup());

const futureValues = ["future_value", "constructor", "__proto__"];
const malformedValues = ["", 7, false, {}, []];

describe("UnreadMarker mute reason compatibility", () => {
  it.each(futureValues)(
    "labels unknown mute %s neutrally in both markers",
    (value) => {
      const view = render(
        <UnreadMarker unread unreadComments={3} muted={value as MuteReason} />,
      );
      const label = `3 new comments since you last viewed — mute reason: ${value}`;
      const badge = screen.getByRole("img");
      // The binary project/card fallback fails the exact title and accessible
      // name: future reasons must never be described as a card mute.
      expect(badge.title).toBe(label);
      expect(badge.getAttribute("aria-label")).toBe(label);
      expect(badge.title).not.toContain("this card is muted");
      // Dimmed as any muted card's count is (T-372): the secondary badge.
      expect(partOf(badge, "badge").variant).toBe("secondary");

      view.rerender(
        <UnreadMarker unread unreadComments={0} muted={value as MuteReason} />,
      );
      const dot = view.container.querySelector("span") as HTMLElement;
      expect(dot.title).toBe(
        `new activity since you last viewed — mute reason: ${value}`,
      );
      expect(look.on(dot)).toMatchObject(look.words("bg-muted-foreground"));
    },
  );

  it.each([
    ["project", " — the whole project is muted"],
    ["forever", " — this card is muted"],
    ["until_activity", " — this card is snoozed"],
  ] as const)("keeps known mute text for %s", (muted, suffix) => {
    const view = render(
      <UnreadMarker unread unreadComments={1} muted={muted} />,
    );
    const label = `1 new comment since you last viewed${suffix}`;
    expect(screen.getByRole("img").title).toBe(label);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe(label);
    view.rerender(<UnreadMarker unread unreadComments={0} muted={muted} />);
    expect(view.container.querySelector("span")?.title).toBe(
      `new activity since you last viewed${suffix}`,
    );
  });

  it.each([{}, { muted: undefined }, { muted: null }])(
    "preserves no-mute behavior for %j",
    (props) => {
      const view = render(
        <UnreadMarker unread unreadComments={101} {...props} />,
      );
      const badge = screen.getByRole("img");
      expect(badge.title).toBe("101 new comments since you last viewed");
      expect(badge.getAttribute("aria-label")).toBe(badge.title);
      expect(badge.textContent).toBe("99+");
      expect(partOf(badge, "badge").variant).not.toBe("secondary");
      view.rerender(<UnreadMarker unread unreadComments={0} {...props} />);
      const dot = view.container.querySelector("span") as HTMLElement;
      expect(dot.title).toBe("new activity since you last viewed");
      expect(look.on(dot)).toMatchObject(look.words("bg-primary"));
      view.rerender(
        <UnreadMarker unread={false} unreadComments={0} {...props} />,
      );
      expect(view.container.innerHTML).toBe("");
    },
  );

  it.each(malformedValues.map((value) => ({ value })))(
    "throws TypeError for malformed non-null mute %j",
    ({ value }) => {
      expect(() =>
        render(
          <UnreadMarker
            unread={false}
            unreadComments={0}
            muted={value as MuteReason}
          />,
        ),
      ).toThrow(TypeError);
    },
  );
});
