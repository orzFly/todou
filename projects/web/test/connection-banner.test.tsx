import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ConnectionBanner } from "../src/components/connection-banner.tsx";
import { NO_BORDER, todouLook } from "./todou-look.ts";

/**
 * It stands while the account has been read once and cannot be read again,
 * which no page of `scripts/look-compare` can bring about, so what it looks
 * like is held here (T-1077).
 */
it("draws a line of small type in the warning's ink, with no rule above it", async () => {
  const look = await todouLook();
  render(<ConnectionBanner message="It broke." onRetry={() => {}} />);
  const banner = screen.getByRole("status");
  for (const media of [{}, { touch: true }, { dark: true }]) {
    expect(look.on(banner, media)).toMatchObject({
      ...look.words(
        "gap-x-3 gap-y-1 px-4 py-1.5 text-ui-sm text-warning-ink",
        media,
      ),
      ...NO_BORDER,
    });
  }
});
