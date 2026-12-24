import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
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
      look.words("font-mono text-ui-sm text-muted-foreground"),
    );
  });

  it("merges the host's classes", () => {
    const ref = mount("T", "shrink-0");
    expect(ref.classList).toContain("shrink-0");
    expect(look.on(ref)).toMatchObject(look.words("font-mono"));
  });
});

describe("useRefColumnWidth (T-935)", () => {
  function Probe({ rows }: { rows: { slug: string; number: number }[] }) {
    return <output>{useRefColumnWidth(rows) ?? "unset"}</output>;
  }

  function widthOf(
    rows: { slug: string; number: number }[],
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
