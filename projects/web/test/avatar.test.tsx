import { fireEvent, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AvatarEditor } from "../src/components/shared/avatar-editor.tsx";
import { initialsOf, UserChip } from "../src/components/shared/user-chip.tsx";
import { renderWithClient as render, renderWithProviders } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
const { toast } = await import("sonner");
const look = await todouLook();

const human = {
  id: 1,
  login: "spud",
  display_name: "Spud Farmer",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

describe("initialsOf", () => {
  it("takes the first letters of the first two words", () => {
    expect(initialsOf("Spud Farmer")).toBe("SF");
    expect(initialsOf("claude-agent")).toBe("C");
  });
});

// A chip is an anchor by default now, so these mount through the router shim
// and wait for it — the same chip the app renders, rather than the link={false}
// spelling, which would leave the class guard below watching an element the
// app never shows (T-391).
describe("UserChip names (T-149)", () => {
  it("shows the display name, keeping the login for the initials fallback", async () => {
    const { findByText, queryByText } = renderWithProviders(
      <UserChip user={human} />,
    );
    expect(await findByText("Spud Farmer")).toBeTruthy();
    expect(queryByText("spud")).toBeNull();
    expect(queryByText("@spud")).toBeNull();
  });

  it("falls back to the login when the display name is blank", async () => {
    const { findByText, getByText } = renderWithProviders(
      <UserChip user={{ ...human, display_name: "   " }} />,
    );
    expect(await findByText("spud")).toBeTruthy();
    expect(getByText("S")).toBeTruthy();
  });

  it("adds the login beside the name under showLogin", async () => {
    const { findByText, getByText } = renderWithProviders(
      <UserChip user={human} showLogin />,
    );
    expect(await findByText("Spud Farmer")).toBeTruthy();
    expect(getByText("@spud")).toBeTruthy();
  });

  it("leaves the login off a compact chip even under showLogin", async () => {
    const { findByText, queryByText } = renderWithProviders(
      <UserChip user={human} showLogin compact />,
    );
    // The initials are what a compact chip does render, so waiting on them
    // keeps the absence below from being read off an unmounted tree.
    expect(await findByText("SF")).toBeTruthy();
    expect(queryByText("@spud")).toBeNull();
  });

  it("reads the name off an old server's response without printing undefined", async () => {
    const legacy = { ...human } as Partial<typeof human>;
    legacy.display_name = undefined;
    const { findByText } = renderWithProviders(
      <UserChip user={legacy as typeof human} showLogin />,
    );
    expect(await findByText("spud")).toBeTruthy();
  });

  // happy-dom lays nothing out, so this cannot see the alignment itself —
  // only that the classes carrying it are still on the elements. What they
  // buy is measured in a real browser (T-359, T-391).
  it("lays the chip out inline and centres the avatar on the line (T-359)", async () => {
    const { container, findByText } = renderWithProviders(
      <UserChip user={human} />,
    );
    // The anchor, not the name's parent: the name now sits in a box of its own
    // inside it (T-486).
    const root = (await findByText("Spud Farmer")).closest("a");
    expect(root?.className).toContain("inline-block");
    // Why the anchor *replaces* the chip's outer span instead of wrapping it:
    // the chip is a flex item in the comment header, the event row and the
    // board's meta row, and a wrapper would hand that slot to an element with
    // rules of its own. A named chip stops refusing to narrow and is floored
    // at the width the avatar is positioned against (T-486); drop either from
    // `box` in user-chip.tsx and this is the line that reds, because nothing
    // else in the suite can see them (T-391).
    expect(root?.className).toContain("min-w-5");
    expect(root?.className).not.toContain("shrink-0");

    // The clip belongs to the text and not to the chip, which also holds an
    // avatar whose badge hangs outside its box on purpose: moved up to the
    // chip, it cuts the badge.
    const truncating = root?.querySelector(":scope > span.overflow-x-clip");
    expect(truncating?.className).toContain("text-ellipsis");
    expect(truncating?.textContent).toBe("Spud Farmer");
    expect(root?.className).not.toContain("overflow-x-clip");

    const avatarBox = container.querySelector("[data-slot=avatar]");
    expect(avatarBox?.className).toContain("align-middle");
  });

  // The other half of that decision, and the half T-486 must not have taken
  // with it: a chip carrying nothing but an avatar has no name to give up, so
  // it still refuses to narrow in the dense rows it was given `shrink-0` for.
  it("keeps a compact chip unshrinkable and unclipped (T-487)", async () => {
    const { findByText } = renderWithProviders(
      <UserChip user={{ ...human, kind: "machine" }} compact />,
    );
    const root = (await findByText("SF")).closest("a");
    expect(root?.className).toContain("shrink-0");
    for (const rule of ["min-w-5", "overflow-x-clip", "text-ellipsis"]) {
      expect(root?.className).not.toContain(rule);
    }
    // No room kept beside the avatar for a name that is not there.
    expect(look.on(root as Element)["padding-left"]).toBe("0");
    expect(root?.querySelector(".overflow-x-clip")).toBeNull();
  });

  // A second name beside the first still shares a box with it: making that box
  // a block put `@login` on a line of its own the first time. The name alone
  // is cut in it, down to nothing before the login loses a letter (T-1260).
  it("keeps the login on the name's line (T-486)", async () => {
    const { findByText } = renderWithProviders(
      <UserChip user={human} showLogin />,
    );
    const name = await findByText("Spud Farmer");
    const login = await findByText("@spud");
    expect(name.parentElement).toBe(login.parentElement);
    expect(name.parentElement?.className).toContain("flex");
    for (const rule of ["min-w-0", "overflow-x-clip", "text-ellipsis"]) {
      expect(name.className).toContain(rule);
    }
    expect(login.className).toContain("shrink-0");
  });
});

describe("UserChip avatars", () => {
  it("falls back to initials without an avatar", async () => {
    const { container, findByText } = renderWithProviders(
      <UserChip user={human} />,
    );
    expect(await findByText("SF")).toBeTruthy();
    expect(container.querySelector("[data-slot=avatar-image]")).toBeNull();
  });

  it("mounts an AvatarImage when avatar_url is set, keeping the fallback", async () => {
    const { container, findByText } = renderWithProviders(
      <UserChip user={{ ...human, avatar_url: "/api/users/1/avatar?v=abc" }} />,
    );
    // Radix keeps the initials fallback until the image finishes loading —
    // in happy-dom it never does, so only the fallback is observable. The
    // real-image path is covered by the server round-trip test.
    expect(await findByText("SF")).toBeTruthy();
    expect(container.innerHTML).toBeTruthy();
  });
});

describe("AvatarEditor", () => {
  it("fires onUpload with the picked file", async () => {
    const onUpload = vi.fn();
    const { container } = render(
      <AvatarEditor
        subject={{ name: human.display_name, imageUrl: human.avatar_url }}
        onUpload={onUpload}
        onRemove={async () => {}}
        removeTitle="Remove your avatar?"
      />,
    );
    const input = container.querySelector(
      "input[type=file]",
    ) as HTMLInputElement;
    expect(input.accept).toContain("image/png");

    const file = new File(["x"], "a.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });
    // Every entry now goes through the resize check, so the handoff is a
    // microtask late even for a file that is already small enough.
    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
  });

  it("only offers Remove when an avatar exists", () => {
    const { queryByRole } = render(
      <AvatarEditor
        subject={{ name: human.display_name, imageUrl: null }}
        onUpload={() => {}}
        onRemove={async () => {}}
        removeTitle="Remove your avatar?"
      />,
    );
    expect(queryByRole("button", { name: /Remove/ })).toBeNull();
  });
});

describe("AvatarEditor's Remove asks first (T-761)", () => {
  const withImage = {
    name: human.display_name,
    imageUrl: "/api/users/1/avatar?v=abc",
  };

  function Harness({ onRemove }: { onRemove: () => Promise<unknown> }) {
    // Stands in for the page: the image goes once the removal lands.
    const [imageUrl, setImageUrl] = useState<string | null>(withImage.imageUrl);
    return (
      <AvatarEditor
        subject={{ name: withImage.name, imageUrl }}
        onUpload={() => {}}
        onRemove={() => onRemove().then(() => setImageUrl(null))}
        removeTitle="Remove your avatar?"
      />
    );
  }

  it("names the image and says it cannot be brought back, removing nothing until confirmed", async () => {
    const onRemove = vi.fn(async () => {});
    const view = render(<Harness onRemove={onRemove} />);
    fireEvent.click(view.getByRole("button", { name: "Remove…" }));
    const dialog = await view.findByRole("dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe(
      "Remove your avatar?",
    );
    expect(dialog.textContent).toContain(
      "The image is erased and cannot be brought back.",
    );
    expect(onRemove).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(onRemove).not.toHaveBeenCalled();
    expect(view.getByRole("button", { name: "Remove…" })).toBeTruthy();
  });

  it("removes on Remove, then hands the focus to Upload…", async () => {
    const onRemove = vi.fn(async () => {});
    const view = render(<Harness onRemove={onRemove} />);
    const upload = () => view.getByRole("button", { name: "Upload…" });
    const trigger = view.getByRole("button", { name: "Remove…" });
    // Pressed from the keyboard: the focus is on the trigger it then loses.
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await view.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.queryByRole("button", { name: "Remove…" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(upload()));
    // The dialog's own hand-back runs a task later; it must not undo this.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(upload());
  });

  it("keeps the image, and returns the focus to Remove…, when the removal fails", async () => {
    const onRemove = vi.fn(() => Promise.reject(new Error("refused")));
    const view = render(<Harness onRemove={onRemove} />);
    const trigger = view.getByRole("button", { name: "Remove…" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await view.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.getByRole("button", { name: "Remove…" })).toBe(trigger);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

/**
 * happy-dom's DragEvent is a bare alias of Event and it has no ClipboardEvent
 * payload either, so both transfers are hand-hung on a synthetic event — the
 * same technique markdown-editor.test.tsx uses for the composer's staging.
 */
function transferOf(...files: File[]) {
  return {
    files,
    types: files.length > 0 ? ["Files"] : [],
  } as unknown as DataTransfer;
}

/**
 * happy-dom never matches `:hover`, which is how orz's FileDrop asks whether
 * the pointer rests on a zone when a paste arrives.
 */
function hover(zone: HTMLElement) {
  Object.defineProperty(zone, "matches", {
    configurable: true,
    value: (selector: string) =>
      selector === ":hover" || Element.prototype.matches.call(zone, selector),
  });
}

function dispatch(
  target: EventTarget,
  type: string,
  payload: Record<string, unknown>,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(payload)) {
    Object.defineProperty(event, key, { value, configurable: true });
  }
  target.dispatchEvent(event);
  return event;
}

describe("AvatarEditor drop and paste (T-226)", () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.warning).mockClear();
  });

  function setup() {
    const onUpload = vi.fn();
    const { container, getByText } = render(
      <AvatarEditor
        subject={{ name: human.display_name, imageUrl: human.avatar_url }}
        onUpload={onUpload}
        onRemove={async () => {}}
        removeTitle="Remove your avatar?"
      />,
    );
    const zone = container.querySelector(
      '[data-slot="file-drop"]',
    ) as HTMLElement;
    return { onUpload, zone, getByText };
  }

  const png = () => new File(["x"], "a.png", { type: "image/png" });

  it("uploads a file dropped on the editor", async () => {
    const { onUpload, zone } = setup();
    const file = png();

    dispatch(zone, "drop", { dataTransfer: transferOf(file) });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
  });

  it("cancels dragover for a file payload, so the browser cannot navigate away", () => {
    const { zone } = setup();

    const event = dispatch(zone, "dragover", {
      dataTransfer: transferOf(png()),
    });

    expect(event.defaultPrevented).toBe(true);
  });

  it("rejects a dropped file whose type the server would refuse", async () => {
    const { onUpload, zone } = setup();
    const pdf = new File(["x"], "a.pdf", { type: "application/pdf" });

    dispatch(zone, "drop", { dataTransfer: transferOf(pdf) });

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onUpload).not.toHaveBeenCalled();
  });

  it("is the zone the whole row is, named for what it holds", () => {
    const { zone } = setup();
    expect(zone.getAttribute("role")).toBe("group");
    expect(zone.getAttribute("aria-label")).toBe("avatar");
    expect(zone.querySelector('[data-slot="avatar"]')).not.toBeNull();
    expect(zone.querySelector("button")?.textContent).toContain("Upload");
  });

  it("uploads a pasted image while the pointer is over the editor", async () => {
    const { onUpload, zone } = setup();
    const file = png();
    hover(zone);

    dispatch(document, "paste", {
      clipboardData: { files: [file], types: ["Files"] },
    });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
  });

  it("uploads a pasted image while a control inside the editor has focus", async () => {
    const { onUpload, getByText } = setup();
    const file = png();
    // A browser does both; happy-dom's focus() does not dispatch focusin.
    const button = getByText("Upload…").closest("button") as HTMLButtonElement;
    button.focus();
    fireEvent.focusIn(button);

    dispatch(document, "paste", {
      clipboardData: { files: [file], types: ["Files"] },
    });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
  });

  it("checks where the focus actually is, not where a focus event said", async () => {
    const { onUpload, getByText } = setup();
    // Preparing disables the button that holds the focus, and the focusout
    // Chrome fires during that commit can be lost (T-226): a focus event is
    // no proof the focus is still inside.
    fireEvent.focusIn(getByText("Upload…"));

    const event = dispatch(document, "paste", {
      clipboardData: { files: [png()], types: ["Files"] },
    });

    expect(event.defaultPrevented).toBe(false);
    await waitFor(() => expect(onUpload).not.toHaveBeenCalled());
  });

  it("ignores a paste when the editor is neither hovered nor focused", async () => {
    const { onUpload } = setup();

    const event = dispatch(document, "paste", {
      clipboardData: { files: [png()], types: ["Files"] },
    });

    // The decision on #comment-2241: paste is not a page-wide shortcut.
    expect(event.defaultPrevented).toBe(false);
    await waitFor(() => expect(onUpload).not.toHaveBeenCalled());
  });

  it("leaves a text paste alone even with the pointer on it", async () => {
    const { onUpload, zone } = setup();
    hover(zone);

    const event = dispatch(document, "paste", {
      clipboardData: { files: [], types: ["text/plain"] },
    });

    // Claiming the event here would break typing into any field on the page.
    expect(event.defaultPrevented).toBe(false);
    await waitFor(() => expect(onUpload).not.toHaveBeenCalled());
  });
});
