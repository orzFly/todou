import { FrameBar } from "@orz/ui/components/frame";
import { AudioPlayer } from "@orz/ui-content/attachment";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({
  orz: ["frame", "media-controls"],
  extra: '@import "./skins/luna-desk/skin.css";',
});

const barOf = (container: HTMLElement): Element => {
  const bar = container.querySelector(".orz-media-controls");
  if (bar === null) throw new Error("the sound has no bar");
  return bar;
};

// The header's own line is under it: a second one on the bar draws it double.
it("draws one line between a sound's header and its bar", () => {
  const { container } = render(
    <AudioPlayer
      src="/one.wav"
      title="one.wav"
      header={<FrameBar>one.wav</FrameBar>}
    />,
  );
  const header = container.querySelector(".orz-frame-bar");
  if (header === null) throw new Error("the sound has no header");
  expect(look.on(header)["border-bottom-width"]).toBe("1px");
  expect(look.on(barOf(container))["border-top-width"]).toBe("0");
});
