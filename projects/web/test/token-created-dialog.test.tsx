import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { TokenCreated } from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CreatedToken,
  TokenCreatedDialog,
} from "../src/components/settings/token-created-dialog.tsx";

const token = {
  id: 1,
  token: "todou_pat_super-secret-value",
  prefix: "todou_pat_super",
  name: "ci",
  expires_at: null,
  scopes: ["agents:act"],
} satisfies TokenCreated;

function Harness({ holder = null }: { holder?: string | null }) {
  const [created, setCreated] = useState<CreatedToken | null>({
    token,
    holder,
  });
  return (
    <TokenCreatedDialog created={created} onDone={() => setCreated(null)} />
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("TokenCreatedDialog (one-time plaintext)", () => {
  it("shows the plaintext once, with the prefix it will be known by", async () => {
    render(<Harness />);
    const dialog = within(
      await screen.findByRole("dialog", { name: "Token generated" }),
    );
    expect(dialog.getByTestId("token-plaintext").textContent).toBe(
      "todou_pat_super-secret-value",
    );
    expect(dialog.getByText(/only the prefix “todou_pat_super…”/)).toBeTruthy();
    // The act-as header line went with T-799: the scope's own line says it.
    expect(dialog.queryByText(/x-todou-act-as/)).toBeNull();
  });

  it("names the agent a token was issued for", async () => {
    render(<Harness holder="bot-one" />);
    expect(
      await screen.findByRole("dialog", {
        name: "Token generated for @bot-one",
      }),
    ).toBeTruthy();
  });

  it("copies the plaintext with orz's CopyButton", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<Harness />);
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Copy token" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("todou_pat_super-secret-value"),
    );
  });

  it("stays open through Esc and a click outside, and has no close button", async () => {
    render(<Harness />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();

    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("token-plaintext")).toBeTruthy();
  });

  it("closes on Done and leaves no plaintext in the document", async () => {
    render(<Harness />);
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(
      "todou_pat_super-secret-value",
    );
  });
});
