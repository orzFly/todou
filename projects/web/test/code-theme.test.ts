import { ThemeProvider, type ThemeStore } from "@orz/ui/theme";
import { PIERRE_THEME, useSyntaxTheme } from "@orz/ui-code";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTodouThemeStore } from "../src/lib/theme-store.ts";

const stores: ThemeStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** The OS side the store sees, which it reads when it is created. */
function osDark(matches: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener() {},
    removeEventListener() {},
  }));
}

/** `useSyntaxTheme` under todou's own theme store. */
function renderSyntax() {
  const store = createTodouThemeStore();
  stores.push(store);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(ThemeProvider, { store }, children);
  return { store, ...renderHook(() => useSyntaxTheme(), { wrapper }) };
}

describe("useSyntaxTheme under todou's theme store", () => {
  it("fills each slot from its own side under system, whichever side is in view", () => {
    osDark(false);
    const light = renderSyntax();
    act(() =>
      light.store.setPref({ ui: { theme: "solarized", mode: "system" } }),
    );
    expect(light.result.current).toEqual({
      light: "solarized-light",
      dark: "solarized-dark",
    });
    // CSS picks between the two slots, so the side in view changes nothing.
    osDark(true);
    const dark = renderSyntax();
    act(() =>
      dark.store.setPref({ ui: { theme: "solarized", mode: "system" } }),
    );
    expect(dark.result.current).toBe(light.result.current);
  });

  it("fills a one-sided theme's slots from that side even under system", () => {
    osDark(false);
    const { store, result } = renderSyntax();
    act(() => store.setPref({ ui: { theme: "dracula", mode: "system" } }));
    expect(result.current).toEqual({ light: "dracula", dark: "dracula" });
  });

  it("follows the store's pick, also when it changes", () => {
    const { store, result, rerender } = renderSyntax();
    // The default theme's light side brings its own syntax theme; its dark
    // side has none and keeps pierre's.
    expect(result.current).toEqual({
      light: "orz-default-light",
      dark: PIERRE_THEME.dark,
    });
    act(() => store.setPref({ ui: { theme: "nord", mode: "dark" } }));
    rerender();
    expect(result.current).toEqual({ light: "nord", dark: "nord" });
    act(() => store.setPref({ ui: { theme: "github", mode: "system" } }));
    rerender();
    expect(result.current).toEqual({
      light: "github-light",
      dark: "github-dark",
    });
  });
});
