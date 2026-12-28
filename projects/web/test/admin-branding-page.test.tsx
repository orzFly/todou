import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Branding, Me } from "@todou/shared";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { meQuery, queryClient } from "../src/api/queries.ts";
import { getBranding, setBranding } from "../src/lib/branding.ts";
import { router } from "../src/router.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";
import "./render.tsx";

// What the browser draws is for `scripts/branding-smoke.mjs`: there is no
// canvas here. A file goes through as the picture it would become.
const drawn = vi.hoisted(() => ({ kind: "drawn" as string }));
vi.mock("../src/lib/brand-image.ts", async (original) => ({
  ...(await original<typeof import("../src/lib/brand-image.ts")>()),
  drawBrandLogo: async (_logo: string, file: File) =>
    drawn.kind === "drawn"
      ? { kind: "drawn", image: file, touch: file }
      : { kind: drawn.kind },
}));

const admin: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: true,
  created_at: "2026-01-01T00:00:00Z",
};

const NONE: Branding = {
  name: null,
  luna: "light-on-white",
  opening: "potato",
  light: null,
  dark: null,
  mono: null,
};
const LIGHT = "/api/branding/light?v=1";

type Reply = { status: number; body?: unknown };

/** The server the page talks to; `refuse` answers a write first. */
function serve(
  start: Branding,
  refuse?: (method: string, path: string) => Reply | undefined,
) {
  let brand = start;
  const writes: { method: string; path: string; body: unknown }[] = [];
  const reply = ({ status, body }: Reply) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      "http://localhost",
    );
    const method = (init?.method ?? "GET").toUpperCase();
    if (pathname === "/api/me") return reply({ status: 200, body: admin });
    if (!pathname.startsWith("/api/admin/branding")) {
      return reply({
        status: 404,
        body: { error: { code: "not_found", message: "not stubbed" } },
      });
    }
    if (method === "GET") return reply({ status: 200, body: brand });
    const body =
      init?.body instanceof FormData
        ? [...init.body.keys()]
        : typeof init?.body === "string"
          ? JSON.parse(init.body)
          : undefined;
    writes.push({ method, path: pathname, body });
    const refusal = refuse?.(method, pathname);
    if (refusal !== undefined) return reply(refusal);
    const logo = pathname.split("/")[4];
    if (method === "PATCH") brand = { ...brand, ...body };
    if (method === "PUT") {
      brand = { ...brand, [logo]: `/api/branding/${logo}?v=${writes.length}` };
    }
    if (method === "DELETE") brand = { ...brand, [logo]: null };
    return reply({ status: 200, body: brand });
  };
  return writes;
}

async function openPage(start: Branding, refuse?: Parameters<typeof serve>[1]) {
  const writes = serve(start, refuse);
  setBranding(start);
  queryClient.setQueryData(meQuery.queryKey, admin);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  void router
    .navigate({ href: "/admin/branding", replace: true })
    .catch(() => undefined);
  await screen.findByRole("heading", { level: 1, name: "Branding" });
  return writes;
}

const nameField = () => screen.getByLabelText("Name") as HTMLInputElement;
const save = () =>
  screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
const row = (noun: string) => within(screen.getByRole("group", { name: noun }));
const way = (name: string) => screen.getByRole("radio", { name });
const ground = (noun: string) =>
  screen
    .getByRole("group", { name: noun })
    .querySelector(".todou-branding-ground img")
    ?.getAttribute("src") ?? null;
const pick = (noun: string, type = "image/svg+xml") => {
  const input = screen
    .getByRole("group", { name: noun })
    .querySelector('input[type="file"]');
  if (input === null) throw new Error("no file input");
  fireEvent.change(input, {
    target: { files: [new File(["x"], "logo", { type })] },
  });
};

afterEach(() => {
  drawn.kind = "drawn";
  cleanup();
  queryClient.clear();
  setBranding(NONE);
  restoreAppRouterPage();
});
afterAll(teardownAppRouter);

describe("Administration → Branding", () => {
  it("is todou's while nothing is set, with nothing to choose for Luna Desk", async () => {
    await openPage(NONE);
    expect(nameField().value).toBe("");
    expect(nameField().placeholder).toBe("todou");
    expect(save().disabled).toBe(true);
    expect(
      screen.queryByRole("radiogroup", { name: "On Luna Desk" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
  });

  it("saves the name, and shows it over the page at once", async () => {
    const writes = await openPage(NONE);
    fireEvent.change(nameField(), { target: { value: " Riverside " } });
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(save());
    await waitFor(() =>
      expect(
        within(screen.getByRole("banner")).getByRole("link", {
          name: "Riverside",
        }),
      ).toBeTruthy(),
    );
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/api/admin/branding",
        body: { name: "Riverside" },
      },
    ]);
    expect(nameField().value).toBe("Riverside");
    expect(hasUnsavedWork()).toBe(false);
    await waitFor(() =>
      expect(document.title).toBe("Branding · Administration · Riverside"),
    );
  });

  it("takes the name away when the field is emptied", async () => {
    const writes = await openPage({ ...NONE, name: "Riverside" });
    fireEvent.change(nameField(), { target: { value: "  " } });
    fireEvent.click(save());
    await waitFor(() => expect(getBranding().name).toBeNull());
    expect(writes[0]?.body).toEqual({ name: null });
  });

  it("says under the field why a name was refused, and keeps it", async () => {
    await openPage(NONE, () => ({
      status: 422,
      body: {
        error: {
          code: "validation_failed",
          message: "refused",
          details: [{ path: ["name"], message: "must be one line of text" }],
        },
      },
    }));
    fireEvent.change(nameField(), { target: { value: "Riverside" } });
    fireEvent.click(save());
    expect(await screen.findByText("must be one line of text")).toBeTruthy();
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(nameField().value).toBe("Riverside");
  });

  it("sends a logo as it is picked, and shows it on both grounds", async () => {
    const writes = await openPage(NONE);
    pick("light logo");
    await waitFor(() => expect(ground("light logo")).toContain("light?v="));
    expect(writes).toEqual([
      {
        method: "PUT",
        path: "/api/admin/branding/light",
        body: ["image", "touch"],
      },
    ]);
    // What a dark theme will show, there being no dark logo.
    expect(ground("dark logo")).toBe(ground("light logo"));
    expect(ground("single-color logo")).toBeNull();
    expect(getBranding().light).toBe(ground("light logo"));
  });

  it("asks before it removes one, and names it", async () => {
    const writes = await openPage({ ...NONE, light: LIGHT });
    fireEvent.click(
      row("light logo").getByRole("button", { name: "Remove… light logo" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove the light logo?",
    });
    expect(writes).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(getBranding().light).toBeNull());
    expect(writes[0]?.method).toBe("DELETE");
  });

  it.each([
    ["wrong-type", /Must be an SVG image/],
    ["undecodable", /Couldn't read that image/],
    ["too-large", /Couldn't get this under the 1 MB limit/],
  ])("sends nothing of a file that is %s", async (kind, words) => {
    const writes = await openPage(NONE);
    drawn.kind = kind;
    pick("single-color logo");
    expect(await screen.findByText(words)).toBeTruthy();
    expect(writes).toEqual([]);
  });

  describe("on Luna Desk", () => {
    it("offers the ways there is a logo for", async () => {
      await openPage({ ...NONE, light: LIGHT });
      const open = ["Light", "Light, on white", "Dark", "Single color"].map(
        (name) => !(way(name) as HTMLButtonElement).disabled,
      );
      expect(open).toEqual([true, true, false, false]);
      expect(way("Light, on white").getAttribute("aria-checked")).toBe("true");
    });

    it("saves the choice", async () => {
      const writes = await openPage({ ...NONE, light: LIGHT, mono: "/m" });
      fireEvent.click(way("Single color"));
      expect(save().disabled).toBe(false);
      fireEvent.click(save());
      await waitFor(() => expect(getBranding().luna).toBe("mono"));
      expect(writes[0]?.body).toEqual({ luna: "mono" });
      await waitFor(() => expect(save().disabled).toBe(true));
    });

    it("shows what is drawn once the chosen logo is gone, and that is no change", async () => {
      await openPage({ ...NONE, light: LIGHT, luna: "mono" });
      expect(way("Light, on white").getAttribute("aria-checked")).toBe("true");
      expect(save().disabled).toBe(true);
    });
  });

  describe("opening screen", () => {
    const picked = () =>
      within(screen.getByRole("radiogroup", { name: "Opening screen" }))
        .getAllByRole("radio")
        .map((radio) => [
          radio.getAttribute("value"),
          radio.getAttribute("aria-checked") === "true",
        ]);

    it("offers the logo once there is one to draw", async () => {
      await openPage(NONE);
      expect(picked()).toEqual([
        ["potato", true],
        ["none", false],
      ]);
      pick("dark logo", "image/png");
      await waitFor(() =>
        expect(picked()).toEqual([
          ["potato", true],
          ["logo", false],
          ["none", false],
        ]),
      );
    });

    it("saves the choice, and nothing beside it", async () => {
      const writes = await openPage({ ...NONE, light: LIGHT });
      fireEvent.click(way("Logo"));
      expect(save().disabled).toBe(false);
      fireEvent.click(save());
      await waitFor(() => expect(getBranding().opening).toBe("logo"));
      expect(writes.map(({ body }) => body)).toEqual([{ opening: "logo" }]);
      await waitFor(() => expect(save().disabled).toBe(true));
    });

    it("shows the potato again once the logo is gone, and that is no change", async () => {
      await openPage({ ...NONE, opening: "logo" });
      expect(picked()).toEqual([
        ["potato", true],
        ["none", false],
      ]);
      expect(save().disabled).toBe(true);
    });
  });
});
