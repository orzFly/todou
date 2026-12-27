import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  renderOnTheAppRouter,
  restoreAppRouterPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { testQueryClient } from "./render.tsx";

afterEach(() => {
  toast.dismiss();
  restoreAppRouterPage();
  vi.restoreAllMocks();
});
afterAll(teardownAppRouter);

it("hides none of the toasts that are up, since each may hold an Undo (T-1123)", async () => {
  // The page under them does not matter here.
  vi.spyOn(api, "me").mockImplementation(() => new Promise(() => {}));
  renderOnTheAppRouter(testQueryClient());
  await waitFor(() =>
    expect(document.querySelector("section[aria-live]")).not.toBeNull(),
  );
  const keys = ["a", "b", "c", "d", "e"];
  act(() => {
    for (const key of keys) {
      toast(`demo/${key} deleted`, {
        action: { label: "Undo", onClick: () => {} },
      });
    }
  });
  const up = () => [
    ...document.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
  ];
  await waitFor(() => expect(up()).toHaveLength(keys.length));
  expect(up().map((e) => e.dataset.visible)).toEqual(keys.map(() => "true"));
});
