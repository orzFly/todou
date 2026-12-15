import { waitFor } from "@testing-library/react";
import type { BlockRef } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  BlockedBadge,
  BlocksBadge,
  MentionBadge,
  QuestionBadge,
  SpecReviewBadge,
  UnblockedBadge,
} from "../src/components/issue/attention-badge.tsx";
import { renderWithProviders } from "./render.tsx";

const block = (number: number): BlockRef => ({
  edge_id: number,
  project_id: 1,
  project: "todou",
  number,
  ref: `T-${number}`,
  hidden: false,
  cleared_at: null,
  blocker_deleted: false,
  blocked_closed: false,
});

// The badges a row wears after its title are orz's Badge, never a pill
// painted by hand (T-910).
describe("row badges", () => {
  it("draws the two waiting-on-you badges as warning links", async () => {
    const view = renderWithProviders(
      <>
        <QuestionBadge slug="todou" issueNumber={7} count={2} />
        <SpecReviewBadge slug="todou" issueNumber={8} version={3} />
      </>,
    );
    const question = await view.findByRole("link", {
      name: "2 unanswered question(s)",
    });
    expect(question.getAttribute("data-slot")).toBe("badge");
    expect(question.getAttribute("data-intent")).toBe("warning");
    expect(question.getAttribute("title")).toBe("2 unanswered question(s)");
    expect(question.getAttribute("href")).toBe(
      "/projects/todou/issues/7#unanswered-questions",
    );

    const spec = view.getByRole("link", { name: "spec" });
    expect(spec.getAttribute("data-slot")).toBe("badge");
    expect(spec.getAttribute("data-intent")).toBe("warning");
    expect(spec.getAttribute("title")).toBe("spec v3 is awaiting review");
    expect(spec.getAttribute("href")).toBe("/projects/todou/issues/8/spec");
  });

  it("draws them secondary once they have reminded (T-1001)", async () => {
    const view = renderWithProviders(
      <>
        <QuestionBadge slug="todou" issueNumber={7} count={2} quiet />
        <SpecReviewBadge slug="todou" issueNumber={8} version={3} quiet />
      </>,
    );
    const question = await view.findByRole("link", {
      name: "2 unanswered question(s)",
    });
    const spec = view.getByRole("link", { name: "spec" });
    for (const badge of [question, spec]) {
      expect(badge.getAttribute("data-slot")).toBe("badge");
      expect(badge.getAttribute("data-variant")).toBe("secondary");
      expect(badge.hasAttribute("data-intent")).toBe(false);
    }
    expect(question.getAttribute("title")).toBe("2 unanswered question(s)");
    expect(question.getAttribute("href")).toBe(
      "/projects/todou/issues/7#unanswered-questions",
    );
    expect(question.textContent).toBe("2");
    expect(spec.getAttribute("title")).toBe("spec v3 is awaiting review");
    expect(spec.getAttribute("href")).toBe("/projects/todou/issues/8/spec");
  });

  it("draws the two block badges as quiet secondary badges", async () => {
    const view = renderWithProviders(
      <>
        <BlockedBadge slug="todou" blockedBy={[block(40)]} />
        <BlocksBadge slug="todou" blocks={[block(41), block(42)]} />
      </>,
    );
    const blocked = await view.findByRole("img", {
      name: "waiting for 1 other issue(s)",
    });
    const blocks = view.getByRole("img", {
      name: "blocking 2 other issue(s)",
    });
    for (const badge of [blocked, blocks]) {
      // The hover card's trigger names the slot; the look is the Badge's.
      expect(badge.getAttribute("data-slot")).toBe("hover-card-trigger");
      expect(badge.classList).toContain("group/badge");
      expect(badge.getAttribute("data-variant")).toBe("secondary");
      expect(badge.hasAttribute("data-intent")).toBe(false);
    }
    expect(blocked.textContent).toBe("1");
    expect(blocks.textContent).toBe("2");
  });

  it("draws the mention marker as warning (T-935)", async () => {
    const view = renderWithProviders(<MentionBadge />);
    const mention = await view.findByTitle("someone @-mentioned you here");
    expect(mention.getAttribute("data-slot")).toBe("badge");
    expect(mention.getAttribute("data-intent")).toBe("warning");
    expect(mention.getAttribute("data-variant")).not.toBe("marker");
  });

  it("draws the unblocked badge as warning with the play icon, secondary when muted (T-935)", async () => {
    const view = renderWithProviders(
      <>
        <UnblockedBadge />
        <UnblockedBadge muted />
      </>,
    );
    await waitFor(() =>
      expect(
        view.baseElement.querySelectorAll('[data-slot="badge"]'),
      ).toHaveLength(2),
    );
    const [plain, muted] = [
      ...view.baseElement.querySelectorAll<HTMLElement>('[data-slot="badge"]'),
    ];
    expect(plain?.getAttribute("data-intent")).toBe("warning");
    expect(plain?.querySelector("svg.lucide-circle-play")).not.toBeNull();
    // No words of its own: the button it is drawn in names it.
    expect(plain?.textContent).toBe("");
    expect(muted?.getAttribute("data-variant")).toBe("secondary");
    expect(muted?.hasAttribute("data-intent")).toBe(false);
    expect(muted?.querySelector("svg.lucide-circle-play")).not.toBeNull();
  });
});
