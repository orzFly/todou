import { Button } from "@orz/ui/components/button";
import { within } from "@testing-library/react";
import type { BlockRef, IssueListItem, Status } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  IssueRow,
  IssueRowAssignees,
  IssueRowLabels,
  IssueRowStatus,
  IssueRows,
} from "../src/components/issue/issue-row.tsx";
import { lunaDesk } from "../src/skins/luna-desk/theme.ts";
import { splitTop } from "./look-css.ts";
import { contrast, evaluateColor, GAMUT_MAPS } from "./palette-colors.ts";
import { renderWithProviders } from "./render.tsx";
import { type Look, todouLook } from "./todou-look.ts";

const look = await todouLook({
  orz: ["badge", "button", "checkbox", "list"],
  extra: '@import "./skins/luna-desk/skin.css";',
  container: 400,
});

const status: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#1d4ed8",
  position: 1,
  is_default: false,
  remind_once: false,
};
const person = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const block: BlockRef = {
  edge_id: 1,
  project_id: 1,
  project: "p",
  number: 2,
  ref: "T-2",
  hidden: false,
  cleared_at: null,
  blocker_deleted: false,
  blocked_closed: false,
};

/** The row whose card is open, wearing all that a row can. */
async function openRow(quiet: boolean): Promise<Element> {
  const issue = {
    id: 10,
    number: 1,
    title: "A card",
    status,
    open_questions: 2,
    questions_reminded: quiet,
    spec_version: 3,
    spec_review_status: "unreviewed",
    spec_review_reminded: quiet,
    unread: true,
    unread_comments: 12,
    unblocked: true,
    muted: quiet ? "forever" : null,
    blocked_by: [block],
    blocks: [block],
    assignees: [person],
    labels: [{ id: 1, name: "kind:bug", color: "#ef4444", description: "" }],
  } as unknown as IssueListItem;
  const { container } = renderWithProviders(
    <IssueRows>
      <ul>
        <IssueRow
          slug="p"
          issue={issue}
          viewerRole="admin"
          mentionsYou
          current
          select={{ checked: true, onToggle: () => {} }}
          status={
            <IssueRowStatus
              status={status}
              statuses={[status]}
              onStatus={() => {}}
            />
          }
          labels={
            <IssueRowLabels
              issue={issue}
              allLabels={[]}
              onToggleLabel={() => {}}
            />
          }
          trailing={
            <>
              <IssueRowAssignees issue={issue} onToggleAssignee={() => {}} />
              <span className="todou-issue-list-trashed">
                <span className="todou-issue-list-trashed-time">deleted</span>
                <Button variant="outline" size="sm">
                  Restore
                </Button>
              </span>
            </>
          }
        />
      </ul>
    </IssueRows>,
  );
  const title = await within(container).findByText("A card");
  return title.closest(".todou-issue-row") as Element;
}

type Held = { state: string; at: Element };

/** `text` with each `var()` in it read from `names`. */
function said(text: string, names: Map<string, string>): string {
  return text.replace(/var\((--[\w-]+)\)/g, (whole, name) => {
    const value = names.get(name);
    return value === undefined ? whole : said(value, names);
  });
}

type Drawn = {
  color: string;
  /** Every colour there is behind it: one, or a gradient's. */
  ground: string[];
  own: Look;
  names: Map<string, string>;
};

const TOKENS = new Map(
  Object.entries(lunaDesk.light?.tokens ?? {}).map(([name, value]) => [
    `--orz-${name}`,
    value as string,
  ]),
);

/**
 * How Luna Desk draws an element, with what it has from those around it.
 * `held` puts one in a state; what is found out is kept in `known`.
 */
function drawn(
  element: Element,
  held?: Held,
  known = new Map<Element, Drawn>(),
): Drawn {
  const found = known.get(element);
  if (found) return found;
  const around = element.parentElement
    ? drawn(element.parentElement, held, known)
    : { color: "", ground: [], names: TOKENS };
  const own = look.on(element, held);
  const set = new Map(around.names);
  for (const [name, value] of Object.entries(own)) {
    // The theme's store writes the tokens on the root's tag, over any sheet.
    const token = element.parentElement === null && TOKENS.has(name);
    if (name.startsWith("--") && !token) set.set(name, value);
  }
  const names = new Map([...set].map(([name, v]) => [name, said(v, set)]));
  const written = said(own.color ?? "inherit", names);
  const color = /^(?:inherit|currentcolor)$/i.test(written)
    ? around.color
    : written;
  const [plain, image] = ["color", "image"].map((part) =>
    said(own[`background-${part}`] ?? "none", names),
  );
  // A gradient handed over in a name stands where a plain colour would.
  const gradient = [image, plain].find((v) => v.startsWith("linear-gradient("));
  let { ground } = around;
  if (gradient !== undefined) {
    ground = splitTop(gradient.slice("linear-gradient(".length, -1))
      .map((stop) => stop.trim())
      .filter((stop) => !/^[\d.]+deg$/.test(stop))
      .map((stop) => splitTop(stop, /\s/)[0]);
  } else if (/\btransparent\s*\)$/.test(plain)) {
    // A tone: near enough to how it is laid over what is behind it.
    ground = ground.map((under) =>
      plain.replace(/transparent\s*\)$/, `${under})`),
    );
  } else if (!/^(?:none|transparent)$/.test(plain)) ground = [plain];
  const result = { color, ground, own, names };
  known.set(element, result);
  return result;
}

/** The least of an ink on each colour of a ground. */
const least = (ink: string, ground: string[]) =>
  Math.min(
    ...ground.map((stop) =>
      contrast(
        GAMUT_MAPS.clip(evaluateColor(ink, {})),
        GAMUT_MAPS.clip(evaluateColor(stop, {})),
      ),
    ),
  );

/**
 * What is written or drawn in `part`, but for faces, labels and statuses: their
 * colours are their own, in every row.
 */
const inked = (part: Element) =>
  [...part.querySelectorAll("*")]
    .concat(part)
    .filter(
      (el) =>
        !el.closest(
          ".orz-avatar, .orz-badge--variant-marker, .todou-status-glyph",
        ) &&
        (el.tagName === "svg" ||
          (!el.closest("svg") &&
            [...el.childNodes].some(
              (n) => n.nodeType === 3 && n.textContent?.trim(),
            ))),
    );

/** Each of them fainter than WCAG's 4.5 for words, 3 for a mark. */
function faint(part: Element, held?: Held): string[] {
  const known = new Map<Element, Drawn>();
  return inked(part).flatMap((el) => {
    const mark = el.tagName === "svg";
    const { color } = drawn(el, held, known);
    const under = mark ? (el.parentElement as Element) : el;
    const ratio = least(color, drawn(under, held, known).ground);
    const name = mark ? el.getAttribute("class") : el.textContent;
    return ratio < (mark ? 3 : 4.5) ? [`${name} ${ratio.toFixed(2)}`] : [];
  });
}

const BLUE = lunaDesk.light?.tokens?.primary as string;

describe("Luna Desk: the row whose card is open (T-1145)", () => {
  it.each([
    ["what waits on the reader", false],
    ["what does not", true],
  ])("reads on its blue, with %s", async (_, quiet) => {
    const row = await openRow(quiet);
    expect(drawn(row).ground).toEqual([BLUE]);
    expect(inked(row).length).toBeGreaterThan(15);
    expect(faint(row)).toEqual([]);
  });

  it("reads where the pointer is, and where a menu is open", async () => {
    const row = await openRow(false);
    const controls = [...row.querySelectorAll("button")];
    expect(controls.length).toBeGreaterThan(5);
    expect(faint(row, { state: ":hover", at: row })).toEqual([]);
    for (const at of controls) {
      expect(faint(at, { state: ":hover", at })).toEqual([]);
      expect(faint(at, { state: ":hover:active", at })).toEqual([]);
      if (!at.hasAttribute("aria-haspopup")) continue;
      at.setAttribute("aria-expanded", "true");
      expect(faint(at)).toEqual([]);
      at.setAttribute("aria-expanded", "false");
    }
  });

  it("shows where the keyboard is, inside a control and round it", async () => {
    const row = await openRow(true);
    const controls = [...row.querySelectorAll("a, button")];
    for (const at of controls) {
      const name = at.getAttribute("aria-label") ?? at.textContent ?? "";
      const { color, ground, own, names } = drawn(at, {
        state: ":focus:focus-visible",
        at,
      });
      expect(own["outline-style"], name).toBe("dotted");
      const line = own["outline-color"];
      const ink = /^currentcolor$/i.test(line) ? color : said(line, names);
      const inside = Number.parseFloat(own["outline-offset"] ?? "0") < 0;
      expect(least(ink, inside ? ground : [BLUE]), name).toBeGreaterThanOrEqual(
        3,
      );
    }
  });

  it("rings the status, which may be this blue itself, in white", async () => {
    const row = await openRow(false);
    const orb = row.querySelector(".todou-status-glyph") as Element;
    const { own, names } = drawn(orb);
    expect(said(own["box-shadow"], names)).toBe("0 0 0 1px #fff");
  });
});
