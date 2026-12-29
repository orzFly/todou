import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Composer } from "../src/components/timeline/composer.tsx";
import {
  QuoteReplyProvider,
  useQuoteReply,
} from "../src/components/timeline/quote-reply.tsx";
import { cmGetValue, cmSetValue, cmView } from "./cm.ts";
import { testQueryClient } from "./render.tsx";

type QuoteApi = { quote: (markdown: string) => void; available: boolean };

/** Hands the channel to the test, the way an entry's menu reaches it. */
function Handle({ onRender }: { onRender: (api: QuoteApi) => void }) {
  const { quote, available } = useQuoteReply();
  onRender({ quote, available });
  return null;
}

function mount(withComposer: boolean) {
  let api: QuoteApi = { quote: () => {}, available: false };
  const view = render(
    <QueryClientProvider client={testQueryClient()}>
      <QuoteReplyProvider>
        <Handle
          onRender={(next) => {
            api = next;
          }}
        />
        {withComposer && (
          <Composer
            slug="p"
            viewerRole="writer"
            issueNumber={1}
            onSend={() => {}}
            onSendWithCommands={async () => undefined}
          />
        )}
      </QuoteReplyProvider>
    </QueryClientProvider>,
  );
  return { view, api: () => api };
}

describe("Quote reply channel", () => {
  it("writes the quoted markdown into the comment box", async () => {
    const { view, api } = mount(true);
    await waitFor(() => expect(api().available).toBe(true));

    api().quote("the finding\n\nand the number");
    await waitFor(() =>
      expect(cmGetValue(view.container)).toBe(
        "> the finding\n>\n> and the number\n\n",
      ),
    );
  });

  it("puts the caret under the quote at once (T-1286)", async () => {
    const { view, api } = mount(true);
    await waitFor(() => expect(api().available).toBe(true));

    api().quote("the finding");
    // Not a frame later: an iPhone's keyboard would stay down.
    expect(document.activeElement).toBe(
      view.getByRole("textbox", { name: "Write a comment" }),
    );
    const { state } = cmView(view.container);
    expect(state.selection.main.head).toBe("> the finding\n\n".length);
  });

  it("keeps a blank line between what was already typed and the quote", async () => {
    const { view, api } = mount(true);
    await waitFor(() => expect(api().available).toBe(true));

    // Typed text ends without a newline, which is the case that needs both:
    // run straight on, and the quote would be a lazy continuation of it.
    cmSetValue(view.container, "my own words");
    api().quote("first");
    await waitFor(() =>
      expect(cmGetValue(view.container)).toBe("my own words\n\n> first\n\n"),
    );
  });

  it("adds no second blank line to a box that already ends in one", async () => {
    const { view, api } = mount(true);
    await waitFor(() => expect(api().available).toBe(true));

    api().quote("first");
    await waitFor(() => expect(cmGetValue(view.container)).toBe("> first\n\n"));
    api().quote("second");
    await waitFor(() =>
      expect(cmGetValue(view.container)).toBe("> first\n\n> second\n\n"),
    );
  });

  it("reports no channel when the card has no comment box", async () => {
    const { api } = mount(false);
    await waitFor(() => expect(api().available).toBe(false));
    // Nothing to write into, and asking anyway is not an error.
    expect(() => api().quote("anything")).not.toThrow();
  });
});
