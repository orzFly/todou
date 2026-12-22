import { QueryClientProvider } from "@tanstack/react-query";
import { Suspense, use, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { AppContent, testQueryClient } from "./render.tsx";

// T-600: a code block that suspended for pierre's chunk threw away the render
// of the page around it. The page had itself just been waiting on its data,
// and React holds a retry's commit until its fallback has shown for 300 ms;
// the chunk landing inside that hold made React render the whole page — the
// spec document's markdown parse included — a second time. The page must
// render once its data is in.
//
// Outside act() on purpose: act() commits retries without that hold, and the
// second render never happens there.
//
// One case per file: every pierre surface shares one module, and only the
// first render to ask for it waits.
//
// The test decides when the data and the chunk land, never a timer: on a
// loaded machine timers fire late and out of order, and the count changed
// with them (T-1014).

// Landing too early, while a suspended block is still being waited out, the
// block is drawn in place; landing after the page has committed, there is no
// render left to throw away. Either way a block that suspends would pass.
const chunk = vi.hoisted(() => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened, requested: false };
});

vi.mock("@pierre/diffs/react", async () => {
  chunk.requested = true;
  await chunk.opened;
  return { CodeView: () => <div data-testid="code-view" /> };
});

// The block's loader waits for pierre's core too, to register themes with it.
// The real module takes seconds to import on a loaded machine, and the chunk
// would land when that finished rather than when the test lets it.
vi.mock("@pierre/diffs", () => ({ registerCustomTheme: () => {} }));

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let actEnvironment: boolean | undefined;
let clock: MockInstance<() => number> | undefined;
let cleanup: () => void = () => {};

beforeEach(() => {
  actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
});

afterEach(() => {
  cleanup();
  clock?.mockRestore();
  env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
});

/**
 * How many times a page waiting on its data renders `markdown` once the data
 * is in, and whether `code` was on the page, with pierre's view not yet drawn,
 * when the page committed.
 */
async function rendersAfterData(markdown: string, code: string) {
  // Under way before the page renders, held back by `chunk.opened` alone: the
  // block's own request lands in the microtasks right after the page's render
  // pass, while React holds the commit, not after a module lookup that a
  // loaded machine can stretch past it.
  await import("@pierre/diffs");
  const requested = import("@pierre/diffs/react");
  await vi.waitFor(() => expect(chunk.requested).toBe(true));

  // React reads its clock through performance.now(). Stopped, the page's
  // retry falls inside the 300 ms hold however long a loaded machine takes to
  // render it, and the render pass never yields to a timer halfway.
  const now = performance.now();
  clock = vi.spyOn(performance, "now").mockReturnValue(now);

  let resolve!: () => void;
  const data = new Promise<void>((r) => {
    resolve = r;
  });
  const container = document.createElement("div");
  document.body.append(container);

  // The data lands as the fallback commits, before React starts its own pass
  // over the suspended page. Landing while that pass is suspended on it, the
  // data has the page rendered there, that render thrown away and the page
  // rendered again: a second render no code block caused.
  function Fallback() {
    useLayoutEffect(() => resolve(), []);
    return <p>page pending</p>;
  }
  // After the markdown in tree order: by the time it renders, the block has
  // asked for the chunk, and a block that suspended has given up waiting.
  function ChunkLands() {
    chunk.open();
    return null;
  }
  let renders = 0;
  let atCommit: { code: boolean; view: boolean } | undefined;
  function Page() {
    use(data);
    renders++;
    useLayoutEffect(() => {
      atCommit = {
        code: container.textContent?.includes(code) ?? false,
        view: container.querySelector('[data-testid="code-view"]') !== null,
      };
    }, []);
    return (
      <>
        <MarkdownView source={null}>{markdown}</MarkdownView>
        <ChunkLands />
      </>
    );
  }

  const root = createRoot(container);
  cleanup = () => {
    root.unmount();
    container.remove();
  };
  root.render(
    <AppContent>
      <QueryClientProvider client={testQueryClient()}>
        <Suspense fallback={<Fallback />}>
          <Page />
        </Suspense>
      </QueryClientProvider>
    </AppContent>,
  );
  await vi.waitFor(() =>
    expect(container.querySelector('[data-testid="code-view"]')).not.toBeNull(),
  );
  await requested;
  return { renders, atCommit };
}

describe("a code fence while pierre's chunk loads (T-600)", () => {
  it("renders the page around it once", async () => {
    const { renders, atCommit } = await rendersAfterData(
      "```ts\nconst a = 1;\n```\n",
      "const a = 1;",
    );
    expect(renders).toBe(1);
    // Otherwise the page never had a block waiting for the chunk, and the
    // count above says nothing about T-600.
    expect(atCommit).toEqual({ code: true, view: false });
  });
});
