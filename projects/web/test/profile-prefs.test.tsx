import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { ThemeProvider, type ThemeStore } from "@orz/ui/theme";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Me, MePrefs } from "@todou/shared";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { api, meQuery } from "../src/api/queries.ts";
import { boardWidthKey } from "../src/lib/board-width.ts";
import { createTodouThemeStore } from "../src/lib/theme-store.ts";
import {
  AppearanceSettingsPage,
  InboxSettingsPage,
  ProfileSettingsPage,
} from "../src/pages/profile-settings.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { NO_BORDER, todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => vi.restoreAllMocks());

const H1 = "todou-page-title";

/** One setting's radio group, by the name its label gives it. */
const group = async (view: ReturnType<typeof renderSettings>, name: string) =>
  view.findByRole("radiogroup", { name });

/** The option a setting holds, as its radio is named. */
async function chosen(view: ReturnType<typeof renderSettings>, name: string) {
  const radios = within(await group(view, name)).getAllByRole("radio");
  return radios
    .filter((radio) => radio.getAttribute("aria-checked") === "true")
    .map((radio) => radio.getAttribute("id"))
    .map((id) => document.querySelector(`label[for="${id}"]`))
    .map((label) => (label ? spokenText(label as HTMLElement) : null));
}

/** Picks an option the way a pointer does. */
async function pick(
  view: ReturnType<typeof renderSettings>,
  name: string,
  option: string,
) {
  fireEvent.click(
    within(await group(view, name)).getByRole("radio", { name: option }),
  );
}

/** Whether a fallback is drawn on a gradient rather than the theme's square. */
const tinted = (glyph: Element | null | undefined): boolean =>
  glyph instanceof HTMLElement &&
  glyph.style.backgroundImage.includes("linear-gradient");

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-08-28T00:00:00Z",
};

const DEFAULT_PREFS: MePrefs = {
  show_weak_unread: true,
  ref_placement_list: "before",
  ref_placement_board: "own_line",
  ref_placement_detail: "before",
  ref_placement_reference: "before",
  boxed_ref_links: true,
  truncate_ref_title: true,
  show_repeated_ref_title: false,
  open_external_links_in_new_tab: false,
  project_icon_fallback: "colorful_text",
  user_avatar_fallback: "monochrome_text",
  board_column_tint: "header",
  load_external_images: false,
  html_network_access: false,
};

/**
 * Appearance by default: it is where nearly every preference here lives since
 * the settings split into categories (T-557).
 */
function renderSettings(
  prefs: Partial<MePrefs> = {},
  Page: () => ReactElement = AppearanceSettingsPage,
) {
  const client = testQueryClient();
  // Seeded, not fetched: useSuspenseQuery would otherwise suspend on a
  // boundary this bare render does not provide.
  client.setQueryData(meQuery.queryKey, me);
  client.setQueryData(prefsQuery.queryKey, {
    ...DEFAULT_PREFS,
    ...prefs,
  } satisfies MePrefs);
  const { container } = renderWithProviders(<Page />, client);
  return within(container);
}

describe("profile after moving Muted (T-380)", () => {
  it("keeps identity on Profile without fetching the muted list", async () => {
    const getMutes = vi
      .spyOn(api, "getMutes")
      .mockResolvedValue({ projects: [], issues: [] });
    const view = renderSettings({}, ProfileSettingsPage);
    const heading = await view.findByRole("heading", {
      level: 1,
      name: "Profile",
    });
    expect(heading.className).toBe(H1);
    const page = heading.parentElement;
    expect(page?.classList.contains("max-w-lg")).toBe(true);
    expect(
      view.getAllByRole("heading").map((node) => node.textContent),
    ).toEqual(["Profile"]);

    const displayName = view.getByRole<HTMLInputElement>("textbox", {
      name: "Display name",
    });
    const login = view.getByRole<HTMLInputElement>("textbox", {
      name: "Login",
    });
    expect(displayName.value).toBe(me.display_name);
    expect(login.value).toBe(me.login);
    const avatar = view.getByRole("group", { name: "avatar" });
    expect(
      within(avatar).getByRole("button", { name: "Upload…" }),
    ).toBeTruthy();
    const save = view.getByRole<HTMLButtonElement>("button", {
      name: "Save changes",
    });
    expect(save.disabled).toBe(true);
    fireEvent.change(displayName, { target: { value: "Updated user" } });
    expect(save.disabled).toBe(false);

    expect(view.queryByText(/muted/i)).toBeNull();
    expect(getMutes).not.toHaveBeenCalled();
  });
});

describe("the login field (T-799)", () => {
  it("says the rule under the field and the consequence behind its (i)", async () => {
    const view = renderSettings({}, ProfileSettingsPage);
    const login = await view.findByRole<HTMLInputElement>("textbox", {
      name: "Login",
    });
    const rule = document.getElementById(
      login.getAttribute("aria-describedby") ?? "",
    );
    expect(rule?.textContent).toBe(
      "Lowercase letters, digits and dashes, not all digits.",
    );
    // The sentence it replaced named saved filters, which do not exist.
    expect(view.queryByText(/saved filters/)).toBeNull();

    fireEvent.click(view.getByRole("button", { name: "About login" }));
    expect(
      (await screen.findByRole("dialog")).textContent?.replace(/\s+/g, " "),
    ).toBe(
      "Your old login stops working at once, and someone else can take it. Scripts and CLI commands that spell it out need updating.",
    );
  });

  it("will not submit an all-digit login", async () => {
    const update = vi.spyOn(api, "updateMe").mockResolvedValue({
      ...me,
      login: "user-2",
    });
    const view = renderSettings({}, ProfileSettingsPage);
    const login = await view.findByRole<HTMLInputElement>("textbox", {
      name: "Login",
    });
    const save = view.getByRole("button", { name: "Save changes" });

    fireEvent.change(login, { target: { value: "12345" } });
    expect(login.validity.patternMismatch).toBe(true);
    fireEvent.click(save);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(update).not.toHaveBeenCalled();

    // Digits are fine beside a letter; only a login of nothing else reads as
    // a user id.
    fireEvent.change(login, { target: { value: "user-2" } });
    expect(login.validity.patternMismatch).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ login: "user-2" }),
    );
  });

  it("counts as unsaved work while the form differs from the account", async () => {
    const view = renderSettings({}, ProfileSettingsPage);
    const name = await view.findByRole<HTMLInputElement>("textbox", {
      name: "Display name",
    });
    expect(hasUnsavedWork()).toBe(false);
    fireEvent.change(name, { target: { value: "Someone else" } });
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.change(name, { target: { value: me.display_name } });
    expect(hasUnsavedWork()).toBe(false);
  });
});

describe("preferences split into categories (T-557)", () => {
  /** Each h2 heads a group of its own directly under the page's h1. */
  async function sectionsOf(
    view: ReturnType<typeof renderSettings>,
    title: string,
  ) {
    const h1 = await view.findByRole("heading", { level: 1, name: title });
    expect(h1.className).toBe(H1);
    return view.getAllByRole("heading", { level: 2 }).map((node) => {
      const section = node.closest("section");
      expect(section?.parentElement, `${node.textContent}`).toBe(
        h1.parentElement,
      );
      expect(node.getAttribute("data-slot")).toBe("group-heading");
      return node.textContent;
    });
  }

  it("puts the display preferences on Appearance", async () => {
    const view = renderSettings();
    expect(await sectionsOf(view, "Appearance")).toEqual([
      "Issue number placement",
      "Board",
      "References in text",
      "Icons without an image",
      "External content",
      "Text editor",
    ]);
    expect(view.getAllByRole("radiogroup")).toHaveLength(8);
    expect(view.queryByRole("combobox")).toBeNull();
    expect(
      view.queryByRole("switch", { name: "Weak unread hints" }),
    ).toBeNull();
  });

  it("puts the weak-unread toggle on Inbox, its sentence behind an (i)", async () => {
    const view = renderSettings({}, InboxSettingsPage);
    expect(await sectionsOf(view, "Inbox")).toEqual(["Unread indicators"]);
    expect(view.getAllByRole("switch")).toHaveLength(1);
    expect(view.queryByRole("radiogroup")).toBeNull();
    expect(view.queryByText(/a dot on issues/)).toBeNull();
    fireEvent.click(
      view.getByRole("button", { name: "About weak unread hints" }),
    );
    expect((await screen.findByRole("dialog")).textContent).toBe(
      "Show a dot on issues whose only news is events — no new comments — and list them in the Inbox.",
    );
  });
});

describe("the theme on Appearance (T-799)", () => {
  let store: ThemeStore | undefined;
  // The store paints the pick onto <html>, which outlives the render.
  const painted = ["class", "data-theme"];
  afterEach(() => {
    store?.dispose();
    store = undefined;
    localStorage.clear();
    for (const name of painted) document.documentElement.removeAttribute(name);
  });

  it("opens the top bar's menu, which writes the one theme store", async () => {
    store = createTodouThemeStore();
    const client = testQueryClient();
    client.setQueryData(meQuery.queryKey, me);
    client.setQueryData(prefsQuery.queryKey, DEFAULT_PREFS);
    const view = within(
      renderWithProviders(
        <ThemeProvider store={store}>
          <AppearanceSettingsPage />
        </ThemeProvider>,
        client,
      ).container,
    );
    const h1 = await view.findByRole("heading", { level: 1 });
    // The first row of the page, before every group.
    const first = h1.nextElementSibling as HTMLElement;
    expect(first.textContent).toBe("Theme");
    const trigger = within(first).getByRole("button", { name: "Theme" });
    expect(store.getPref().ui?.mode).not.toBe("dark");

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("button", { name: "Dark" }));
    await waitFor(() => expect(store?.getPref().ui?.mode).toBe("dark"));
  });
});

describe("profile display preferences (T-157)", () => {
  it("shows every surface's own placement", async () => {
    const view = renderSettings({ ref_placement_list: "after" });

    expect(await chosen(view, "Issue lists & Inbox")).toEqual(["After title"]);
    expect(await chosen(view, "Board cards")).toEqual(["On its own line"]);
    expect(await chosen(view, "Issue page title")).toEqual(["Before title"]);
    expect(await chosen(view, "Issue references")).toEqual(["Before title"]);
  });

  it("patches only the surface that changed", async () => {
    const spy = vi.spyOn(api, "patchMyPrefs").mockResolvedValue({
      ...DEFAULT_PREFS,
      ref_placement_board: "after",
    });
    const view = renderSettings();
    await pick(view, "Board cards", "After title, in the meta row");

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ ref_placement_board: "after" }),
    );
    expect(spy.mock.calls).toHaveLength(1);
  });

  it("offers a third placement on the board alone", async () => {
    const view = renderSettings();
    const options = async (name: string) =>
      within(await group(view, name))
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("value"));

    expect(await options("Board cards")).toEqual([
      "before",
      "after",
      "own_line",
    ]);
    expect(await options("Issue page title")).toEqual(["before", "after"]);
    // Gone with the select: the line under it restated what the preview shows.
    expect(view.queryByText(/floating title bar/)).toBeNull();
  });

  it("patches a flat surface with its own key too", async () => {
    const spy = vi.spyOn(api, "patchMyPrefs").mockResolvedValue({
      ...DEFAULT_PREFS,
      ref_placement_detail: "after",
    });
    const view = renderSettings();
    await pick(view, "Issue page title", "After title");

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ ref_placement_detail: "after" }),
    );
  });

  it("still carries the weak-unread toggle", async () => {
    const view = renderSettings({}, InboxSettingsPage);
    expect(
      (await view.findByRole("switch", { name: "Weak unread hints" })).dataset
        .state,
    ).toBe("checked");
  });
});

/** The lane drawn beside a Board choice: one sample answers both. */
async function previewColumn(
  view: ReturnType<typeof renderSettings>,
  name = "Column color",
) {
  const control = await group(view, name);
  const column = control
    .closest("section")
    ?.querySelector("[data-appearance-preview] [data-slot=board-column]");
  expect(column).not.toBeNull();
  return column as HTMLElement;
}

describe("board column colour (T-915)", () => {
  it("holds Header only for an account that never chose", async () => {
    const view = renderSettings();
    expect(await chosen(view, "Column color")).toEqual(["Header only"]);
  });

  it("reads Header only from a server that sends no tint", async () => {
    const view = renderSettings({ board_column_tint: undefined });
    expect(await chosen(view, "Column color")).toEqual(["Header only"]);
  });

  it("offers the two tints, in a group of their own", async () => {
    const view = renderSettings();
    const options = within(await group(view, "Column color"))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("id"))
      .map((id) => document.querySelector(`label[for="${id}"]`)?.textContent);
    expect(options).toEqual(["Whole column", "Header only"]);
    const section = (await group(view, "Column color")).closest("section");
    expect(
      within(section as HTMLElement).getByRole("heading", { level: 2 })
        .textContent,
    ).toBe("Board");
    // No (i): the sample beside it says what each one does.
    expect(
      within(section as HTMLElement).queryByRole("button", { name: /^About/ }),
    ).toBeNull();
  });

  it("patches the tint alone when Whole column is picked", async () => {
    const spy = vi.spyOn(api, "patchMyPrefs").mockResolvedValue({
      ...DEFAULT_PREFS,
      board_column_tint: "column",
      load_external_images: false,
      html_network_access: false,
    });
    const view = renderSettings();
    await pick(view, "Column color", "Whole column");

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({ board_column_tint: "column" }),
    );
    expect(spy.mock.calls).toHaveLength(1);
  });

  it("tints the sample column as the choice says, the moment it changes", async () => {
    vi.spyOn(api, "patchMyPrefs").mockReturnValue(new Promise(() => {}));
    const view = renderSettings();
    const column = await previewColumn(view);
    expect(column.getAttribute("data-color")).not.toBeNull();
    const tint = () =>
      partOf(column.closest("[data-slot=board]"), "board").tint;
    expect(tint()).toBe("header");
    expect(column.textContent).toContain("In Progress");

    await pick(view, "Column color", "Whole column");
    await waitFor(() => expect(tint()).toBe("column"));
  });
});

describe("board column width on Appearance (T-941)", () => {
  const KEY = boardWidthKey(me.id);
  afterEach(() => localStorage.clear());

  const classes = (column: HTMLElement) => column.className.split(/\s+/);

  it("holds Medium in a browser that never chose, under Column color", async () => {
    const view = renderSettings();
    expect(await chosen(view, "Column width")).toEqual(["Medium"]);
    const options = within(await group(view, "Column width"))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("id"))
      .map((id) => document.querySelector(`label[for="${id}"]`)?.textContent);
    expect(options).toEqual(["Narrow", "Medium", "Wide"]);
    const section = (await group(view, "Column width")).closest("section");
    expect(
      within(section as HTMLElement)
        .getAllByRole("radiogroup")
        .map((each) => each.getAttribute("aria-labelledby")),
    ).toEqual(["board-column-tint-label", "board-column-width-label"]);
    expect(classes(await previewColumn(view, "Column width"))).toEqual(
      expect.arrayContaining(["w-80", "max-w-full"]),
    );
  });

  it("keeps Wide in this browser, not on the account, and widens the sample", async () => {
    const patch = vi.spyOn(api, "patchMyPrefs");
    const view = renderSettings();
    const column = await previewColumn(view, "Column width");

    await pick(view, "Column width", "Wide");

    await waitFor(() => expect(localStorage.getItem(KEY)).toBe("wide"));
    expect(await chosen(view, "Column width")).toEqual(["Wide"]);
    expect(classes(column)).toContain("w-88");
    expect(classes(column)).not.toContain("w-80");
    expect(patch).not.toHaveBeenCalled();
  });

  it("follows a width picked on a board in another tab", async () => {
    const view = renderSettings();
    expect(await chosen(view, "Column width")).toEqual(["Medium"]);

    localStorage.setItem(KEY, "narrow");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });

    await waitFor(async () =>
      expect(await chosen(view, "Column width")).toEqual(["Narrow"]),
    );
    expect(classes(await previewColumn(view, "Column width"))).toContain(
      "w-72",
    );
  });
});

describe("references-in-text preferences (T-371)", () => {
  const SWITCHES = [
    ["Bordered references", "boxed_ref_links", false],
    ["Shorten long titles", "truncate_ref_title", false],
    ["Title on every mention", "show_repeated_ref_title", true],
    [
      "Open external links in a new tab",
      "open_external_links_in_new_tab",
      true,
    ],
  ] as const;

  it("shows each key's stored value", async () => {
    const view = renderSettings({
      boxed_ref_links: false,
      show_repeated_ref_title: true,
      open_external_links_in_new_tab: true,
    });
    const state = async (name: string) =>
      (await view.findByRole("switch", { name })).dataset.state;

    expect(await state("Bordered references")).toBe("unchecked");
    expect(await state("Shorten long titles")).toBe("checked");
    expect(await state("Title on every mention")).toBe("checked");
    expect(await state("Open external links in a new tab")).toBe("checked");
  });

  it("says nothing the switches and the sample do not show (T-799)", async () => {
    const view = renderSettings();
    const section = within(
      (
        await view.findByRole("heading", { name: "References in text" })
      ).closest("section") as HTMLElement,
    );
    for (const gone of [
      /These reach references inside descriptions/,
      /Timeline rows keep their own look/,
      /shorten to fit their parent container/,
      /Repeated comments keep their reference/,
    ]) {
      expect(view.queryByText(gone)).toBeNull();
    }
    expect(section.queryByRole("button", { name: /^About / })).toBeNull();
  });

  for (const [name, key, next] of SWITCHES) {
    it(`patches ${key} alone`, async () => {
      const spy = vi
        .spyOn(api, "patchMyPrefs")
        .mockResolvedValue({ ...DEFAULT_PREFS, [key]: next });
      const view = renderSettings();
      fireEvent.click(await view.findByRole("switch", { name }));

      await waitFor(() => expect(spy).toHaveBeenCalledWith({ [key]: next }));
      // One key per patch: the server merges shallowly, so a payload carrying
      // a neighbour would overwrite whatever another tab had just set.
      expect(spy.mock.calls).toHaveLength(1);
      expect(Object.keys(spy.mock.calls[0]?.[0] ?? {})).toEqual([key]);
    });
  }
});

/** An element's text without what it hides from assistive tech. */
function spokenText(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent;
}

describe("icons without an image (T-555)", () => {
  it("shows the stored generator for projects and for people", async () => {
    const view = renderSettings({ project_icon_fallback: "monochrome_text" });

    expect(await chosen(view, "Projects")).toEqual(["Monochrome text"]);
    expect(await chosen(view, "People")).toEqual(["Monochrome text"]);
  });

  it("defaults projects to the gradient they already had", async () => {
    const view = renderSettings();
    expect(await chosen(view, "Projects")).toEqual(["Colorful text"]);
  });

  it("offers two generators for projects and one for people", async () => {
    const view = renderSettings();
    const options = async (name: string) =>
      within(await group(view, name))
        .getAllByRole("radio")
        .map((radio) =>
          spokenText(
            document.querySelector(
              `label[for="${radio.getAttribute("id")}"]`,
            ) as HTMLElement,
          ),
        );

    expect(await options("Projects")).toEqual([
      "Monochrome text",
      "Colorful text",
    ]);
    // Only one generator exists for people so far; the row is drawn all the
    // same (T-799#comment-16417, question 8).
    expect(await options("People")).toEqual(["Monochrome text"]);
  });

  it("patches only the project key", async () => {
    const spy = vi.spyOn(api, "patchMyPrefs").mockResolvedValue({
      ...DEFAULT_PREFS,
      project_icon_fallback: "monochrome_text",
    });
    const view = renderSettings();
    await pick(view, "Projects", "Monochrome text");

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith({
        project_icon_fallback: "monochrome_text",
      }),
    );
  });
});

describe("preview under icons without an image (T-558)", () => {
  /** What the samples beside one setting's select are drawn as. */
  async function samples(
    view: ReturnType<typeof renderSettings>,
    name: string,
  ) {
    const row = (await group(view, name)).parentElement?.parentElement;
    const preview = row?.querySelector("[data-fallback-preview]");
    return [...(preview?.querySelectorAll('[data-slot="avatar"]') ?? [])].map(
      (avatar) => {
        const glyph = avatar.querySelector("[data-generator]");
        return {
          shape: partOf(avatar, "avatar").shape,
          generator: glyph?.getAttribute("data-generator"),
          gradient: tinted(glyph),
        };
      },
    );
  }

  it("draws project and people samples beside their own choice", async () => {
    const view = renderSettings();
    const projects = await samples(view, "Projects");
    const people = await samples(view, "People");

    expect(projects.length).toBeGreaterThan(1);
    expect(people.length).toBeGreaterThan(1);
    expect(new Set(projects.map((s) => s.shape))).toEqual(new Set(["square"]));
    expect(new Set(people.map((s) => s.shape))).toEqual(new Set(["circle"]));
  });

  for (const generator of ["colorful_text", "monochrome_text"] as const) {
    it(`draws the project samples with ${generator} when it is chosen`, async () => {
      const view = renderSettings({ project_icon_fallback: generator });
      const projects = await samples(view, "Projects");
      expect(projects.length).toBeGreaterThan(1);
      for (const sample of projects) {
        expect(sample).toMatchObject({
          generator,
          gradient: generator === "colorful_text",
        });
      }
      // People keep their own setting whatever projects are set to.
      for (const sample of await samples(view, "People")) {
        expect(sample).toMatchObject({
          generator: "monochrome_text",
          gradient: false,
        });
      }
    });
  }

  it("redraws the samples as soon as the choice changes", async () => {
    let settle: (prefs: MePrefs) => void = () => {};
    vi.spyOn(api, "patchMyPrefs").mockImplementation(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const view = renderSettings();
    const before = await samples(view, "Projects");
    expect(before.length).toBeGreaterThan(1);
    expect(before.every((s) => s.generator === "colorful_text")).toBe(true);

    await pick(view, "Projects", "Monochrome text");

    // The patch is still unanswered: the redraw comes from the choice itself.
    await waitFor(async () => {
      const after = await samples(view, "Projects");
      expect(after).toHaveLength(before.length);
      expect(after.every((s) => s.generator === "monochrome_text")).toBe(true);
    });
    settle({ ...DEFAULT_PREFS, project_icon_fallback: "monochrome_text" });
  });
});

describe("samples beside the generator options (T-558)", () => {
  /** Each option's label and what its sample is drawn as. */
  async function openOptions(
    view: ReturnType<typeof renderSettings>,
    name: string,
  ) {
    const radios = within(await group(view, name)).getAllByRole("radio");
    return radios.map((radio) => {
      const option = document.querySelector(
        `label[for="${radio.getAttribute("id")}"]`,
      ) as HTMLElement;
      const sample = option.querySelector("[data-generator-sample]");
      const glyph = sample?.querySelector("[data-generator]");
      return {
        label: spokenText(option),
        shape: partOf(sample, "avatar").shape,
        generator: glyph?.getAttribute("data-generator"),
        gradient: tinted(glyph),
      };
    });
  }

  // Each stored value, so an option drawn with the stored choice instead of
  // its own fails under one of them.
  for (const stored of ["colorful_text", "monochrome_text"] as const) {
    it(`draws each project option with its own generator (stored ${stored})`, async () => {
      const view = renderSettings({ project_icon_fallback: stored });
      expect(await openOptions(view, "Projects")).toEqual([
        {
          label: "Monochrome text",
          shape: "square",
          generator: "monochrome_text",
          gradient: false,
        },
        {
          label: "Colorful text",
          shape: "square",
          generator: "colorful_text",
          gradient: true,
        },
      ]);
    });
  }

  it("draws the people option as a round monochrome sample", async () => {
    const view = renderSettings();
    expect(await openOptions(view, "People")).toEqual([
      {
        label: "Monochrome text",
        shape: "circle",
        generator: "monochrome_text",
        gradient: false,
      },
    ]);
  });

  it("names each option by its label alone, the sample being a picture of it", async () => {
    const view = renderSettings();
    const projects = await group(view, "Projects");
    expect(
      within(projects).getByRole("radio", { name: "Colorful text" }),
    ).toBeTruthy();
    expect(
      within(projects).getByRole("radio", { name: "Monochrome text" }),
    ).toBeTruthy();
  });
});

describe("previews under issue number placement and references (T-710)", () => {
  /** The sample drawn under the select it belongs to. */
  async function previewFor(
    view: ReturnType<typeof renderSettings>,
    name: string,
  ) {
    const control = await group(view, name);
    const preview = control.parentElement?.parentElement?.querySelector(
      "[data-appearance-preview]",
    );
    expect(preview, name).not.toBeNull();
    return preview as HTMLElement;
  }

  /** Whether `ref` comes after `title` in the preview's text. */
  function refFollowsTitle(preview: HTMLElement, ref: string, title: string) {
    const text = preview.textContent ?? "";
    expect(text).toContain(ref);
    expect(text).toContain(title);
    return text.indexOf(ref) > text.indexOf(title);
  }

  it.each([
    ["before", false],
    ["after", true],
  ] as const)(
    "draws list rows with the ref %s the title",
    async (placement, follows) => {
      const view = renderSettings({ ref_placement_list: placement });
      const preview = await previewFor(view, "Issue lists & Inbox");
      await waitFor(() =>
        expect(
          refFollowsTitle(preview, "DES-9", "Dark mode for the board"),
        ).toBe(follows),
      );
    },
  );

  it("redraws the sample the moment a placement is picked", async () => {
    vi.spyOn(api, "patchMyPrefs").mockReturnValue(new Promise(() => {}));
    const view = renderSettings({ ref_placement_detail: "before" });
    const preview = await previewFor(view, "Issue page title");
    await waitFor(() =>
      expect(refFollowsTitle(preview, "DES-9", "Dark mode for the board")).toBe(
        false,
      ),
    );
    await pick(view, "Issue page title", "After title");
    await waitFor(() =>
      expect(refFollowsTitle(preview, "DES-9", "Dark mode for the board")).toBe(
        true,
      ),
    );
  });

  it.each([
    ["before", false, false, false],
    ["after", true, true, false],
    // Over the title (T-1085), on a line it shares with the people.
    ["own_line", false, false, true],
  ] as const)(
    "draws a board card with the ref placed %s",
    async (placement, follows, inMeta, onItsLine) => {
      const view = renderSettings({ ref_placement_board: placement });
      const preview = await previewFor(view, "Board cards");
      const title = "Sign-in forgets the page you came from";
      await waitFor(() =>
        expect(refFollowsTitle(preview, "DES-12", title)).toBe(follows),
      );
      expect(
        preview
          .querySelector("[data-card-meta]")
          ?.textContent?.includes("DES-12") ?? false,
      ).toBe(inMeta);
      expect(
        preview.querySelector(".todou-board-card-ref")?.textContent ?? "",
      ).toBe(onItsLine ? "DES-12" : "");
    },
  );

  it("draws an issue reference in the chosen order", async () => {
    const view = renderSettings({ ref_placement_reference: "after" });
    const preview = await previewFor(view, "Issue references");
    await waitFor(() =>
      expect(
        refFollowsTitle(
          preview,
          "DES-12",
          "Sign-in forgets the page you came from",
        ),
      ).toBe(true),
    );
  });

  /** The body sample sits in its group, beside the switches. */
  async function bodyPreview(view: ReturnType<typeof renderSettings>) {
    const heading = await view.findByRole("heading", {
      name: "References in text",
    });
    const preview = heading
      .closest("section")
      ?.querySelector("[data-appearance-preview]");
    expect(preview).not.toBeNull();
    return preview as HTMLElement;
  }

  it.each([
    [false, 1],
    [true, 2],
  ])(
    "repeats a title in the body sample when title-on-every-mention=%s",
    async (repeat, count) => {
      const view = renderSettings({ show_repeated_ref_title: repeat });
      const preview = await bodyPreview(view);
      await waitFor(() =>
        expect(preview.querySelectorAll("[data-issue-link]")).toHaveLength(3),
      );
      expect(
        preview.querySelectorAll('[data-issue-link="12"] [data-ref-title]'),
      ).toHaveLength(count);
    },
  );

  it("draws body references with the border it is set to", async () => {
    const boxedIn = async (boxed: boolean) => {
      const view = renderSettings({ boxed_ref_links: boxed });
      const preview = await bodyPreview(view);
      await waitFor(() =>
        expect(preview.querySelector("[data-issue-link]")).not.toBeNull(),
      );
      const link = preview.querySelector("[data-issue-link]");
      partOf(link, "link-chip");
      const drawn = link?.hasAttribute("data-boxed");
      cleanup();
      return drawn;
    };
    expect(await boxedIn(true)).toBe(true);
    expect(await boxedIn(false)).toBe(false);
  });

  it("asks the server nothing about the made-up cards", async () => {
    const request = vi.spyOn(globalThis, "fetch");
    const view = renderSettings();
    const preview = await bodyPreview(view);
    await waitFor(() =>
      expect(preview.querySelectorAll("[data-issue-link]")).toHaveLength(3),
    );
    // A batched lookup flushes on a macrotask; let one pass.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps every sample out of the tab order and the accessibility tree", async () => {
    const view = renderSettings();
    await bodyPreview(view);
    const previews = document.querySelectorAll("[data-appearance-preview]");
    expect(previews).toHaveLength(6);
    for (const preview of previews) {
      expect(preview.getAttribute("aria-hidden")).toBe("true");
      expect(preview.hasAttribute("inert")).toBe(true);
    }
  });

  it("draws every sample in one frame of its own (T-729)", async () => {
    const view = renderSettings();
    await bodyPreview(view);
    const samples = document.querySelectorAll(
      "[data-appearance-preview], [data-fallback-preview]",
    );
    expect(samples).toHaveLength(8);
    const frames = new Set(
      [...samples].map((sample) => sample.parentElement?.className),
    );
    expect(frames.size).toBe(1);
    for (const sample of samples) partOf(sample.parentElement, "frame");
    // The frame is the only box: the body sample used to draw its own.
    for (const sample of samples) {
      expect(look.on(sample)).toMatchObject(NO_BORDER);
    }
  });
});

describe("External content (T-1021)", () => {
  it.each([
    ["Load external images", "load_external_images"],
    ["Network access for HTML pages", "html_network_access"],
  ] as const)(
    "stores %s under its own key, off until then",
    async (name, key) => {
      const patch = vi
        .spyOn(api, "patchMyPrefs")
        .mockImplementation(async (input) => ({ ...DEFAULT_PREFS, ...input }));
      const view = renderSettings();
      const section = (
        await view.findByRole("heading", { name: "External content" })
      ).closest("section") as HTMLElement;
      expect(within(section).getAllByRole("switch")).toHaveLength(2);
      // The names are all it says.
      expect(within(section).queryByRole("button")).toBeNull();
      const toggle = within(section).getByRole("switch", { name });
      expect(toggle.dataset.state).toBe("unchecked");
      fireEvent.click(toggle);
      await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
      expect(patch).toHaveBeenCalledWith({ [key]: true });
    },
  );
});
