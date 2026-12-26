import { screen } from "@testing-library/react";
import type { TokenListItem } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  TokenTable,
  TokenTableSkeleton,
} from "../src/components/shared/token-table.tsx";
import { renderWithProviders } from "./render.tsx";

const TOKEN = {
  id: 41,
  name: "automation",
  prefix: "td_ab12cd34",
  created_at: "2026-09-01T12:00:00Z",
  expires_at: null,
  scopes: ["agents:act"],
  revoked_at: null,
  last_used_at: "2026-09-16T08:30:00Z",
  holder: {
    id: 7,
    login: "bot-one",
    display_name: "Bot One",
    kind: "machine",
    avatar_url: null,
    owner: { id: 1, login: "alice" },
  },
} satisfies TokenListItem;

const heads = (container: HTMLElement) =>
  [...container.querySelectorAll("thead th")].map((th) => th.textContent);

describe("TokenTable", () => {
  // Restacked, a row has lost the head over its dates (T-1096).
  it("names each date as its column does", async () => {
    const view = renderWithProviders(
      <TokenTable
        tokens={[TOKEN]}
        onRevoke={async () => {}}
        showHolder
        showScopes
      />,
    );
    await screen.findByText("automation");
    const columns = heads(view.container);
    const cells = [...view.container.querySelectorAll("tbody td")];
    const dates = cells.filter((cell) =>
      cell.classList.contains("todou-token-table-date"),
    );
    expect(dates.map((cell) => cell.getAttribute("data-label"))).toEqual([
      "Created",
      "Last used",
      "Expires",
    ]);
    for (const cell of dates) {
      expect(columns[cells.indexOf(cell)]).toBe(
        cell.getAttribute("data-label"),
      );
    }
  });
});

describe("TokenTableSkeleton (T-762)", () => {
  it.each([
    { showHolder: false, showScopes: false },
    { showHolder: false, showScopes: true },
    { showHolder: true, showScopes: true },
  ])(
    "heads its columns and restacks exactly as the table does, given %o",
    async (columns) => {
      const real = renderWithProviders(
        <TokenTable tokens={[TOKEN]} onRevoke={async () => {}} {...columns} />,
      );
      await screen.findByText("automation");
      const realHeads = heads(real.container);
      const realTable = real.container.querySelector("table")?.className;
      real.unmount();

      const skeleton = renderWithProviders(<TokenTableSkeleton {...columns} />);
      const table = await screen.findByTestId("token-table-skeleton");
      expect(heads(skeleton.container)).toEqual(realHeads);
      // Which columns there are decides at what width the rows restack.
      expect(table.querySelector("table")?.className).toBe(realTable);
      expect(table.getAttribute("aria-hidden")).toBe("true");
      expect(table.dataset.slot).toBe("delayed-skeleton");
      // A cell per head in each of its rows, so the columns line up with them.
      for (const row of table.querySelectorAll("tbody tr")) {
        expect(row.children).toHaveLength(realHeads.length);
      }
    },
  );
});
