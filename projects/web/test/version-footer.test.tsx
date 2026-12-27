import { TooltipProvider } from "@orz/ui/components/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VersionFooter } from "../src/components/footer.tsx";
import { versionChange } from "../src/lib/version.ts";
import { router } from "../src/router.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

const web = vi.hoisted(() => ({ version: "v0.2.0" }));

vi.mock("../src/lib/version.ts", async (original) => ({
  ...(await original<typeof import("../src/lib/version.ts")>()),
  get WEB_VERSION() {
    return web.version;
  },
  REPO_URL: "https://github.com/orzFly/todou",
}));

afterEach(() => {
  web.version = "v0.2.0";
  vi.unstubAllGlobals();
});

const wrap = (children: ReactNode) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
  </QueryClientProvider>
);

const versionServer = (version: string) =>
  (async () =>
    new Response(JSON.stringify({ version }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

describe("VersionFooter", () => {
  it("shows one version when web and server agree", async () => {
    vi.stubGlobal("fetch", versionServer("v0.2.0"));
    render(wrap(<VersionFooter />));
    const link = await screen.findByText("todou v0.2.0");
    expect(link.getAttribute("href")).toBe("https://github.com/orzFly/todou");
    expect(look.on(link)).toMatchObject(look.words("text-muted-foreground"));
    expect(link.getAttribute("title")).toBeNull();
  });

  it("writes what tells the two apart, and a reload, when they differ", async () => {
    web.version = "v0.6.8-753-g10901ac14";
    vi.stubGlobal("fetch", versionServer("v0.6.8-763-g46a361946"));
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => {});
    render(wrap(<VersionFooter />));
    const button = await screen.findByRole("button", { name: "Reload" });
    const link = screen.getByRole("link");
    expect(link.textContent).toBe("todou v0.6.8-753 → 763");
    expect(link.getAttribute("href")).toBe("https://github.com/orzFly/todou");
    for (const part of [link, button]) {
      expect(look.on(part)).toMatchObject(look.words("text-warning-ink"));
    }
    // No explanation, neither a title nor an (i): T-809.
    expect(document.querySelector("[title]")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(1);
    fireEvent.click(button);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(["link", "button"])(
    "holds both versions in full, and no more, in the tooltip of the %s",
    async (role) => {
      web.version = "v0.6.8-753-g10901ac14";
      vi.stubGlobal("fetch", versionServer("v0.6.8-753-g46a361946"));
      render(wrap(<VersionFooter />));
      await screen.findByRole("button");
      expect(screen.queryByRole("tooltip")).toBeNull();
      fireEvent.pointerMove(screen.getByRole(role), { pointerType: "mouse" });
      const tooltip = await screen.findByRole("tooltip");
      expect(tooltip.textContent).toBe(
        "webv0.6.8-753-g10901ac14serverv0.6.8-753-g46a361946",
      );
    },
  );

  it.each([
    ["v0.6.8-753-g10901ac14", "v0.6.8-763-g46a361946", "v0.6.8-753 → 763"],
    ["v0.6.8-753-g10901ac14", "v0.6.9", "v0.6.8-753 → v0.6.9"],
    ["v0.6.8", "v0.6.8-3-g46a361946", "v0.6.8 → v0.6.8-3"],
    ["v0.6.8-753-g10901ac14", "v0.6.9-3-g46a361946", "v0.6.8-753 → v0.6.9-3"],
    // Only the hash, or only uncommitted changes, tells them apart.
    ["v0.6.8-753-g10901ac14", "v0.6.8-753-g46a361946", "10901ac → 46a3619"],
    [
      "v0.6.8-753-g10901ac14",
      "v0.6.8-753-g10901ac14-dirty",
      "v0.6.8-753 → 753-dirty",
    ],
    ["v0.6.8", "v0.6.8-dirty", "v0.6.8 → v0.6.8-dirty"],
    // Not a version `git describe` gives a tag to.
    ["10901ac14", "46a361946", "10901ac14 → 46a361946"],
    ["unknown", "v0.6.8", "unknown → v0.6.8"],
    ["v0.6.8-rc-gate", "v0.6.8", "v0.6.8-rc-gate → v0.6.8"],
  ])("writes %s and %s as %s", (from, to, change) => {
    expect(versionChange(from, to)).toBe(change);
  });

  // happy-dom lays nothing out, so this asks for the styles that keep it so.
  it("keeps a version of any length on one line", async () => {
    web.version = `v0.6.8-${"9".repeat(80)}`;
    const line = look.words("truncate");
    vi.stubGlobal("fetch", versionServer(web.version));
    const agreed = render(wrap(<VersionFooter />));
    expect(look.on(await screen.findByRole("link"))).toMatchObject(line);
    agreed.unmount();
    vi.stubGlobal("fetch", versionServer("v0.6.9"));
    render(wrap(<VersionFooter />));
    await screen.findByRole("button");
    expect(look.on(screen.getByRole("link"))).toMatchObject(line);
  });

  it("degrades to the web version alone when the endpoint is missing", async () => {
    // No stub: the suite's offline fetch 404s /api/version like an old server.
    render(wrap(<VersionFooter />));
    const link = await screen.findByText("todou v0.2.0");
    expect(look.on(link)).toMatchObject(look.words("text-muted-foreground"));
  });
});

describe("board route", () => {
  it("declares fillsViewport so the shell suppresses the footer", () => {
    const board = router.routesById["/authed/projects/$slug/board"];
    expect(board.options.staticData?.fillsViewport).toBe(true);
  });
});
