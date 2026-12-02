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

describe("TokenTableSkeleton (T-762)", () => {
  it.each([
    { showHolder: false, showScopes: false },
    { showHolder: false, showScopes: true },
    { showHolder: true, showScopes: true },
  ])(
    "heads its columns exactly as the table does, given %o",
    async (columns) => {
      const real = renderWithProviders(
        <TokenTable tokens={[TOKEN]} onRevoke={async () => {}} {...columns} />,
      );
      await screen.findByText("automation");
      const realHeads = heads(real.container);
      real.unmount();

      const skeleton = renderWithProviders(<TokenTableSkeleton {...columns} />);
      const table = await screen.findByTestId("token-table-skeleton");
      expect(heads(skeleton.container)).toEqual(realHeads);
      expect(table.getAttribute("aria-hidden")).toBe("true");
      expect(table.dataset.slot).toBe("delayed-skeleton");
      // A cell per head in each of its rows, so the columns line up with them.
      for (const row of table.querySelectorAll("tbody tr")) {
        expect(row.children).toHaveLength(realHeads.length);
      }
    },
  );
});
