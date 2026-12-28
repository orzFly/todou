import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import type { ReferenceConfig } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { api, projectQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import {
  IssueRef,
  useRefColumnWidth,
} from "../src/components/shared/issue-ref.tsx";
import { testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

function mount(prefix: string | null, className?: string) {
  const client = testQueryClient();
  client.setQueryData(referenceConfigQuery("todou").queryKey, {
    format: { prefix, history: [] },
    autolinks: [],
  });
  vi.spyOn(api, "getReferenceConfig").mockReturnValue(Promise.race([]));
  const { container } = render(
    <QueryClientProvider client={client}>
      <IssueRef slug="todou" number={7} className={className} />
    </QueryClientProvider>,
  );
  return container.firstElementChild as HTMLElement;
}

describe("IssueRef (T-757)", () => {
  it.each([
    ["T", "T-7"],
    [null, "#7"],
  ])("spells prefix %s as %s in the monospace ref face", (prefix, spelled) => {
    const ref = mount(prefix);
    expect(ref.tagName).toBe("SPAN");
    expect(ref.textContent).toBe(spelled);
    expect(ref.classList).toContain("whitespace-nowrap");
    expect(look.on(ref)).toMatchObject(
      look.words("font-mono text-ui leading-4.5 text-muted-foreground"),
    );
  });

  it("writes the number once from the prefix that came with the card (T-1091)", async () => {
    const client = testQueryClient();
    let settle: (config: ReferenceConfig) => void = () => {};
    vi.spyOn(api, "getReferenceConfig").mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    const { container } = render(
      <QueryClientProvider client={client}>
        <IssueRef slug="todou" number={7} refPrefix="T" />
        <IssueRef slug="todou" number={8} refPrefix={null} />
      </QueryClientProvider>,
    );
    const spelled = () =>
      [...container.children].map((element) => element.textContent);
    expect(spelled()).toEqual(["T-7", "#8"]);
    // The project's own settings, once read, are what it is.
    settle({ format: { prefix: "NEW", history: [] }, autolinks: [] });
    await waitFor(() => expect(spelled()).toEqual(["NEW-7", "NEW-8"]));
  });

  it("goes by the project's own prefix where the page has read it, and asks for nothing", () => {
    const client = testQueryClient();
    const getProject = vi.spyOn(api, "getProject");
    client.setQueryData(projectQuery("todou").queryKey, {
      id: 1,
      slug: "todou",
      name: "todou",
      description: "",
      created_at: "2026-01-01T00:00:00Z",
      ref_prefix: "T",
    });
    vi.spyOn(api, "getReferenceConfig").mockReturnValue(Promise.race([]));
    const { container } = render(
      <QueryClientProvider client={client}>
        <IssueRef slug="todou" number={7} />
        <IssueRef slug="elsewhere" number={7} />
      </QueryClientProvider>,
    );
    expect([...container.children].map((el) => el.textContent)).toEqual([
      "T-7",
      "#7",
    ]);
    expect(getProject).not.toHaveBeenCalled();
  });

  it("merges the host's classes", () => {
    const ref = mount("T", "shrink-0");
    expect(ref.classList).toContain("shrink-0");
    expect(look.on(ref)).toMatchObject(look.words("font-mono"));
  });
});

describe("useRefColumnWidth (T-935)", () => {
  type Row = Parameters<typeof useRefColumnWidth>[0][number];

  function Probe({ rows }: { rows: Row[] }) {
    return <output>{useRefColumnWidth(rows) ?? "unset"}</output>;
  }

  function widthOf(
    rows: Row[],
    prefixes: Record<string, string | null>,
  ): string | null {
    const client = testQueryClient();
    for (const [slug, prefix] of Object.entries(prefixes)) {
      client.setQueryData(referenceConfigQuery(slug).queryKey, {
        format: { prefix, history: [] },
        autolinks: [],
      });
    }
    // Never settles: a prefix not seeded above stays missing.
    vi.spyOn(api, "getReferenceConfig").mockReturnValue(Promise.race([]));
    const { container } = render(
      <QueryClientProvider client={client}>
        <Probe rows={rows} />
      </QueryClientProvider>,
    );
    return container.textContent;
  }

  it("takes the longest ref's characters across projects", () => {
    expect(
      widthOf(
        [
          { slug: "todou", number: 7 },
          { slug: "refract", number: 41 },
          { slug: "bare", number: 1234 },
        ],
        { todou: "T", refract: "REFRACT", bare: null },
      ),
    ).toBe("10ch");
  });

  it("measures the refs by the prefixes the rows came with (T-1091)", () => {
    expect(
      widthOf(
        [
          { slug: "todou", number: 7, refPrefix: "T" },
          { slug: "refract", number: 41, refPrefix: "REFRACT" },
          { slug: "bare", number: 1234, refPrefix: null },
        ],
        {},
      ),
    ).toBe("10ch");
  });

  it("leaves the width unset while a prefix has not arrived", () => {
    expect(
      widthOf(
        [
          { slug: "todou", number: 7 },
          { slug: "refract", number: 41 },
        ],
        { todou: "T" },
      ),
    ).toBe("unset");
  });

  it("leaves the width unset for an empty list", () => {
    expect(widthOf([], {})).toBe("unset");
  });
});
