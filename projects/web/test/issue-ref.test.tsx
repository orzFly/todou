import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { IssueRef } from "../src/components/shared/issue-ref.tsx";
import { testQueryClient } from "./render.tsx";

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
    for (const name of [
      "font-mono",
      "text-ui-sm",
      "text-muted-foreground",
      "whitespace-nowrap",
    ]) {
      expect(ref.classList).toContain(name);
    }
  });

  it("merges the host's classes", () => {
    const ref = mount("T", "shrink-0");
    expect(ref.classList).toContain("shrink-0");
    expect(ref.classList).toContain("font-mono");
  });
});
