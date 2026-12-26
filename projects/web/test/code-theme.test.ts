import {
  builtinThemes,
  type ColorScheme,
  DEFAULT_SYNTAX,
  resolvePalette,
  settledSyntax,
  syntaxInk,
} from "@orz/themes";
import { ThemeProvider, type ThemeStore } from "@orz/ui/theme";
import { usePierreSyntaxTheme, useSyntaxTheme } from "@orz/ui-code";
import { resolveTheme } from "@pierre/diffs";
import { act, renderHook, waitFor } from "@testing-library/react";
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

/**
 * `useSyntaxTheme` under todou's own theme store, once pierre knows what it
 * names: orz steps a theme's colours to the grounds of the palette, and
 * registers the outcome under a name of its own making.
 */
async function renderSyntax() {
  const store = createTodouThemeStore();
  stores.push(store);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(ThemeProvider, { store }, children);
  const view = renderHook(
    () => ({ slots: useSyntaxTheme(), loaded: usePierreSyntaxTheme() }),
    { wrapper },
  );
  await waitFor(() => expect(view.result.current.loaded).not.toBeNull());
  return { store, slots: () => view.result.current.slots };
}

type Rules = readonly {
  scope?: string | readonly string[];
  settings?: { foreground?: string };
}[];

/**
 * Every colour a TextMate theme writes a scope in, in its order. Where one is
 * no hex, shiki writes another in its place and says which.
 */
function coloursOf(theme: {
  settings?: Rules;
  tokenColors?: Rules;
  colorReplacements?: Record<string, string>;
}): string[] {
  const found = (theme.settings ?? theme.tokenColors ?? []).flatMap(
    ({ scope, settings }) => {
      const colour = scope && settings?.foreground;
      if (!colour) return [];
      return (theme.colorReplacements?.[colour] ?? colour).toLowerCase();
    },
  );
  expect(found.length).toBeGreaterThan(5);
  return found;
}

/** The theme pierre has under `name`, as shiki has read it. */
async function known(name: string) {
  const theme = await resolveTheme(name, "shiki-wasm");
  if (!("textmate" in theme) || theme.textmate === undefined) {
    throw new Error(`${name} is no TextMate theme`);
  }
  return theme.textmate;
}

/** What code is drawn in on one side of a built-in theme of orz's. */
async function coloursOn(id: string, scheme: ColorScheme): Promise<string[]> {
  const theme = builtinThemes.find((each) => each.id === id);
  const palette = theme && resolvePalette(theme, scheme);
  if (!palette) throw new Error(`no ${scheme} side of ${id}`);
  const syntax = palette.syntax ?? DEFAULT_SYNTAX[scheme];
  return coloursOf(
    typeof syntax === "object"
      ? syntax
      : settledSyntax(await known(syntax), syntaxInk(palette.tokens, scheme)),
  );
}

const drawnIn = async (name: string) => coloursOf(await known(name));

describe("useSyntaxTheme under todou's theme store", () => {
  it("fills each slot from its own side under system, whichever side is in view", async () => {
    osDark(false);
    const light = await renderSyntax();
    act(() =>
      light.store.setPref({ ui: { theme: "solarized", mode: "system" } }),
    );
    const slots = light.slots();
    expect(await drawnIn(slots.light)).toEqual(
      await coloursOn("solarized", "light"),
    );
    expect(await drawnIn(slots.dark)).toEqual(
      await coloursOn("solarized", "dark"),
    );
    expect(slots.light).not.toBe(slots.dark);
    // CSS picks between the two slots, so the side in view changes nothing.
    osDark(true);
    const dark = await renderSyntax();
    act(() =>
      dark.store.setPref({ ui: { theme: "solarized", mode: "system" } }),
    );
    expect(dark.slots()).toBe(slots);
  });

  it("fills a one-sided theme's slots from that side even under system", async () => {
    osDark(false);
    const { store, slots } = await renderSyntax();
    act(() => store.setPref({ ui: { theme: "dracula", mode: "system" } }));
    const { light, dark } = slots();
    expect(light).toBe(dark);
    expect(await drawnIn(dark)).toEqual(await coloursOn("dracula", "dark"));
  });

  it("follows the store's pick, also when it changes", async () => {
    const { store, slots } = await renderSyntax();
    for (const scheme of ["light", "dark"] as const) {
      expect(await drawnIn(slots()[scheme])).toEqual(
        await coloursOn("default", scheme),
      );
    }
    act(() => store.setPref({ ui: { theme: "nord", mode: "dark" } }));
    expect(slots().light).toBe(slots().dark);
    expect(await drawnIn(slots().dark)).toEqual(
      await coloursOn("nord", "dark"),
    );
    act(() => store.setPref({ ui: { theme: "github", mode: "system" } }));
    for (const scheme of ["light", "dark"] as const) {
      expect(await drawnIn(slots()[scheme])).toEqual(
        await coloursOn("github", scheme),
      );
    }
  });
});
