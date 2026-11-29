import type { SpecFile } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  diffEntries,
  fileTreeStatus,
  inTreeOrder,
  isDifference,
} from "../src/lib/spec-diff-entries.ts";

const file = (path: string, body: string): SpecFile =>
  ({ path, body }) as SpecFile;

const PLAN = Array.from({ length: 20 }, (_, i) => `Step ${i + 1}.`).join("\n");

const BEFORE = [
  file("design.md", "# Design\n\nOld."),
  file("notes/rollout.md", "# Rollout"),
  file("plan.md", PLAN),
  file("proposal.md", "# Proposal"),
];
const AFTER = [
  file("api/endpoints.md", "# Endpoints"),
  file("design.md", "# Design\n\nNew."),
  file("implementation-plan.md", `${PLAN}\nStep 21.`),
  file("proposal.md", "# Proposal"),
];

describe("diffEntries (T-801)", () => {
  const entries = diffEntries(BEFORE, AFTER);

  it("classifies every file of either version, in the file tree's order", () => {
    // Folders first, as the rail lists them, so going down the source stack
    // is going down the rail.
    expect(entries.map((e) => [e.path, e.kind, e.from])).toEqual([
      ["api/endpoints.md", "added", undefined],
      ["notes/rollout.md", "removed", undefined],
      ["design.md", "changed", undefined],
      ["implementation-plan.md", "renamed", "plan.md"],
      ["proposal.md", "unchanged", undefined],
    ]);
  });

  it("orders names naturally, folders before the files beside them", () => {
    expect(
      inTreeOrder(["step-10.md", "b/x.md", "step-2.md", "a.md", "b/a/y.md"]),
    ).toEqual(["b/a/y.md", "b/x.md", "a.md", "step-2.md", "step-10.md"]);
  });

  it("pairs a rename's bodies across its two paths", () => {
    const renamed = entries.find((e) => e.kind === "renamed");
    expect(renamed?.oldBody).toBe(PLAN);
    expect(renamed?.newBody).toBe(`${PLAN}\nStep 21.`);
    // The old path is the rename's, not a removal of its own.
    expect(entries.some((e) => e.path === "plan.md")).toBe(false);
  });

  it("counts every kind but the untouched one as a difference", () => {
    expect(entries.filter(isDifference).map((e) => e.kind)).toEqual([
      "added",
      "removed",
      "changed",
      "renamed",
    ]);
  });

  it("marks each file for the tree as git would, and an untouched one not at all", () => {
    expect(fileTreeStatus(entries)).toEqual({
      "api/endpoints.md": "added",
      "design.md": "modified",
      "implementation-plan.md": "renamed",
      "notes/rollout.md": "deleted",
    });
  });
});
