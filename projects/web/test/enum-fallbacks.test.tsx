import { render } from "@testing-library/react";
import type { MuteList, SpecReviewStatus } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { muteLabelOf, muteOf } from "../src/api/mutes.ts";
import {
  SpecStatusBadge,
  specStatusLabel,
  specStatusVariant,
} from "../src/components/issue/spec-entry.tsx";
import { specReviewVerdictLabel } from "../src/components/spec/use-review-completion.ts";
import { partOf } from "./orz-part.ts";

describe("server enum fallbacks", () => {
  it("distinguishes no mute row from a row missing its required mode", () => {
    expect(muteOf(undefined, "p", 7)).toBeUndefined();
    expect(muteOf({ projects: [], issues: [] }, "p", 7)).toBeUndefined();
    const mutes = {
      projects: [],
      issues: [
        {
          project: { slug: "p", name: "Project" },
          number: 7,
          title: "Card",
          muted_at: "2026-09-19T00:00:00Z",
        },
      ],
    } as unknown as MuteList;
    expect(() => muteOf(mutes, "p", 7)).toThrow(TypeError);
  });

  it.each(["future_review_state", "constructor", "__proto__"])(
    "keeps unknown spec status %s visible in the actual badge",
    (value) => {
      const status = value as SpecReviewStatus;
      const view = render(<SpecStatusBadge status={status} />);
      expect(view.container.textContent).toBe(`unknown status: ${value}`);
      // The quiet outline badge withdrawn wears, never a verdict's colour.
      expect(partOf(view.container.firstElementChild, "badge").variant).toBe(
        "outline",
      );
      expect(view.container.textContent).not.toContain("undefined");
    },
  );

  // A verdict or a pending review in its intent, a withdrawn spec quiet
  // (T-910).
  it.each([
    ["unreviewed", "awaiting review", "default", "warning"],
    ["approved", "approved", "default", "success"],
    ["changes_requested", "changes requested", "default", "danger"],
    ["withdrawn", "withdrawn · reworking", "outline", null],
  ] as const)(
    "draws known status %s as its own orz badge",
    (status, label, variant, intent) => {
      const view = render(<SpecStatusBadge status={status} />);
      const badge = view.container.firstElementChild;
      expect(view.container.textContent).toBe(label);
      expect(badge?.getAttribute("data-slot")).toBe("badge");
      expect(partOf(badge, "badge").variant).toBe(variant);
      expect(partOf(badge, "badge").intent ?? null).toBe(intent);
    },
  );

  it("keeps unknown review results and mute modes readable", () => {
    expect(specReviewVerdictLabel("future_verdict")).toBe(
      'Reviewed ("future_verdict")',
    );
    expect(muteLabelOf("future_mute_mode")).toBe(
      'unknown mute mode ("future_mute_mode")',
    );
    expect(muteLabelOf("forever")).toBe("Muted");
    expect(muteLabelOf("until_activity")).toBe("Snoozed");
    expect(specReviewVerdictLabel("approve")).toBe("Approved");
    expect(specReviewVerdictLabel("request_changes")).toBe(
      "Requested changes on",
    );
    expect(specReviewVerdictLabel("comment")).toBe("Commented on");
  });

  it.each([undefined, null, "", 42])(
    "does not call a missing or malformed required value an unknown enum: %j",
    (invalid) => {
      // Runtime server data bypasses the TS interface; schemas remain unchanged.
      const value = invalid as string;
      for (const display of [
        specStatusLabel,
        specStatusVariant,
        specReviewVerdictLabel,
        muteLabelOf,
      ]) {
        expect(() => display(value)).toThrow(TypeError);
      }
      const status = value as SpecReviewStatus;
      expect(() => render(<SpecStatusBadge status={status} />)).toThrow(
        TypeError,
      );
    },
  );
});
