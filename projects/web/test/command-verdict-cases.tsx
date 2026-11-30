import { act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VERDICT_DELAY_MS } from "../src/components/shared/command-errors.tsx";
import { cmPressKey, cmSetValue } from "./cm.ts";

/**
 * T-805's "say a command is broken once the draft is still", the same for
 * both places that read slash commands: the comment box and the new-issue
 * page. `open` mounts the page with its editor ready, on real timers.
 */
export function commandVerdictCases(
  open: () => Promise<{
    container: HTMLElement;
    submit: () => HTMLButtonElement;
    /** How many sends reached the server. */
    sent: () => number;
  }>,
) {
  afterEach(() => vi.useRealTimers());

  async function ready() {
    const page = await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    return page;
  }

  const type = (page: { container: HTMLElement }, text: string) =>
    act(() => cmSetValue(page.container, text));
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const errors = (page: { container: HTMLElement }) =>
    [...page.container.querySelectorAll('p[role="alert"]')].filter((p) =>
      p.textContent?.startsWith("/"),
    );
  const judged = (page: {
    container: HTMLElement;
    submit: () => HTMLButtonElement;
  }) => ({
    errors: errors(page).length,
    disabled: page.submit().disabled,
    says: page.submit().textContent?.includes("Fix the command") ?? false,
  });

  it("says nothing about a line being typed until the draft is still", async () => {
    const page = await ready();
    type(page, "/label b");
    wait(VERDICT_DELAY_MS - 1);
    expect(judged(page)).toEqual({ errors: 0, disabled: false, says: false });
    wait(1);
    expect(judged(page)).toEqual({ errors: 1, disabled: true, says: true });
  });

  it("takes the report away the moment the line is fixed", async () => {
    const page = await ready();
    type(page, "/label b");
    wait(VERDICT_DELAY_MS);
    expect(errors(page)).toHaveLength(1);
    type(page, "/label bug");
    expect(judged(page)).toEqual({ errors: 0, disabled: false, says: false });
  });

  it("says nothing while the author keeps typing", async () => {
    const page = await ready();
    for (const text of [
      "/label b",
      "/label bx",
      "/label bxy",
      "/label bxyz",
      "/label bxyz1",
      "/label bxyz12",
    ]) {
      type(page, text);
      wait(VERDICT_DELAY_MS / 2);
      expect(errors(page)).toHaveLength(0);
    }
  });

  it("judges at once on Mod-Enter, and sends nothing", async () => {
    const page = await ready();
    type(page, "/label b");
    wait(VERDICT_DELAY_MS / 4);
    act(() => {
      cmPressKey(page.container, "Enter", { ctrlKey: true });
    });
    expect(errors(page)).toHaveLength(1);
    // The editor marks the line the block reports, without its own wait.
    expect(
      page.container.querySelectorAll(".cm-command-line-broken"),
    ).toHaveLength(1);
    expect(page.sent()).toBe(0);
  });

  it("judges at once on the button, and sends nothing", async () => {
    const page = await ready();
    type(page, "/label b");
    wait(VERDICT_DELAY_MS / 4);
    act(() => page.submit().click());
    expect(errors(page)).toHaveLength(1);
    expect(page.sent()).toBe(0);
  });
}
