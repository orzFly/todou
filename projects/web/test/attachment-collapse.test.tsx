import { formatTimestamp } from "@orz/ui/components/timestamp";
import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { AttachmentList } from "../src/components/issue/attachment-list.tsx";
import {
  attachmentCardToggle,
  openAttachmentCard,
  shownAttachmentRows,
} from "./attachment-card.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * The body's attachment card (T-908): closed on every visit to one header line
 * that names the files, open to every file with no second fold. The list
 * stays ascending either way, which is the order the summary names them in.
 */

const uploader = {
  id: 1,
  login: "bot-one",
  display_name: "bot-one",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

const attachment = (n: number): Attachment => ({
  id: n,
  filename: `shot-${n}.png`,
  content_type: "image/png",
  size: 512,
  url: `/api/projects/demo/attachments/${n}/download/shot-${n}.png`,
  uploader,
  // Ascending, one minute apart, matching the order the server promises.
  created_at: `2026-09-01T00:${String(n).padStart(2, "0")}:00Z`,
  aliases: [],
});

const files = (count: number) =>
  Array.from({ length: count }, (_, i) => attachment(i + 1));

function seeded(count: number, issueNumber = 7): QueryClient {
  const client = testQueryClient();
  client.setQueryData(
    attachmentsQuery("demo", issueNumber).queryKey,
    files(count),
  );
  return client;
}

const filenames = (container: HTMLElement) =>
  shownAttachmentRows(container).map(
    (li) => li.querySelector("a span")?.textContent,
  );

/** The header's run of filenames, which the toggle is described by while closed. */
const summaryOf = (toggle: HTMLElement) => {
  const id = toggle.getAttribute("aria-describedby");
  return id === null ? null : document.getElementById(id)?.textContent;
};

const clearHash = () =>
  history.replaceState(null, "", location.pathname + location.search);

afterEach(() => {
  clearHash();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the attachment card", () => {
  it("starts closed, naming its files on the header line", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(8),
    );
    const toggle = await waitFor(() => attachmentCardToggle(view.container));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(shownAttachmentRows(view.container)).toHaveLength(0);
    expect(toggle.textContent).toContain("8");
    expect(summaryOf(toggle)).toBe(
      files(8)
        .map((a) => a.filename)
        .join(", "),
    );
  });

  it("opens to every file, with no fold, and closes again", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(8),
    );
    await openAttachmentCard(view.container);
    const toggle = attachmentCardToggle(view.container);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(shownAttachmentRows(view.container)).toHaveLength(8);
    expect(filenames(view.container)[0]).toBe("shot-1.png");
    expect(view.queryByTestId("attachment-fold-toggle")).toBeNull();

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(shownAttachmentRows(view.container)).toHaveLength(0),
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("lists twelve files in full once open", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(12),
    );
    await openAttachmentCard(view.container);
    expect(filenames(view.container)).toEqual(files(12).map((a) => a.filename));
    expect(view.queryByTestId("attachment-fold-toggle")).toBeNull();
  });

  it("downloads everything from the header without opening", async () => {
    // Started is enough: whether the archive then completes is
    // attachment-bulk's to say.
    const fetched = vi.fn(
      async (_url: string) => new Response("", { status: 404 }),
    );
    vi.stubGlobal("fetch", fetched);
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(4),
    );
    fireEvent.click(await screen.findByTestId("attachment-bulk-download"));
    await waitFor(() =>
      expect(fetched).toHaveBeenCalledWith(
        "/api/projects/demo/attachments/1/view/shot-1.png",
      ),
    );
    expect(
      attachmentCardToggle(view.container).getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("prints each file's upload time", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(3),
    );
    await openAttachmentCard(view.container);
    const [row] = shownAttachmentRows(view.container);
    const stamp = row.querySelector("time") as HTMLTimeElement;
    expect(stamp.getAttribute("datetime")).toBe("2026-09-01T00:01:00.000Z");
    expect(stamp.textContent).toBe(formatTimestamp("2026-09-01T00:01:00Z"));
  });

  it("keeps nothing of opening it in localStorage", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(8),
    );
    const toggle = await waitFor(() => attachmentCardToggle(view.container));
    const before = Object.entries(localStorage);
    await openAttachmentCard(view.container);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-expanded")).toBe("false"),
    );
    expect(Object.entries(localStorage)).toEqual(before);
  });

  it("follows uploads and deletes while closed, and goes when the last file does", async () => {
    const client = seeded(8);
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      client,
    );
    const toggle = await waitFor(() => attachmentCardToggle(view.container));
    act(() => {
      client.setQueryData(attachmentsQuery("demo", 7).queryKey, files(9));
    });
    await waitFor(() => expect(toggle.textContent).toContain("9"));
    expect(summaryOf(attachmentCardToggle(view.container))).toContain(
      "shot-8.png, shot-9.png",
    );
    expect(
      attachmentCardToggle(view.container).getAttribute("aria-expanded"),
    ).toBe("false");

    act(() => {
      client.setQueryData(attachmentsQuery("demo", 7).queryKey, []);
    });
    await waitFor(() =>
      expect(view.container.querySelector("#attachments")).toBeNull(),
    );
  });

  it("opens when the page arrives at #attachments", async () => {
    history.replaceState(null, "", "#attachments");
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(8),
    );
    await waitFor(() =>
      expect(shownAttachmentRows(view.container)).toHaveLength(8),
    );
    expect(
      attachmentCardToggle(view.container).getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("opens when the address moves to #attachments", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(8),
    );
    const toggle = await waitFor(() => attachmentCardToggle(view.container));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      history.replaceState(null, "", "#attachments");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() =>
      expect(shownAttachmentRows(view.container)).toHaveLength(8),
    );
  });

  it("drops its selection when it closes", async () => {
    const view = renderWithProviders(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(4),
    );
    await openAttachmentCard(view.container);
    fireEvent.click(await screen.findByLabelText("select shot-2.png"));
    await waitFor(() =>
      expect(
        view.container.querySelectorAll("#attachments li[data-selected]"),
      ).toHaveLength(1),
    );

    const toggle = attachmentCardToggle(view.container);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-expanded")).toBe("false"),
    );
    await openAttachmentCard(view.container);
    expect(
      view.container.querySelectorAll("#attachments li[data-selected]"),
    ).toHaveLength(0);
  });
});
