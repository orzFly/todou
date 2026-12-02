import "sonner";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { isSonnerStylesheet } from "./query-cost.ts";

// Read as the module loads, before setup's beforeEach has had a turn.
const loaded = [...document.head.querySelectorAll("style")];

describe("sonner's stylesheet", () => {
  it("is recognised as sonner adds it", () => {
    expect(loaded.filter(isSonnerStylesheet)).toHaveLength(1);
  });

  it("is gone before each case", () => {
    expect(
      [...document.head.querySelectorAll("style")].filter(isSonnerStylesheet),
    ).toEqual([]);
  });

  // What makes dropping it safe: a role query's hidden checks read only these.
  it("hides nothing", () => {
    const [sheet] = loaded.filter(isSonnerStylesheet);
    expect(sheet.textContent).not.toMatch(/display:\s*none|visibility\s*:/);
  });
});

describe("a failed query's error", () => {
  it("leaves the page out while a wait is still checking", async () => {
    render(<p>on the page</p>);
    const checks: string[] = [];
    await waitFor(() => {
      try {
        screen.getByText("absent");
      } catch (error) {
        checks.push((error as Error).message);
      }
      if (checks.length < 2) throw new Error("check again");
    });
    expect(checks.join("\n")).not.toContain("on the page");
  });

  it("prints the page once a wait gives up", async () => {
    render(<p>on the page</p>);
    await expect(
      screen.findByText("absent", undefined, { timeout: 100 }),
    ).rejects.toThrow("on the page");
  });

  it("prints the page outside a wait", () => {
    render(<p>on the page</p>);
    expect(() => screen.getByText("absent")).toThrow("on the page");
  });
});
