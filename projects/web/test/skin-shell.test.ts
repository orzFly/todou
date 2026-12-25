import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_SHELL,
  readSkinShell,
  shellOf,
  subscribeSkinShell,
} from "../src/lib/skin-shell.ts";

afterEach(() => {
  delete document.documentElement.dataset.skin;
});

it("is the default for a theme without a skin, and for a skin that asks nothing", () => {
  expect(shellOf(undefined)).toBe(DEFAULT_SHELL);
  document.documentElement.dataset.skin = "asks-nothing";
  expect(readSkinShell()).toBe(DEFAULT_SHELL);
});

it("says when the skin on the root changes, until it is told to stop", async () => {
  const changed = vi.fn();
  const stop = subscribeSkinShell(changed);
  document.documentElement.dataset.skin = "one";
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  stop();
  document.documentElement.dataset.skin = "two";
  await new Promise((done) => setTimeout(done, 20));
  expect(changed).toHaveBeenCalledTimes(1);
});
