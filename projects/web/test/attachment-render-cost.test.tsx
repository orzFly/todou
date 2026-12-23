import { CodeWorkerProvider } from "@orz/ui-code";
import { cls } from "@orz/ui-code/names";
import { useAttachmentViewer } from "@orz/ui-content/attachment";
import { MARKDOWN_RENDER_MAX_CHARS } from "@orz/ui-markdown";
import { useQueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import {
  attachmentItem,
  CardAttachmentViewer,
} from "../src/components/issue/attachment-markdown.tsx";
import { renderWithClient, testQueryClient } from "./render.tsx";

/** Under the preview size, what still costs the tab its main thread (T-584). */

/** The options each worker pool was started with. */
const pools = vi.hoisted(() => [] as { workerFactory?: unknown }[]);

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({
    items,
    className,
  }: {
    items: Array<{ file: { contents: string } }>;
    className?: string;
  }) => (
    <pre data-testid="code" data-class={className ?? ""}>
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  WorkerPoolContextProvider: ({
    poolOptions,
    children,
  }: {
    poolOptions: { workerFactory?: unknown };
    children: ReactNode;
  }) => {
    pools.push(poolOptions);
    return <div data-testid="worker-pool">{children}</div>;
  },
  useWorkerPool: () => undefined,
  MultiFileDiff: () => null,
}));

/** What `main.tsx` lends the code views; never started here. */
const newWorker = () => ({}) as Worker;

const file = (filename: string, type: string, size: number) =>
  ({
    id: 1,
    filename,
    content_type: type,
    size,
    url: `/api/projects/a/attachments/1/download/${filename}`,
    uploader: {
      id: 1,
      login: "user",
      display_name: "User",
      kind: "human" as const,
      avatar_url: null,
      owner: null,
    },
    created_at: "2026-01-01T00:00:00.000Z",
    aliases: [],
  }) satisfies Attachment;

/** Opens the card's viewer on `attachment`, as a click on its list row does. */
function Opener({ attachment }: { attachment: Attachment }) {
  const viewer = useAttachmentViewer();
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      onClick={() => viewer?.open([attachmentItem(attachment, queryClient)], 0)}
    >
      open
    </button>
  );
}

function open(attachment: Attachment, text: string) {
  // Markdown also asks for what resolves its references; left pending, it
  // renders without them.
  vi.stubGlobal("fetch", (input: unknown) =>
    String(input).includes("/raw/")
      ? Promise.resolve(new Response(text))
      : new Promise(() => {}),
  );
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("a", 7).queryKey, [attachment]);
  renderWithClient(
    <CodeWorkerProvider workerFactory={newWorker}>
      <CardAttachmentViewer slug="a" issueNumber={7}>
        <Opener attachment={attachment} />
      </CardAttachmentViewer>
    </CodeWorkerProvider>,
    client,
  );
  fireEvent.click(screen.getByRole("button", { name: "open" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  pools.length = 0;
});

describe("a highlighted file in the viewer", () => {
  it("tokenizes in the worker pool, inside a capped box", async () => {
    open(file("app.ts", "text/typescript", 20), "const a = 1;\n");
    const code = await screen.findByTestId("code");
    expect(code.closest("[data-testid=worker-pool]")).not.toBeNull();
    expect(pools.map((pool) => pool.workerFactory)).toContain(newWorker);
    expect(code.getAttribute("data-class")?.split(" ")).toContain(
      cls("orz-code-block-box--fit-pane"),
    );
  });
});

describe("a markdown attachment in the viewer", () => {
  const heading = "# Heading\n\nbody\n";

  it("renders when small, with its source a click away", async () => {
    open(file("notes.md", "text/markdown", 20), heading);
    expect(
      await screen.findByRole("heading", { name: "Heading" }),
    ).toBeTruthy();
    expect(screen.queryByText("Too large to render automatically.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect((await screen.findByTestId("code")).textContent).toContain(
      "# Heading",
    );
  });

  it("opens as source past the render limit, and renders on request", async () => {
    const big = heading + "x".repeat(MARKDOWN_RENDER_MAX_CHARS);
    open(file("notes.md", "text/markdown", big.length), big);
    expect((await screen.findByTestId("code")).textContent).toContain(
      "# Heading",
    );
    expect(screen.getByText("Too large to render automatically.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Heading" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Source" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Heading" })).toBeTruthy(),
    );
  });
});
