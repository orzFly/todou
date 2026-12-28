import { ThemeProvider } from "@orz/ui/theme";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import type { Branding } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrandIcons } from "../src/components/brand-icons.tsx";
import { LogoPicture, SiteLogo } from "../src/components/shared/site-logo.tsx";
import { getBranding, setBranding } from "../src/lib/branding.ts";
import { createTodouThemeStore } from "../src/lib/theme-store.ts";

const NONE: Branding = {
  name: null,
  luna: "light-on-white",
  light: null,
  dark: null,
  mono: null,
};
const LIGHT = "/api/branding/light?v=1";
const DARK = "/api/branding/dark?v=1";
const ALL = { ...NONE, light: LIGHT, dark: DARK, mono: "/api/branding/mono" };

afterEach(() => {
  cleanup();
  setBranding(NONE);
  delete document.documentElement.dataset.skin;
  for (const icon of document.querySelectorAll('link[rel="icon"]')) {
    icon.remove();
  }
  localStorage.clear();
  vi.unstubAllGlobals();
});

const srcOf = (container: HTMLElement) =>
  container.querySelector("img")?.getAttribute("src");

function inMode(mode: "light" | "dark", masthead = false) {
  const store = createTodouThemeStore();
  store.setPref({ ui: { theme: store.getThemes()[0]?.id ?? "", mode } });
  return render(
    <ThemeProvider store={store}>
      <SiteLogo masthead={masthead} />
    </ThemeProvider>,
  ).container;
}

describe("SiteLogo", () => {
  it("is todou's own where the instance has none", () => {
    expect(getBranding()).toEqual(NONE);
    expect(inMode("light").textContent).toBe("🥔");
  });

  it("is the one for the theme on screen", () => {
    setBranding(ALL);
    expect(srcOf(inMode("light"))).toBe(LIGHT);
    cleanup();
    expect(srcOf(inMode("dark"))).toBe(DARK);
  });

  it("changes in this tab as an admin changes it", () => {
    const container = inMode("light");
    act(() => setBranding(ALL));
    expect(srcOf(container)).toBe(LIGHT);
    act(() => setBranding(NONE));
    expect(container.textContent).toBe("🥔");
  });

  it("is put the chosen way in the header of a look with a brand on a colour", async () => {
    setBranding(ALL);
    const container = inMode("dark", true);
    // As the store writes it, once the skin's stylesheet is in.
    document.documentElement.dataset.skin = "luna-desk";
    await waitFor(() =>
      expect(
        container.querySelector(".todou-site-logo--as-plate"),
      ).toBeTruthy(),
    );
    expect(srcOf(container)).toBe(LIGHT);
    act(() => setBranding({ ...ALL, luna: "mono" }));
    expect(container.querySelector(".todou-site-logo--as-tint")).toBeTruthy();
    // And elsewhere in that look as in any other.
    cleanup();
    expect(srcOf(inMode("dark"))).toBe(DARK);
  });

  it.each(["plain", "plate", "tint"] as const)(
    "gives way to todou's own where a %s picture does not load",
    (as) => {
      const { container } = render(<LogoPicture logo={{ src: LIGHT, as }} />);
      const picture = container.querySelector("img");
      if (picture === null) throw new Error("no picture");
      fireEvent.error(picture);
      expect(container.textContent).toBe("🥔");
    },
  );
});

describe("BrandIcons", () => {
  const icons = () =>
    [...document.head.querySelectorAll('link[rel="icon"]')].map((icon) =>
      icon.getAttribute("href"),
    );
  const put = (href: string, media?: string) => {
    const icon = document.createElement("link");
    icon.rel = "icon";
    icon.href = href;
    if (media !== undefined) icon.media = media;
    document.head.append(icon);
    return icon;
  };
  const system = (dark: boolean) => {
    const real = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) =>
      query.includes("prefers-color-scheme")
        ? {
            matches: query.includes("dark") === dark,
            media: query,
            addEventListener() {},
            removeEventListener() {},
          }
        : real(query),
    );
  };

  it("leaves alone what the server wrote, where that is right", () => {
    const icon = put(LIGHT);
    setBranding({ ...NONE, light: LIGHT });
    render(<BrandIcons />);
    expect(document.head.querySelector('link[rel="icon"]')).toBe(icon);
  });

  // Firefox takes the last of them, whatever its `media` says.
  it.each([
    [false, LIGHT],
    [true, DARK],
  ])("leaves one, the system's: dark %s", (dark, href) => {
    system(dark);
    put(DARK, "(prefers-color-scheme: dark)");
    put(LIGHT, "(prefers-color-scheme: light)");
    setBranding(ALL);
    render(<BrandIcons />);
    expect(icons()).toEqual([href]);
  });

  it("follows an admin's change, and goes back to todou's own after it", () => {
    put("/todou.svg");
    render(<BrandIcons />);
    expect(icons()).toEqual(["/todou.svg"]);
    act(() => setBranding({ ...NONE, light: LIGHT }));
    expect(icons()).toEqual([LIGHT]);
    act(() => setBranding({ ...NONE, light: "/api/branding/light?v=2" }));
    expect(icons()).toEqual(["/api/branding/light?v=2"]);
    act(() => setBranding(NONE));
    expect(icons()).toEqual(["/todou.svg"]);
  });
});
