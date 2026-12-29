import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { can, canOver, MEMBER_ROLES, type MemberRole } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  happyDom,
  type PageCard,
  pageUser,
  renderIssuePage,
} from "./issue-page.tsx";

/**
 * What a card's page lets each role press (T-1090): what the server's own
 * table says of that role over that card, and nothing it would refuse.
 */

const alice = { ...pageUser, id: 2, login: "alice", display_name: "Alice Liu" };
const LABEL = { id: 1, name: "kind:bug", color: "#ef4444" };

const cases = MEMBER_ROLES.flatMap((role) =>
  [true, false].map(
    (own) =>
      [role, own ? "a card of their own" : "another's card", own] as const,
  ),
);

const cardOf = (
  role: MemberRole,
  own: boolean,
  more: PageCard = {},
): PageCard => ({
  role,
  author: own ? pageUser : alice,
  labels: [LABEL],
  assignees: [alice],
  body: "Some words.",
  ...more,
});

const button = (name: string | RegExp) =>
  screen.queryByRole("button", { name });
const sections = () =>
  [...document.querySelectorAll("[data-sidebar-section]")].map((el) =>
    el.getAttribute("data-sidebar-section"),
  );
/** What the ⋯ of the details offers; null where there is no ⋯. */
async function more(): Promise<string[] | null> {
  const trigger = button("More actions");
  if (trigger === null) return null;
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent ?? "");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("a card's page, by what the reader is (T-1090)", () => {
  it.each(cases)(
    "offers a %s on %s what the table grants",
    async (role, _which, own) => {
      renderIssuePage(1024, cardOf(role, own));
      await screen.findByTestId("issue-sidebar");
      const triage = can(role, "issue.triage");
      const edit = canOver(role, "issue.update", own);

      expect(button("Status Todo") !== null).toBe(triage);
      expect(button(/^Labels /) !== null).toBe(triage);
      expect(button(/^Assignees /) !== null).toBe(triage);
      // Read, where they are not opened.
      const sidebar = within(screen.getByTestId("issue-sidebar"));
      expect(sidebar.getByText("Todo")).toBeTruthy();
      expect(sidebar.getByTitle("kind:bug")).toBeTruthy();
      expect(sidebar.getByText("Alice Liu")).toBeTruthy();

      expect(button("edit title") !== null).toBe(edit);
      // The row holds the pencil's height without it (T-1084).
      expect(
        document.querySelector(".todou-issue-title-row")?.classList,
      ).toContain("touch:min-h-field-touch");
      expect(button("edit body") !== null).toBe(edit);

      const offered = (await more()) ?? [];
      expect(offered.includes("Move to trash…")).toBe(
        canOver(role, "issue.trash", own),
      );
      expect(offered.includes("Move to another project…")).toBe(
        can(role, "issue.move"),
      );
    },
  );

  it.each(cases)(
    "offers a %s on %s the same under the title on a phone",
    async (role, _which, own) => {
      const view = renderIssuePage(390, cardOf(role, own));
      const row = within(await view.findByTestId("issue-title-controls"));
      const triage = can(role, "issue.triage");
      expect(row.queryByRole("button", { name: "Todo" }) !== null).toBe(triage);
      expect(row.getByText("Todo")).toBeTruthy();
      const people = "Assignees: Alice Liu";
      expect(row.queryByRole("button", { name: people }) !== null).toBe(triage);
      // The people stay, whoever may change them.
      expect(row.queryByRole("img", { name: people }) !== null).toBe(!triage);
      expect(row.getByRole("button", { name: "Details" })).toBeTruthy();

      // The pencil's place on a phone is the menu under the description's time.
      fireEvent.pointerDown(
        view.getByRole("button", { name: /^Description actions / }),
        { button: 0, pointerType: "mouse" },
      );
      await screen.findByRole("menu");
      expect(screen.queryByRole("menuitem", { name: "Edit" }) !== null).toBe(
        canOver(role, "issue.update", own),
      );
    },
  );

  // One width for each of the box's two ways in: the box, and the button a
  // phone floats over the page for it.
  it.each(
    cases.flatMap((each) => [1024, 390].map((w) => [...each, w] as const)),
  )(
    "gives a %s on %s the comment box where they may comment (T-1092)",
    async (role, _which, own, width) => {
      renderIssuePage(width, cardOf(role, own));
      const actions = await screen.findByRole("button", {
        name: /^Description actions/,
      });
      const comment = can(role, "comment.create");
      expect(screen.queryByLabelText("Write a comment") !== null).toBe(comment);
      expect(document.querySelector(".todou-composer") !== null).toBe(comment);
      expect(button("Comment") !== null).toBe(comment);
      expect(button("Macros") !== null).toBe(comment);

      fireEvent.pointerDown(actions, { button: 0, pointerType: "mouse" });
      const menu = await screen.findByRole("menu");
      expect(
        within(menu).getByRole("menuitem", { name: "Copy link" }),
      ).toBeTruthy();
      expect(
        within(menu).queryByRole("menuitem", { name: "Quote reply" }) !== null,
      ).toBe(comment);
    },
  );

  it.each(cases)(
    "asks a %s on %s for an answer where they may give one (T-1092)",
    async (role, _which, own) => {
      const questions = [
        {
          key: "q1",
          question: "Which way?",
          multiple: false,
          options: [{ label: "Left" }, { label: "Right" }],
        },
      ];
      const created_at = "2026-09-08T10:00:00Z";
      renderIssuePage(
        1024,
        cardOf(role, own, {
          items: [
            {
              type: "comment",
              id: 12,
              author: alice,
              body: "A question for you.",
              component: { type: "questions", questions },
              created_at,
              edited_at: null,
              resolved_at: null,
              hidden_at: null,
              agent_context: null,
            },
          ],
          questions: {
            items: [
              {
                comment_id: 12,
                author: alice,
                created_at,
                questions,
                answer: null,
                withdrawal: null,
              },
            ],
            open: 1,
          },
        }),
      );
      const answer = can(role, "question.answer");
      await screen.findByText(
        answer ? "Awaiting your answer" : "Awaiting an answer",
      );
      expect(button("Answer all to submit") !== null).toBe(answer);
    },
  );

  it("leaves out a field that is empty and not the reader's to fill", async () => {
    renderIssuePage(1024, { role: "reader" });
    await screen.findByTestId("issue-sidebar");
    await waitFor(() => expect(sections()).toEqual(["status"]));
  });

  it.each([
    ["admin", false, true],
    ["writer", true, true],
    ["guest", true, true],
    ["reader", true, false],
  ] as const)(
    "in the trash, offers a %s Restore only where it would be done",
    async (role, own, offered) => {
      renderIssuePage(1024, cardOf(role, own, { trashed: true }));
      await screen.findByText(/In the trash/);
      expect(button("Restore") !== null).toBe(offered);
      expect(button("Status Todo")).toBeNull();
      expect(button("edit title")).toBeNull();
    },
  );
});
