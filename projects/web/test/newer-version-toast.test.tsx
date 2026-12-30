import type { UserRef } from "@todou/shared";
import { afterEach, expect, it, vi } from "vitest";
import { NewerVersionCard } from "../src/components/spec/newer-version-toast.tsx";
import { renderWithProviders } from "./render.tsx";

const alice: UserRef = {
  id: 7,
  login: "alice",
  display_name: "Alice Liddell",
  kind: "human",
  avatar_url: null,
  owner: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The page's foot has that much room for it. On one line, over a phone's
// keyboard held sideways, it is lower, and a page that got shorter and longer
// with the keyboard moved under a reader at its foot (T-1306).
it("asks for the room it takes whole, whatever a keyboard leaves of it", async () => {
  let resized = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(told: () => void) {
        resized = told;
      }
      observe() {}
      disconnect() {}
    },
  );
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get");
  const onCover = vi.fn();
  height.mockReturnValue(114);
  const view = renderWithProviders(
    <ol>
      <li data-sonner-toast="" data-testid="toast">
        <NewerVersionCard
          version={{
            number: 3,
            author: alice,
            message: "Say it shorter",
            created_at: "2026-11-27T12:00:00Z",
          }}
          onClose={() => {}}
          action={null}
          onCover={onCover}
        />
      </li>
    </ol>,
  );
  const toast = await view.findByTestId("toast");
  expect(onCover.mock.calls).toEqual([[114]]);

  toast.toggleAttribute("data-one-line", true);
  height.mockReturnValue(36);
  resized();
  expect(onCover).toHaveBeenCalledTimes(1);

  toast.toggleAttribute("data-one-line", false);
  height.mockReturnValue(138);
  resized();
  expect(onCover).toHaveBeenLastCalledWith(138);
});
