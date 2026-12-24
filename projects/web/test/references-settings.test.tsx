import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Project, ReferenceConfig } from "@todou/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { ReferencesSection } from "../src/pages/project-settings.tsx";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { partOf } from "./orz-part.ts";
import { todouLook } from "./todou-look.ts";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const baseConfig: ReferenceConfig = {
  format: { prefix: null, history: [] },
  autolinks: [
    { id: 5, prefix: "JIRA-", url_template: "https://jira.example/<num>" },
  ],
};

function renderSection(
  config: ReferenceConfig = baseConfig,
  viewerRole: Project["viewer_role"] = "admin",
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(referenceConfigQuery("todou").queryKey, config);
  client.setQueryData(projectQuery("todou").queryKey, {
    viewer_role: viewerRole,
  } as Project);
  const view = render(
    <QueryClientProvider client={client}>
      <ReferencesSection slug="todou" />
    </QueryClientProvider>,
  );
  return { view, client };
}

type Call = { url: string; method: string; body?: string };

function stubFetch(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({
      url: String(input),
      method,
      body: init?.body === undefined ? undefined : String(init.body),
    });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (method === "POST") {
      return new Response(
        JSON.stringify({ id: 9, ...JSON.parse(String(init?.body)) }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }
    // Invalidation refetches the config; keep the list stable.
    return new Response(JSON.stringify(baseConfig), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
  return calls;
}

const look = await todouLook();

const preview = () => screen.getByTestId("ref-format-preview").textContent;
/** A ref, so monospace like every other one on screen (T-757). */
const expectMonospacePreview = () =>
  expect(look.on(screen.getByTestId("ref-format-preview"))).toMatchObject(
    look.words("font-mono"),
  );
const prefixInput = () =>
  screen.getByRole("textbox", {
    name: "Issue reference format",
  }) as HTMLInputElement;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ReferencesSection", () => {
  it("shows the current format, rules, and a live preview", () => {
    const { view } = renderSection();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "References",
    );
    expect(preview()).toBe("#76");
    expectMonospacePreview();
    expect(view.container.textContent).toContain("JIRA-");
    expect(view.container.textContent).toContain("https://jira.example/<num>");

    fireEvent.change(prefixInput(), { target: { value: "t" } });
    // Uppercased on input; preview follows the draft.
    expect(prefixInput().value).toBe("T");
    expect(preview()).toBe("T-76");
  });

  it("leaves the prefix alone while an input method composes it", () => {
    renderSection();
    const input = prefixInput();
    fireEvent.compositionStart(input);
    fireEvent.input(input, { target: { value: "gar " }, isComposing: true });
    expect(input.value).toBe("gar ");
    fireEvent.compositionEnd(input);
    expect(input.value).toBe("GAR");
  });

  it("saves the format via PUT and disables Save while clean", async () => {
    const calls = stubFetch();
    renderSection();
    const save = screen.getByRole("button", {
      name: "Save",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(prefixInput(), { target: { value: "T" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT");
      expect(put?.url).toContain("/projects/todou/references/format");
      expect(put?.body).toBe(JSON.stringify({ prefix: "T" }));
    });
    expect(toast.success).toHaveBeenCalledWith("Reference format updated");
  });

  it("adds an autolink through the API", async () => {
    const calls = stubFetch();
    renderSection();
    const add = screen.getByRole("button", {
      name: "Add",
    }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Prefix"), {
      target: { value: "GH-" },
    });
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("URL template"), {
      target: { value: "https://tracker.example/issues/<num>" },
    });
    fireEvent.click(add);
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST");
      expect(post?.url).toContain("/projects/todou/references/autolinks");
      expect(post?.body).toBe(
        JSON.stringify({
          prefix: "GH-",
          url_template: "https://tracker.example/issues/<num>",
        }),
      );
    });
  });

  it("removes an autolink at once, and Undo makes the same one again", async () => {
    const calls = stubFetch();
    renderSection();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove autolink JIRA-" }),
    );
    await waitFor(() => {
      const del = calls.find((c) => c.method === "DELETE");
      expect(del?.url).toContain("/projects/todou/references/autolinks/5");
    });
    expect(toast).toHaveBeenCalledWith(
      "Autolink JIRA- removed",
      expect.anything(),
    );
    const options = vi.mocked(toast).mock.calls.at(-1)?.[1] as {
      action: { label: string; onClick: () => void };
    };
    expect(options.action.label).toBe("Undo");
    options.action.onClick();
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST");
      expect(post?.body).toBe(
        JSON.stringify({
          prefix: "JIRA-",
          url_template: "https://jira.example/<num>",
        }),
      );
    });
  });

  it("shows a writer the format and the rules as text, with nothing to edit", () => {
    const { view } = renderSection(
      { ...baseConfig, format: { prefix: "GAR", history: [] } },
      "writer",
    );
    expect(preview()).toBe("GAR-76");
    expectMonospacePreview();
    expect(view.container.textContent).toContain("https://jira.example/<num>");
    expect(view.container.querySelector("input, button")).toBeNull();
  });

  it("says so when there are no autolinks", () => {
    renderSection({ ...baseConfig, autolinks: [] });
    const title = screen.getByText("No autolinks yet");
    expect(hasEmptyStateIcon(title)).toBe(true);
    expect(
      partOf(title.closest("[data-slot=empty-state]"), "empty-state")
        .orientation,
    ).toBe("horizontal");
  });
});
