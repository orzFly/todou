import { render, screen } from "@testing-library/react";
import { TodouError } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionFailure } from "../src/components/shared/action-failure.tsx";
import { toastFailure } from "../src/lib/failure-toast.ts";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: vi.fn() },
}));
const { toast } = await import("sonner");

afterEach(() => {
  vi.mocked(toast.error).mockClear();
});

describe("toastFailure (T-859)", () => {
  it("puts the server's words under the sentence, not after an `Error:`", () => {
    // `String(error)` was how the mute toasts filled this line, and it reads
    // "Error: …" for every error the client throws.
    toastFailure(
      "Couldn't mute the issue",
      new TodouError(409, "conflict", "already muted"),
    );
    expect(toast.error).toHaveBeenCalledWith("Couldn't mute the issue", {
      description: "already muted",
    });
  });

  it("takes a reason already written as text", () => {
    toastFailure("Couldn't submit the review", "Spec v3 has been withdrawn.");
    expect(toast.error).toHaveBeenCalledWith("Couldn't submit the review", {
      description: "Spec v3 has been withdrawn.",
    });
  });

  it("draws no second line when there is nothing to put on it", () => {
    toastFailure("Couldn't read that image");
    expect(toast.error).toHaveBeenCalledWith("Couldn't read that image");
  });
});

describe("ActionFailure (T-859)", () => {
  it("says what failed, then the cause on a line of its own", () => {
    render(
      <ActionFailure
        message="Couldn't generate the token."
        detail={new Error("requires admin role")}
      />,
    );
    const sentence = screen.getByText("Couldn't generate the token.");
    const detail = screen.getByText("requires admin role");
    expect(sentence).not.toBe(detail);
    expect(sentence.textContent).toBe("Couldn't generate the token.");
  });
});
