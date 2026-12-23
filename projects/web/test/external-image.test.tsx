import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type Attachment,
  type ExternalImages,
  type ExternalImageUrlsInput,
  type Issue,
  MePrefs,
  type QuestionsComponent,
  type SpecCommentItem,
  type TimelineComment,
  type VersionInfo,
} from "@todou/shared";
import { type ReactElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { issueQuery } from "../src/api/issues.ts";
import { prefsQuery } from "../src/api/prefs.ts";
import { api, versionQuery } from "../src/api/queries.ts";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { CommentHoverCard } from "../src/components/shared/comment-hover-card.tsx";
import {
  IMAGE_GATE,
  IMAGE_GATE_PARAGRAPHS,
} from "../src/components/shared/external-image.tsx";
import { IssueHoverCard } from "../src/components/shared/issue-hover-card.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { SpecAnnotationHoverCard } from "../src/components/shared/spec-annotation-hover-card.tsx";
import { AnnotatedMarkdown } from "../src/components/spec/annotated-markdown.tsx";
import { CommentItem } from "../src/components/timeline/comment-item.tsx";
import {
  attachmentImages,
  type ImageText,
  isExternal,
  resetExternalContent,
} from "../src/lib/external-content.ts";
import { pageIssue, renderIssuePage } from "./issue-page.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/** Images of other hosts stay out until the reader lets them in (T-1021). */

const HOST = "images.example";
const A = `https://${HOST}/a.png`;
const B = `https://${HOST}/b.png`;
const PROXY = "https://img.todou.test";
const proxied = (href: string, window = 1) =>
  `${PROXY}/sig/${window}/x/${href.split("/").at(-1)}`;

/** Every address the page asked the browser to load, and how each ended. */
const asked: { url: string; referrer: string; end: (ok: boolean) => void }[] =
  [];
class FakeImage {
  referrerPolicy = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(url: string) {
    asked.push({
      url,
      referrer: this.referrerPolicy,
      end: (ok) => (ok ? this.onload : this.onerror)?.(),
    });
  }
}
const urls = () => asked.map(({ url }) => url);
/** Answers every request still open. */
async function answer(ok = true, only: (url: string) => boolean = () => true) {
  await act(async () => {
    for (const request of asked) if (only(request.url)) request.end(ok);
  });
}

const signing = vi.fn();
const signRequests = () =>
  signing.mock.calls.map(([, input]) => input as ExternalImageUrlsInput);

beforeEach(() => {
  resetExternalContent();
  asked.length = 0;
  vi.stubGlobal("Image", FakeImage);
  signing.mockReset().mockImplementation(async (_slug, { urls }) => ({
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    urls: Object.fromEntries(urls.map((href: string) => [href, proxied(href)])),
  }));
  vi.spyOn(api, "signExternalImages").mockImplementation(signing);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

function client({
  proxy = false,
  trusted = [],
  prefs = {},
}: {
  proxy?: boolean;
  trusted?: string[];
  prefs?: Partial<MePrefs>;
} = {}): QueryClient {
  const client = testQueryClient();
  const version: VersionInfo = {
    version: "test",
    external_content: { image_proxy: proxy, trusted_origins: trusted },
  };
  client.setQueryData(versionQuery.queryKey, version);
  client.setQueryData(prefsQuery.queryKey, MePrefs.parse(prefs));
  client.setQueryData(attachmentsQuery("p", 1).queryKey, []);
  return client;
}

const TEXT: ImageText = {
  slug: "p",
  at: [{ kind: "comment", issue: 1, comment: 5 }],
};

const view = (body: string, source: ImageText | null = TEXT) => (
  <MarkdownView source={source} slug="p" issueNumber={1}>
    {body}
  </MarkdownView>
);

const comment = (
  id: number,
  body: string,
  extra: Partial<TimelineComment> = {},
): TimelineComment => ({
  type: "comment",
  id,
  author: user,
  body,
  component: null,
  created_at: "2026-12-22T00:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
  ...extra,
});

/** The box or the chip that stands for an image. */
const placeholders = (root: ParentNode = document) => [
  ...root.querySelectorAll(
    '[data-annotation-ui] :is([data-slot="empty-state"], [data-slot="link-chip"])',
  ),
];
const placeholder = () =>
  waitFor(() => {
    const [found] = placeholders();
    if (found === undefined) throw new Error("no placeholder yet");
    return found;
  });
/** Nothing in the document leads to the image's host, whatever the attribute. */
function expectNothingOutside() {
  expect(document.documentElement.outerHTML).not.toContain(`//${HOST}`);
  expect(asked).toEqual([]);
}
const loadButtons = () => screen.queryAllByRole("button", { name: /^Load/ });
const press = (index = 0) =>
  act(async () => {
    fireEvent.click(loadButtons()[index] as HTMLElement);
  });
// With an address: the answer box's editor has bare ones of its own.
const shown = () =>
  [...document.querySelectorAll("img[src]")].map((img) =>
    img.getAttribute("src"),
  );

describe("isExternal", () => {
  it.each([
    "//host.example/x.png",
    "HTTPS://Host.example/x.png",
    "https://user:pw@host.example/x.png",
    "http:\\\\host.example\\x.png",
    "\thttps://host.example/x.png",
    `http://localhost:1/x.png`,
  ])("takes %j for another host's", (address) => {
    expect(isExternal(address)).toBe(true);
  });

  it.each([
    "/api/projects/p/attachments/1/download/a.png",
    "a.png",
    `${window.location.origin}/a.png`,
    "data:image/png;base64,AAAA",
    "blob:http://localhost:3000/x",
    "comment:12",
    "https://",
    "",
  ])("does not take %j for one", (address) => {
    expect(isExternal(address)).toBe(false);
  });
});

describe("nothing leads outside before the reader says so", () => {
  const image = `![shot](${A})`;
  const questions: QuestionsComponent = {
    type: "questions",
    questions: [
      {
        key: "q1",
        header: image,
        question: image,
        multiple: false,
        options: [{ label: image, description: image }, { label: "b" }],
      },
    ],
  };
  const annotation: SpecCommentItem = {
    comment_id: 5,
    author: user,
    created_at: "2026-12-22T00:00:00Z",
    body: image,
    anchor: {
      path: "design.md",
      version: 1,
      line_start: 1,
      line_end: 1,
      col_start: null,
      col_end: null,
      quote: "x",
    },
    resolved: null,
    outdated: false,
    current_line_start: 1,
    current_line_end: 1,
  };

  async function open(card: ReactElement, queries = client()) {
    renderWithProviders(card, queries);
    fireEvent.pointerOver(await screen.findByText("trigger"), {
      pointerType: "mouse",
      bubbles: true,
    });
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot='hover-card-content']"),
      ).not.toBeNull(),
    );
  }

  it("in a card's body", async () => {
    renderIssuePage(1024, { body: image });
    await placeholder();
    expectNothingOutside();
  });

  it("in a comment", async () => {
    renderWithProviders(
      <CommentItem slug="p" issueNumber={1} comment={comment(5, image)} />,
      client(),
    );
    await placeholder();
    expectNothingOutside();
  });

  it("in an action's row, where it is part of the sentence", async () => {
    renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={1}
        comment={comment(5, image, { kind: "action" })}
      />,
      client(),
    );
    expect((await placeholder()).getAttribute("data-slot")).toBe("link-chip");
    expectNothingOutside();
  });

  it("in the questions of a comment, which one Load lets in with its body", async () => {
    const queries = client();
    const answers = {
      items: [
        {
          comment_id: 5,
          author: user,
          created_at: "2026-12-22T00:00:00Z",
          questions: questions.questions,
          answer: null,
          withdrawal: null,
        },
      ],
      open: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) =>
        String(input).includes("/questions")
          ? Response.json(answers)
          : Response.json({}, { status: 404 }),
      ),
    );
    renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={1}
        comment={comment(5, `![other](${B})`, { component: questions })}
      />,
      queries,
    );
    await waitFor(() =>
      expect(placeholders().some((el) => el.closest("[data-option-row]"))).toBe(
        true,
      ),
    );
    expectNothingOutside();
    // The option's row takes a click too, and must not take this one. Its
    // description's, since happy-dom has a label act on a click on a button
    // in it, which a browser does not.
    const option = placeholders().find(
      (el) => el.closest("[data-option-row]") && !el.closest("label"),
    );
    await act(async () => {
      fireEvent.click(
        within(
          option?.closest("[data-annotation-ui]") as HTMLElement,
        ).getByRole("button", { name: "Load all 2" }),
      );
    });
    expect(document.querySelector("[aria-checked='true']")).toBeNull();
    expect(new Set(urls())).toEqual(new Set([A, B]));
    await answer();
    expect(placeholders()).toEqual([]);
    expect(new Set(shown())).toEqual(new Set([A, B]));
  });

  it("in a spec", async () => {
    renderWithProviders(
      <AnnotatedMarkdown
        source={TEXT}
        slug="p"
        issueNumber={1}
        body={image}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
      client(),
    );
    await placeholder();
    expectNothingOutside();
  });

  it("in a card's preview", async () => {
    const queries = client();
    const issue = pageIssue({ body: image }) as unknown as Issue;
    queries.setQueryData(issueQuery("p", 7).queryKey, issue);
    await open(
      <IssueHoverCard slug="p" number={7} spelled="T-7" item={issue}>
        <a href="/projects/p/issues/7">trigger</a>
      </IssueHoverCard>,
      queries,
    );
    await placeholder();
    expectNothingOutside();
  });

  it("in a comment's preview", async () => {
    await open(
      <CommentHoverCard slug="p" issueNumber={1} comment={comment(5, image)}>
        <a href="/projects/p/issues/1#comment-5">trigger</a>
      </CommentHoverCard>,
    );
    await placeholder();
    expectNothingOutside();
  });

  it("in an annotation's preview", async () => {
    await open(
      <SpecAnnotationHoverCard slug="p" issueNumber={1} annotation={annotation}>
        <a href="/projects/p/issues/1#comment-5">trigger</a>
      </SpecAnnotationHoverCard>,
    );
    await placeholder();
    expectNothingOutside();
  });

  const doc: Attachment = {
    id: 9,
    filename: "notes.md",
    content_type: "text/markdown",
    size: 40,
    url: "/api/projects/p/attachments/9/download/notes.md",
    uploader: user,
    created_at: "2026-12-22T00:00:00Z",
    aliases: [],
  };
  function embedding(text: string, queries = client()) {
    queries.setQueryData(attachmentsQuery("p", 1).queryKey, [doc]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) =>
        String(input).includes("/attachments/9/")
          ? new Response(text)
          : Response.json({}, { status: 404 }),
      ),
    );
    return queries;
  }

  it("in an embedded markdown file, let in apart from the text around it", async () => {
    renderWithProviders(
      view(`![other](${B})\n\n![notes](${doc.url})`),
      embedding(image),
    );
    await waitFor(() => expect(placeholders()).toHaveLength(2));
    expectNothingOutside();
    expect(loadButtons().map((el) => el.textContent)).toEqual(["Load", "Load"]);
    await press(1);
    expect(urls()).toEqual([A]);
    await answer();
    expect(shown()).toEqual([A]);
    expect(placeholders()).toHaveLength(1);
  });

  it("asks once for the images of an embedded file, by the file", async () => {
    renderWithProviders(
      view(`![notes](${doc.url})`),
      embedding(`![a](${A})\n\n![b](${B})`, client({ proxy: true })),
    );
    await waitFor(() => expect(loadButtons()).toHaveLength(2));
    await press();
    expect(signRequests()).toEqual([
      { in: [{ kind: "attachment", attachment: 9 }], urls: [A, B] },
    ]);
    expect(urls()).toEqual([proxied(A), proxied(B)]);
  });

  it("even where nobody said which text it is, and then with nothing to press", async () => {
    renderWithProviders(view(image, null), client());
    await placeholder();
    expectNothingOutside();
    expect(loadButtons()).toEqual([]);
  });

  it("while the deployment and the reader's settings are still unknown", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    renderWithProviders(view(`${image}\n\nafter`), testQueryClient());
    await screen.findByText("after");
    expectNothingOutside();
    expect(placeholders()).toEqual([]);
  });
});

describe("letting them in", () => {
  const boxOf = (el: Element) => el.closest("[data-annotation-ui]") as Element;

  it("loads this comment's and no other's, each drawn once it is here", async () => {
    renderWithProviders(
      <>
        <CommentItem
          slug="p"
          issueNumber={1}
          comment={comment(5, `![one](${A})\n\n![two](${B})`)}
        />
        <CommentItem
          slug="p"
          issueNumber={1}
          comment={comment(6, `![three](${A}?6)`)}
        />
      </>,
      client(),
    );
    await waitFor(() => expect(placeholders()).toHaveLength(3));
    expect(loadButtons().map((el) => el.textContent)).toEqual([
      "Load all 2",
      "Load all 2",
      "Load",
    ]);
    expect(placeholders()[0]?.textContent).toContain(`one · ${HOST}`);
    await press();
    expect(asked.map(({ url, referrer }) => [url, referrer])).toEqual([
      [A, "no-referrer"],
      [B, "no-referrer"],
    ]);
    // Still the box, with nothing more to press, until the image is here.
    expect(shown()).toEqual([]);
    expect((loadButtons()[0] as HTMLButtonElement).disabled).toBe(true);
    await answer(true, (url) => url === A);
    expect(shown()).toEqual([A]);
    expect(document.querySelector("img")?.referrerPolicy).toBe("no-referrer");
    await answer(true, (url) => url === B);
    expect(shown()).toEqual([A, B]);
    expect(placeholders()).toHaveLength(1);
    expect(urls()).toEqual([A, B]);
  });

  // Its size is nobody's to know beforehand, so drawn late, as the reader
  // nears it, it would push away what is being read (T-1022).
  it("draws one at once and not as the reader nears it", async () => {
    renderWithProviders(view(`![shot](${A})`), client());
    await placeholder();
    await press();
    await answer();
    const img = document.querySelector("img[src]") as HTMLElement;
    expect(img.getAttribute("src")).toBe(A);
    expect(
      ["width", "height", "loading"].map((name) => img.getAttribute(name)),
    ).toEqual([null, null, null]);
  });

  it("keeps the box of one that cannot be had, says so, and tries again", async () => {
    renderWithProviders(view(`![one](${A})\n\n![two](${B})`), client());
    await waitFor(() => expect(loadButtons()).toHaveLength(2));
    await press();
    await answer(true, (url) => url === A);
    await answer(false, (url) => url === B);
    expect(shown()).toEqual([A]);
    const [left] = placeholders();
    expect(left?.textContent).toContain("Couldn't load the image");
    expect(loadButtons().map((el) => el.textContent)).toEqual(["Load"]);
    await press();
    expect(urls()).toEqual([A, B, B]);
    await answer();
    expect(shown()).toEqual([A, B]);
  });

  it("remembers it for a comment that scrolled away and came back", async () => {
    const item = (
      <CommentItem
        slug="p"
        issueNumber={1}
        comment={comment(5, `![one](${A})`)}
      />
    );
    const first = renderWithProviders(item, client());
    await waitFor(() => expect(loadButtons()).toHaveLength(1));
    await press();
    await answer();
    first.unmount();
    renderWithProviders(item, client());
    await waitFor(() => expect(shown()).toEqual([A]));
    expect(urls()).toEqual([A]);
  });

  it("counts an image drawn twice once, and a preview of the text not at all", async () => {
    renderWithProviders(
      <>
        {view(`![one](${A}) and ![again](${A})\n\n![two](${B})`)}
        {view(`![one](${A}) and ![again](${A})\n\n![two](${B})`)}
      </>,
      client(),
    );
    await waitFor(() => expect(loadButtons()).toHaveLength(6));
    expect(new Set(loadButtons().map((el) => el.textContent))).toEqual(
      new Set(["Load all 2"]),
    );
  });

  it("goes through the paragraph without rebuilding it", async () => {
    const { container } = renderWithProviders(
      view(`words\n![one](${A})\nmore`),
      client(),
    );
    const box = boxOf(await placeholder());
    const paragraph = box.parentElement as HTMLElement;
    expect(paragraph.tagName).toBe("DIV");
    expect(paragraph.className).toBe("orz-markdown-paragraph");
    expect(container.querySelector("p [data-slot='empty-state']")).toBeNull();
    await press();
    await answer();
    expect(paragraph.isConnected).toBe(true);
    expect(paragraph.querySelector("img")).not.toBeNull();
    expect(paragraph.querySelectorAll("br")).toHaveLength(2);
  });

  it("draws a chip inside a sentence, and one in a link with Load behind it", async () => {
    const { container } = renderWithProviders(
      view(
        `Click the ![gear](${A}) icon.\n\n[![status](${B})](https://ci.example/run)`,
      ),
      client(),
    );
    await waitFor(() => expect(placeholders()).toHaveLength(2));
    const [gear, status] = placeholders() as [Element, Element];
    expect(gear.textContent).toBe("gear");
    expect(gear.closest("p")).not.toBeNull();
    const link = container.querySelector("a[href='https://ci.example/run']");
    expect(link?.contains(status)).toBe(true);
    expect(link?.textContent).toBe("status");
    expect(link?.querySelector("button")).toBeNull();
    expect(loadButtons()).toHaveLength(2);
    await press(1);
    await answer();
    expect(link?.querySelector("img")?.getAttribute("src")).toBe(B);
    expect(loadButtons()).toEqual([]);
  });

  it("names an image nobody described by its file, or by its host alone", async () => {
    renderWithProviders(
      view(`![](https://${HOST}/shots/%E5%9B%BE.png)\n\n![](https://${HOST}/)`),
      client(),
    );
    await waitFor(() => expect(placeholders()).toHaveLength(2));
    expect(
      placeholders().map((el) => el.querySelector("p")?.textContent),
    ).toEqual([`图.png · ${HOST}`, HOST]);
  });
});

describe("comparisons", () => {
  it("holds a pair back whole, and compares it once let in", async () => {
    const { container } = renderWithProviders(
      view(`![before](${A}) → ![after](${B})`),
      client(),
    );
    const box = await placeholder();
    expectNothingOutside();
    expect(box.textContent).toBe(`before → after · ${HOST}Load all 2`);
    await press();
    await answer(true, (url) => url === A);
    expect(container.querySelector("[data-slot='media-compare']")).toBeNull();
    await answer();
    expect(
      container.querySelector("[data-slot='media-compare']"),
    ).not.toBeNull();
    // The comparison draws the later side first, and the gate asks in the
    // order of the attributes: neither is the point here.
    expect(shown().sort()).toEqual([A, B]);
    expect(urls().sort()).toEqual([A, B]);
  });

  it("does not take a description that reads as an address for one", async () => {
    const own = "/api/projects/other/attachments/1/download/a.png";
    const { container } = renderWithProviders(
      view(`![${A}](${own}) → ![b](${own}?2)`),
      client(),
    );
    await waitFor(() =>
      expect(
        container.querySelector("[data-slot='media-compare']"),
      ).not.toBeNull(),
    );
    expect(placeholders()).toEqual([]);
  });

  it("holds back a spec's swapped image for its old side alone", async () => {
    const own = "/api/projects/other/attachments/1/download/new.png";
    const source: ImageText = {
      slug: "p",
      at: [
        { kind: "spec", issue: 1, version: 2, path: "design.md" },
        { kind: "spec", issue: 1, version: 1, path: "design.md" },
      ],
    };
    const { container } = renderWithProviders(
      <AnnotatedMarkdown
        source={source}
        slug="p"
        issueNumber={1}
        body={`Intro.\n\n![new](${own})\n`}
        baselineBody={`Intro.\n\n![old](${A})\n`}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
      client({ proxy: true }),
    );
    const box = await placeholder();
    expectNothingOutside();
    expect(box.textContent).toBe(`old → new · ${HOST}Load`);
    await press();
    expect(signRequests()).toEqual([{ in: source.at, urls: [A] }]);
    await answer();
    expect(
      container.querySelector("[data-slot='media-compare']"),
    ).not.toBeNull();
    expect(shown()).toContain(proxied(A));
    expect(document.documentElement.outerHTML).not.toContain(`//${HOST}`);
  });

  it("goes ahead of what folds a pair into one image", () => {
    expect(IMAGE_GATE.components?.img).toBeDefined();
    expect(IMAGE_GATE_PARAGRAPHS.components?.img).toBeUndefined();
  });
});

describe("in a mermaid diagram", () => {
  const diagram = (...hrefs: string[]) =>
    `flowchart LR\n${hrefs
      .map((href, i) => `  N${i}@{ img: "${href}", label: "Node ${i}" } --> E`)
      .join("\n")}\n`;
  const fence = (...hrefs: string[]) =>
    `\`\`\`mermaid\n${diagram(...hrefs)}\`\`\``;
  const drawings = () => [
    ...document.querySelectorAll("svg[aria-roledescription]"),
  ];
  const drawn = () =>
    waitFor(() => {
      const [svg] = drawings();
      if (svg === undefined) throw new Error("not drawn yet");
      return svg;
    });
  /** The addresses the drawings load, in order. */
  const pictured = () =>
    drawings().flatMap((svg) =>
      [...svg.querySelectorAll("image")].map((el) => el.getAttribute("href")),
    );
  const names = () => placeholders().map((el) => el.textContent);

  it("draws it with a gap, and lists under it what is missing", async () => {
    renderWithProviders(view(`![b](${B})\n\n${fence(A)}`), client());
    const svg = await drawn();
    await waitFor(() => expect(names()).toHaveLength(2));
    expectNothingOutside();
    expect(svg.textContent).toContain("Node 0");
    expect(pictured()).toEqual([]);
    expect(names()[1]).toBe("a.png");
    // One text, so either button brings both.
    expect(loadButtons().map((el) => el.textContent)).toEqual([
      "Load all 2",
      "Load all 2",
    ]);
    await press(1);
    expect(urls().sort()).toEqual([A, B]);
    expect(pictured()).toEqual([]);
    await answer();
    await waitFor(() => expect(pictured()).toEqual([A]));
    expect(shown()).toEqual([B]);
    expect(placeholders()).toEqual([]);
    expect(loadButtons()).toEqual([]);
  });

  it("keeps the gap of one that cannot be had beside those that came", async () => {
    renderWithProviders(view(fence(A, B)), client());
    await waitFor(() => expect(names()).toEqual(["a.png", "b.png"]));
    await press();
    await answer(false, (url) => url === A);
    await answer(true, (url) => url === B);
    await waitFor(() => expect(pictured()).toEqual([B]));
    expect(names()).toEqual(["a.png"]);
    expect(screen.getByText("Couldn't load the image")).not.toBeNull();
    expect(loadButtons().map((el) => el.textContent)).toEqual(["Load"]);
  });

  it("draws from the proxy, or from a trusted origin with nothing pressed", async () => {
    const trusted = "https://cdn.example/c.png";
    renderWithProviders(
      view(fence(trusted, A)),
      client({ proxy: true, trusted: ["https://cdn.example"] }),
    );
    await waitFor(() => expect(names()).toEqual(["a.png"]));
    expect(urls()).toEqual([trusted]);
    await answer();
    await waitFor(() => expect(pictured()).toEqual([trusted]));
    expect(loadButtons().map((el) => el.textContent)).toEqual(["Load"]);
    await press();
    expect(signRequests()).toEqual([{ in: TEXT.at, urls: [A] }]);
    await answer();
    await waitFor(() => expect(pictured()).toEqual([trusted, proxied(A)]));
  });

  it("takes an image out again once the reader's settings hold it back", async () => {
    const queries = client({ prefs: { load_external_images: true } });
    renderWithProviders(view(fence(A)), queries);
    await waitFor(() => expect(urls()).toEqual([A]));
    await answer();
    await waitFor(() => expect(pictured()).toEqual([A]));
    act(() => {
      queries.setQueryData(prefsQuery.queryKey, MePrefs.parse({}));
    });
    await waitFor(() => expect(names()).toEqual(["a.png"]));
    expect(pictured()).toEqual([]);
  });

  it("lists nothing an edit took out", async () => {
    let edit = (_body: string) => {};
    function Edited() {
      const [body, setBody] = useState(fence(A, B));
      edit = setBody;
      return view(body);
    }
    renderWithProviders(<Edited />, client());
    await waitFor(() => expect(names()).toEqual(["a.png", "b.png"]));
    act(() => edit(fence(B)));
    await waitFor(() => expect(names()).toEqual(["b.png"]));
    act(() => edit("```mermaid\nflowchart LR\n  A --> B\n```"));
    await waitFor(() => expect(names()).toEqual([]));
  });

  it("lets a file's in apart from the text it is embedded in", async () => {
    const file: Attachment = {
      id: 9,
      filename: "flow.mmd",
      content_type: "text/plain",
      size: 80,
      url: "/api/projects/p/attachments/9/download/flow.mmd",
      uploader: user,
      created_at: "2026-12-22T00:00:00Z",
      aliases: [],
    };
    const queries = client({ proxy: true });
    queries.setQueryData(attachmentsQuery("p", 1).queryKey, [file]);
    vi.stubGlobal("fetch", async (input: unknown) =>
      String(input).includes("/attachments/9/")
        ? new Response(diagram(A))
        : Response.json({}, { status: 404 }),
    );
    renderWithProviders(view(`![flow](${file.url})\n\n![b](${B})`), queries);
    await waitFor(() => expect(names()).toHaveLength(2));
    await drawn();
    expectNothingOutside();
    expect(names()[0]).toBe("a.png");
    await press(0);
    expect(signRequests()).toEqual([
      { in: [{ kind: "attachment", attachment: 9 }], urls: [A] },
    ]);
    await answer();
    await waitFor(() => expect(pictured()).toEqual([proxied(A)]));
    expect(placeholders()).toHaveLength(1);
  });

  it("asks for both sides of a spec's comparison", async () => {
    const source: ImageText = {
      slug: "p",
      at: [
        { kind: "spec", issue: 1, version: 2, path: "design.md" },
        { kind: "spec", issue: 1, version: 1, path: "design.md" },
      ],
    };
    renderWithProviders(
      <AnnotatedMarkdown
        source={source}
        slug="p"
        issueNumber={1}
        body={`${fence(B)}\n`}
        baselineBody={`${fence(A)}\n`}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
      client(),
    );
    await waitFor(() => expect(names().sort()).toEqual(["a.png", "b.png"]));
    await waitFor(() => expect(drawings()).toHaveLength(2));
    expectNothingOutside();
    await press();
    await answer();
    await waitFor(() => expect(pictured()).toEqual([A, B]));
    expect(placeholders()).toEqual([]);
  });

  it("takes the text along into the viewer, whose Load is the text's", async () => {
    renderWithProviders(
      <CardAttachmentViewer slug="p" issueNumber={1}>
        {view(fence(A))}
      </CardAttachmentViewer>,
      client(),
    );
    await drawn();
    await waitFor(() => expect(names()).toEqual(["a.png"]));
    fireEvent.click(screen.getByLabelText("Open in the viewer"));
    const viewer = await screen.findByRole("dialog");
    const footer = () =>
      viewer.querySelector("[data-slot='viewer-status']") as HTMLElement;
    await waitFor(() => expect(placeholders(footer())).toHaveLength(1));
    await waitFor(() =>
      expect(viewer.querySelector("svg[aria-roledescription]")).not.toBeNull(),
    );
    expectNothingOutside();
    fireEvent.click(within(viewer).getByRole("button", { name: "Load" }));
    await answer();
    await waitFor(() => expect(pictured()).toEqual([A, A]));
    expect(placeholders()).toEqual([]);
    // The footer draws a dot ahead of whatever is in there.
    expect(footer().childNodes).toHaveLength(0);
  });
});

describe("through the image proxy", () => {
  const brought = (window: number, inMs: number): ExternalImages => ({
    expires_at: new Date(Date.now() + inMs).toISOString(),
    urls: { [A]: proxied(A, window) },
  });

  it("uses the addresses that came with the text, and asks for nothing", async () => {
    renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={1}
        comment={comment(5, `![one](${A})`, {
          external_images: brought(1, 3_600_000),
        })}
      />,
      client({ proxy: true }),
    );
    await placeholder();
    expect(asked).toEqual([]);
    expect(document.documentElement.outerHTML).not.toContain(PROXY);
    await press();
    expect(signing).not.toHaveBeenCalled();
    await answer();
    expect(shown()).toEqual([proxied(A)]);
    expect(urls()).toEqual([proxied(A)]);
    expect(document.documentElement.outerHTML).not.toContain(`//${HOST}`);
  });

  it("asks once for all it is missing", async () => {
    renderWithProviders(
      view(`![one](${A})\n\n![two](${B})\n\n![three](${B}?3)`, {
        ...TEXT,
        signed: [brought(1, 3_600_000)],
      }),
      client({ proxy: true }),
    );
    await waitFor(() => expect(loadButtons()).toHaveLength(3));
    await press();
    expect(signing.mock.calls[0]?.[0]).toBe("p");
    expect(signRequests()).toEqual([{ in: TEXT.at, urls: [B, `${B}?3`] }]);
    expect(new Set(urls())).toEqual(
      new Set([proxied(A), proxied(B), proxied(`${B}?3`)]),
    );
  });

  it("asks again for an address that has run out", async () => {
    renderWithProviders(
      view(`![one](${A})`, { ...TEXT, signed: [brought(0, -1000)] }),
      client({ proxy: true }),
    );
    await placeholder();
    await press();
    expect(signRequests()).toEqual([{ in: TEXT.at, urls: [A] }]);
    await answer();
    expect(shown()).toEqual([proxied(A)]);
  });

  it("keeps a loaded image's address when the text comes with a later one", async () => {
    const queries = client({ proxy: true });
    const drawn = (window: number) =>
      view(`![one](${A})`, { ...TEXT, signed: [brought(window, 3_600_000)] });
    const first = renderWithProviders(drawn(1), queries);
    await placeholder();
    await press();
    await answer();
    first.unmount();
    renderWithProviders(drawn(2), queries);
    await waitFor(() => expect(shown()).toEqual([proxied(A, 1)]));
    expect(urls()).toEqual([proxied(A, 1)]);
  });

  it("keeps the box of one the server would not sign, or could not", async () => {
    signing.mockImplementationOnce(async (_slug, { urls }) => ({
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      urls: Object.fromEntries(
        urls.map((href: string) => [href, href === A ? null : proxied(href)]),
      ),
    }));
    renderWithProviders(
      view(`![one](${A})\n\n![two](${B})`),
      client({ proxy: true }),
    );
    await waitFor(() => expect(loadButtons()).toHaveLength(2));
    await press();
    await answer();
    expect(shown()).toEqual([proxied(B)]);
    expect(placeholders()).toHaveLength(1);
    signing.mockRejectedValueOnce(new Error("429"));
    await press();
    expect(placeholders()[0]?.textContent).toContain("Couldn't load the image");
    await press();
    await answer();
    expect(shown()).toEqual([proxied(A), proxied(B)]);
    expect(urls()).not.toContain(A);
  });

  it("sends more than a hundred in as many requests as it takes", async () => {
    const many = Array.from({ length: 150 }, (_, i) => `![${i}](${A}?${i})`);
    renderWithProviders(view(many.join("\n\n")), client({ proxy: true }));
    await waitFor(() => expect(loadButtons()).toHaveLength(150));
    await press();
    expect(signRequests().map(({ urls }) => urls.length)).toEqual([100, 50]);
  });
});

describe("what nobody has to be asked about", () => {
  it("loads from a trusted origin by itself, and past the proxy", async () => {
    renderWithProviders(
      view(
        `![one](${A})\n\n![two](https://x.cdn.example/b.png)\n\n![three](https://cdn.example/c.png)`,
      ),
      client({
        proxy: true,
        trusted: [`https://${HOST}`, "https://*.cdn.example"],
      }),
    );
    await waitFor(() =>
      expect(urls()).toEqual([A, "https://x.cdn.example/b.png"]),
    );
    expect(asked.every(({ referrer }) => referrer === "no-referrer")).toBe(
      true,
    );
    // The wildcard covers what is below the name, not the name.
    expect(loadButtons()).toHaveLength(1);
    await answer();
    expect(shown()).toEqual([A, "https://x.cdn.example/b.png"]);
    expect(signing).not.toHaveBeenCalled();
  });

  it("loads everything for a reader who set it so, through the proxy if any", async () => {
    const prefs = { load_external_images: true };
    const direct = renderWithProviders(view(`![one](${A})`), client({ prefs }));
    await waitFor(() => expect(urls()).toEqual([A]));
    // Nothing to press while it is on its way: nobody was asked.
    expect(placeholders()).toEqual([]);
    await answer(false);
    expect((await placeholder()).textContent).toContain(
      "Couldn't load the image",
    );
    direct.unmount();
    resetExternalContent();
    asked.length = 0;
    renderWithProviders(view(`![one](${A})`), client({ prefs, proxy: true }));
    await waitFor(() => expect(urls()).toEqual([proxied(A)]));
  });

  it("still asks for a page that came from a server without the proxy's word", async () => {
    const old = testQueryClient();
    old.setQueryData(versionQuery.queryKey, { version: "old" });
    old.setQueryData(prefsQuery.queryKey, MePrefs.parse({}));
    renderWithProviders(view(`![one](${A})`), old);
    await placeholder();
    expectNothingOutside();
    await press();
    expect(urls()).toEqual([A]);
  });
});

describe("attachmentImages", () => {
  it("names a file by either spelling of its project, and nothing else", () => {
    expect(
      attachmentImages("/api/projects/p/attachments/9/raw/notes.md"),
    ).toBeNull();
    expect(
      attachmentImages("/api/projects/27/attachments/9/download/notes.md"),
    ).toEqual({ slug: "27", at: [{ kind: "attachment", attachment: 9 }] });
    expect(attachmentImages("blob:http://localhost/x")).toBeNull();
    expect(attachmentImages(undefined)).toBeNull();
  });
});
