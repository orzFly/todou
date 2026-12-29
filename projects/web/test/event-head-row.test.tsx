import { render, screen, waitFor } from "@testing-library/react";
import type { TimelineEvent, UserRef } from "@todou/shared";
import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import { StatusPill } from "../src/components/issue/status-pill.tsx";
import { EventGroup } from "../src/components/timeline/event-group.tsx";
import { EventHeadRow } from "../src/components/timeline/event-head-row.tsx";
import { EventRow } from "../src/components/timeline/event-row.tsx";
import { RevealAllEye } from "../src/components/timeline/reveal-all-eye.tsx";
import {
  RevealedRunsProvider,
  useRevealedRuns,
} from "../src/components/timeline/revealed-runs.tsx";
import { renderWithProviders } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

const bot: UserRef = {
  id: 2,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine",
  avatar_url: null,
  owner: null,
};

let nextId = 1;
const event = (overrides: Partial<TimelineEvent>): TimelineEvent => ({
  type: "event",
  id: nextId++,
  event_type: "closed",
  actor: bot,
  payload: {},
  created_at: "2026-08-13T12:00:00.000Z",
  agent_context: { agent: "claude-code", model: "claude-opus-5" },
  ...overrides,
});

const review = (verdict: string) =>
  event({
    event_type: "spec_review",
    payload: { verdict, version: 2, annotation_count: 0 },
  });

it("lends a status's name to the line's baseline, not the glyph before it (T-1085)", () => {
  const { container } = render(
    <StatusPill
      status={{ name: "Next", color: "#06b6d4", category: "open" }}
    />,
  );
  const pill = container.firstElementChild as HTMLElement;
  // In a row that aligns baselines a flex box offers that of its one item that
  // asks for it, and of its first where none does: the stake, whose is its foot.
  expect(
    [...pill.children].map((el) =>
      el.className.split(" ").includes("self-baseline"),
    ),
  ).toEqual([false, true]);
});

/** The `svg` that says what an event is: its classes, and its look. */
async function iconOf(ev: TimelineEvent) {
  const view = renderWithProviders(
    <EventRow event={ev} slug="p" issueNumber={1} />,
  );
  const row = await waitFor(() => {
    const found = view.container.querySelector(`#event-${ev.id}`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  const svg = row.querySelector(".todou-event-head-row-icon svg") as SVGElement;
  expect(svg).not.toBeNull();
  const icon = {
    classes: svg.getAttribute("class") ?? "",
    look: look.on(svg),
  };
  view.unmount();
  return icon;
}

describe("a spec review's icon", () => {
  // One amber icon used to stand for all three, so a reader had to read
  // every sentence to find the review that sent the spec back.
  it.each([
    ["approve", "lucide-file-check", "text-success-ink"],
    ["request_changes", "lucide-file-x", "text-destructive-ink"],
    ["comment", "lucide-file-text", "text-muted-foreground"],
  ])("tells %s apart by icon and colour", async (verdict, name, colour) => {
    const icon = await iconOf(review(verdict));
    expect(icon.classes).toContain(name);
    expect(icon.look).toMatchObject(look.words(`size-3.5 ${colour}`));
  });

  it("gives a verdict from a newer server the comment-only face", async () => {
    const icon = await iconOf(review("abstain"));
    expect(icon.classes).toContain("lucide-file-text");
    expect(icon.look).toMatchObject(look.words("text-muted-foreground"));
  });
});

describe("EventHeadRow", () => {
  it("draws no person and no badge where the group's header named them", async () => {
    renderWithProviders(
      <EventHeadRow
        icon={<span data-testid="icon" />}
        actor={null}
        time={{ at: "2026-08-13T12:00:00.000Z" }}
      >
        closed this
      </EventHeadRow>,
    );
    const icon = await screen.findByTestId("icon");
    const row = icon.closest("[data-slot='event-head-row']") as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.querySelector("a[href^='/users/']")).toBeNull();
    expect(row.querySelector("[data-testid='agent-context-badge']")).toBeNull();
    expect(row.textContent).toContain("closed this");
  });

  it("names the actor and their harness otherwise", async () => {
    renderWithProviders(
      <EventHeadRow
        icon={<span data-testid="icon" />}
        actor={{ user: bot, context: { agent: "codex", model: "gpt-6" } }}
        time={{ at: "2026-08-13T12:00:00.000Z" }}
      >
        closed this
      </EventHeadRow>,
    );
    const icon = await screen.findByTestId("icon");
    const row = icon.closest("[data-slot='event-head-row']") as HTMLElement;
    expect(row.querySelector("a[href='/users/bot-one']")).not.toBeNull();
    expect(
      row.querySelector("[data-testid='agent-context-badge']"),
    ).not.toBeNull();
  });

  it("is the head of a single event and of a collapsed group alike", async () => {
    // A row that drew its own head again would drift from the group's the
    // first time either was edited, which is what three copies of it did.
    // Both are cut to one line; a sentence that wraps holds its icon to the
    // first one.
    const single = event({ event_type: "opened" });
    const view = renderWithProviders(
      <>
        <EventRow event={single} slug="p" issueNumber={1} />
        <EventGroup
          family="labels"
          events={[
            event({
              event_type: "label_added",
              payload: { label: { id: 1, name: "bug", color: "#f00" } },
            }),
            event({
              event_type: "label_added",
              payload: { label: { id: 2, name: "ui", color: "#0f0" } },
            }),
          ]}
          slug="p"
          issueNumber={1}
        />
      </>,
    );
    const heads = await waitFor(() => {
      const found = [
        ...view.container.querySelectorAll<HTMLElement>(
          "[data-slot='event-head-row']",
        ),
      ];
      expect(found).toHaveLength(2);
      return found;
    });
    const [row, group] = heads;
    expect(row.id).toBe(`event-${single.id}`);
    expect(row.className).toBe(group.className);
    // Icon, actor, badge, sentence, toggle (the group's), time: the parts the
    // two share come in the same order and wear the same classes.
    const shape = (head: HTMLElement) =>
      [...head.children]
        .filter(
          (child) => child.getAttribute("data-testid") !== "event-group-toggle",
        )
        .map((child) => `${child.tagName}.${child.getAttribute("class")}`);
    expect(shape(row).length).toBeGreaterThanOrEqual(4);
    expect(shape(row)[0]).toBe(shape(group)[0]);
    expect(shape(row).at(-1)).toBe(shape(group).at(-1));
    // Below sm the toggle starts a line, under the actor (T-1104): the break
    // is there and nowhere else, and from sm up it is none.
    const toggle = group.querySelector("[data-testid='event-group-toggle']");
    const before = toggle?.parentElement?.previousElementSibling;
    expect(before?.tagName).toBe("BR");
    expect(before?.className).toBe("sm:hidden");
    expect(row.querySelector("br")).toBeNull();
  });
});

describe("the title bar's eye", () => {
  function Hidden({ count }: { count: number }) {
    const { reportHidden } = useRevealedRuns();
    useEffect(() => reportHidden(count), [count, reportHidden]);
    return null;
  }

  it("is named for what it does, not by its count alone", async () => {
    render(
      <RevealedRunsProvider card="p/1">
        <Hidden count={3} />
        <RevealAllEye />
      </RevealedRunsProvider>,
    );
    const eye = await screen.findByRole("button", {
      name: "Reveal 3 hidden comments",
    });
    expect(eye.getAttribute("data-slot")).toBe("button");
  });
});

// What somebody says with `/me` is a line among the events, drawn by another
// component, so the two have to be told to start at one place (T-1085): in a
// run with the icon on its line, alone with the words past its author's avatar
// (T-1161).
it.each([390, 700, 1024])(
  "starts a /me line where an event starts, %i wide",
  (width) => {
    const start = (part: string, run: "in" | "alone") => {
      const row = document.createElement("div");
      row.className = part;
      row.dataset.run = run;
      const icon = document.createElement("span");
      icon.className = `${part}-icon`;
      row.append(icon);
      document.body.append(row);
      const drawn = look.on(icon, { width });
      const start = [
        look.on(row, { width })["padding-left"]?.replace(/^0px$/, "0"),
        drawn.width,
        drawn["margin-right"],
        drawn["justify-content"],
      ];
      row.remove();
      return start;
    };
    for (const run of ["in", "alone"] as const) {
      expect(start("todou-action-item", run)).toEqual(
        start("todou-event-head-row", run),
      );
    }
    // As far to each side of the line, wherever that is.
    expect(start("todou-event-head-row", "in").slice(1, 2)).toEqual([
      "calc(2 * var(--run-axis))",
    ]);
    expect(start("todou-event-head-row", "alone")[0]).toBe("var(--run-words)");
  },
);
